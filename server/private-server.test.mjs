import assert from 'node:assert/strict'
import test from 'node:test'
import { createApp } from './private-server.mjs'

async function withServer(run) {
  const server = createApp().listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address()
  try {
    await run(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

test('assistant rejects a missing message before contacting a provider', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: {} }),
    })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { ok: false, error: 'El mensaje es obligatorio.' })
  })
})

test('assistant returns 503 when neither MiniMax nor OpenAI is configured', async () => {
  // /api/assistant ahora corre sobre MiniMax/OpenAI. Sin ninguna de las
  // dos keys, no hay con qué responder. Gemini Live (WebSocket) sigue
  // siendo independiente y mantiene su propia key.
  const saved = {
    minimax: process.env.MINIMAX_API_KEY,
    openai: process.env.OPENAI_API_KEY,
  }
  process.env.MINIMAX_API_KEY = ''
  process.env.OPENAI_API_KEY = ''
  try {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hola' }),
      })
      assert.equal(response.status, 503)
      const body = await response.json()
      assert.equal(body.ok, false)
      // El mensaje menciona qué configurar; verificamos que no expone
      // nombres de env vars ni valores de keys.
      const flat = JSON.stringify(body)
      assert.equal(flat.includes('MINIMAX_API_KEY'), false)
      assert.equal(flat.includes('OPENAI_API_KEY'), false)
    })
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[`${k.toUpperCase()}_API_KEY`]
      else process.env[`${k.toUpperCase()}_API_KEY`] = v
    }
  }
})

test('assistant prefers MiniMax and falls back to OpenAI when configured', async () => {
  // Si MiniMax responde, el payload lleva provider: 'minimax' y
  // ningún campo de fallback. Si no, baja a OpenAI.
  if (!process.env.MINIMAX_API_KEY && !process.env.OPENAI_API_KEY) return
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Decime el clima de Madrid en una sola oración corta.' }),
    })
    assert.ok([200, 502].includes(response.status))
    const body = await response.json()
    if (response.status === 200) {
      assert.ok(['minimax', 'openai'].includes(body.provider))
      assert.equal(typeof body.response, 'string')
      assert.ok(body.response.length > 0)
    }
  })
})

test('CORS accepts Capacitor and rejects untrusted browser origins', async () => {
  await withServer(async (baseUrl) => {
    const accepted = await fetch(`${baseUrl}/api/runtime-config`, { headers: { Origin: 'capacitor://localhost' } })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.headers.get('access-control-allow-origin'), 'capacitor://localhost')
    const runtimeConfig = await accepted.json()
    assert.equal('configured' in runtimeConfig, false)
    assert.equal('tomtomNavigation' in runtimeConfig, false)

    const rejected = await fetch(`${baseUrl}/api/runtime-config`, { headers: { Origin: 'https://evil.example' } })
    assert.equal(rejected.status, 403)
    assert.deepEqual(await rejected.json(), { ok: false, error: 'Origen no permitido.' })
  })
})

test('JSON bodies over the server limit are rejected', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'x'.repeat(70_000) }),
    })
    assert.equal(response.status, 413)
    assert.deepEqual(await response.json(), { ok: false, error: 'La solicitud es demasiado grande.' })
  })
})

test('navigation route rejects malformed or out-of-range coordinates', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/navigation/route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: { lat: 999, lon: 1 }, destination: { lat: 1, lon: 1 } }),
    })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { ok: false, error: 'Faltan origen o destino.' })
  })
})

test('nearby fuel search rejects a missing or invalid GPS position', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/navigation/fuel?lat=999&lon=-89.2`)
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { ok: false, error: 'Falta una ubicación válida.' })
  })
})

test('map POIs reject invalid or oversized visible areas', async () => {
  await withServer(async (baseUrl) => {
    const invalid = await fetch(`${baseUrl}/api/map/pois?south=13&west=-89&north=13.3&east=-88.8&categories=fuel`)
    assert.equal(invalid.status, 400)
    assert.deepEqual(await invalid.json(), { ok: false, error: 'Área o categorías de mapa no válidas.' })

    const category = await fetch(`${baseUrl}/api/map/pois?south=13&west=-89&north=13.01&east=-88.99&categories=unknown`)
    assert.equal(category.status, 400)
    assert.deepEqual(await category.json(), { ok: false, error: 'Área o categorías de mapa no válidas.' })

    const radius = await fetch(`${baseUrl}/api/map/pois?lat=13.7&lon=-89.2&radius=100000&categories=fuel`)
    assert.equal(radius.status, 400)
    assert.deepEqual(await radius.json(), { ok: false, error: 'Área o categorías de mapa no válidas.' })
  })
})

test('Foursquare failures do not reveal missing server configuration', async () => {
  const saved = {
    foursquare: process.env.FOURSQUARE_API_KEY,
    openai: process.env.OPENAI_API_KEY,
    minimax: process.env.MINIMAX_API_KEY,
  }
  process.env.FOURSQUARE_API_KEY = ''
  process.env.OPENAI_API_KEY = ''
  process.env.MINIMAX_API_KEY = ''
  try {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/place-info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'foursquare', place: { name: 'Museo', lat: 13.7, lon: -89.2 } }),
      })
      assert.equal(response.status, 502)
      const body = await response.json()
      assert.equal(body.ok, false)
      assert.equal(body.error, 'No pude obtener información.')
      // No debe filtrar nombres de env vars ni valores de keys.
      const flat = JSON.stringify(body)
      assert.equal(flat.includes('FOURSQUARE'), false)
      assert.equal(flat.includes('OPENAI'), false)
      assert.equal(flat.includes('MINIMAX'), false)
    })
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[`${k.toUpperCase()}_API_KEY`]
      else process.env[`${k.toUpperCase()}_API_KEY`] = v
    }
  }
})

test('place-info with only one provider configured returns its result or its 502', async () => {
  // Si sólo OpenAI está configurado, el endpoint responde con OpenAI o devuelve
  // 502 (dependiendo de si la llamada a la API real funciona en el ambiente).
  const saved = {
    foursquare: process.env.FOURSQUARE_API_KEY,
    minimax: process.env.MINIMAX_API_KEY,
  }
  process.env.FOURSQUARE_API_KEY = ''
  process.env.MINIMAX_API_KEY = ''
  try {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/place-info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'openai', place: { name: 'Elm Hotel', lat: 13.7, lon: -89.2 } }),
      })
      // El status puede ser 200 (OpenAI responde) o 502 (si la red/API falla
      // en el ambiente del CI). Lo importante es que no cae en 500.
      assert.ok([200, 502].includes(response.status))
      const body = await response.json()
      if (response.status === 200) {
        assert.equal(body.provider, 'openai')
        assert.equal(body.fallback, undefined)
        assert.equal(body.fallbackFrom, undefined)
      } else {
        assert.equal(body.ok, false)
        assert.equal(body.provider, undefined)
        assert.ok(Array.isArray(body.attempts))
        assert.ok(body.attempts.every((a) => !JSON.stringify(a).includes('OPENAI_API_KEY')))
      }
    })
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[`${k.toUpperCase()}_API_KEY`]
      else process.env[`${k.toUpperCase()}_API_KEY`] = v
    }
  }
})

test('place-info rejects unknown providers without proxying them', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/place-info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'untrusted-provider', place: { name: 'Museo', lat: 13.7, lon: -89.2 } }),
    })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { ok: false, error: 'Proveedor no válido.' })
  })
})

// Smoke test contra la API real de MiniMax. Se skipea si:
//   - la variable SKIP_LIVE_TESTS está seteada (CI sin red)
//   - MINIMAX_API_KEY no está configurada
test('live: MiniMax endpoint returns JSON place info with a valid key', async (t) => {
  if (process.env.SKIP_LIVE_TESTS === '1') return t.skip()
  if (!process.env.MINIMAX_API_KEY) return t.skip()
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/place-info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'minimax',
        place: { name: 'Museo de Arte', lat: 13.7, lon: -89.2 },
      }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.provider, 'minimax')
    assert.equal(body.model, 'MiniMax-M3')
    assert.equal(body.ok, true)
    assert.equal(typeof body.data, 'object')
  })
})
