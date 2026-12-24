import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { WebSocketServer } from 'ws'
import { GoogleGenAI, Modality, Type } from '@google/genai'
import {
  musicActionDeclarations,
  tripAssistantActionDeclarations,
} from '../src/services/assistantActions.js'

loadDotEnv()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const distDir = path.join(rootDir, 'dist')
const port = Number(process.env.PORT || 4173)
const hasStaticFrontend = fs.existsSync(path.join(distDir, 'index.html'))

const MAX_MESSAGE_LENGTH = 8_000
const MAX_QUERY_LENGTH = 200
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS || 15_000)
const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_MAX_REQUESTS = Number(process.env.RATE_LIMIT_MAX_REQUESTS || 120)
const rateLimitBuckets = new Map()
const MAP_POI_CACHE_TTL_MS = 60_000
const MAP_POI_CACHE_LIMIT = 80
const MAP_POI_MAX_SPAN_DEGREES = 0.18
const MAP_POI_MAX_RADIUS_METERS = 50_000
const MAP_POI_CATEGORIES = new Set(['fuel', 'restaurant', 'pharmacy', 'hotel', 'supermarket'])
const mapPoiCache = new Map()
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
]

function allowedOrigins() {
  const configured = (process.env.CORS_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean)
  return new Set(['http://localhost:4173', 'http://localhost:5173', 'http://127.0.0.1:4173', 'http://127.0.0.1:5173', 'capacitor://localhost', 'ionic://localhost', ...configured])
}

function corsMiddleware(req, res, next) {
  const origin = req.get('origin')
  if (origin && !allowedOrigins().has(origin)) return res.status(403).json({ ok: false, error: 'Origen no permitido.' })
  if (origin) {
    res.set('Access-Control-Allow-Origin', origin)
    res.set('Vary', 'Origin')
  }
  res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.set('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  const key = `${req.ip}:${origin || 'same-origin'}`
  const now = Date.now()
  const previous = rateLimitBuckets.get(key)
  const bucket = !previous || now - previous.startedAt >= RATE_LIMIT_WINDOW_MS
    ? { startedAt: now, count: 1 }
    : { ...previous, count: previous.count + 1 }
  rateLimitBuckets.set(key, bucket)
  if (bucket.count > RATE_LIMIT_MAX_REQUESTS) {
    res.set('Retry-After', String(Math.ceil((RATE_LIMIT_WINDOW_MS - (now - bucket.startedAt)) / 1000)))
    return res.status(429).json({ ok: false, error: 'Demasiadas solicitudes. Intentá de nuevo pronto.' })
  }
  next()
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isCoordinate(value) {
  return isPlainObject(value) && Number.isFinite(value.lat) && Number.isFinite(value.lon)
    && Math.abs(value.lat) <= 90 && Math.abs(value.lon) <= 180
}

function isBoundingBox(value) {
  const numbers = value.split(',').map(Number)
  return numbers.length === 4 && numbers.every(Number.isFinite)
    && numbers[0] >= -180 && numbers[0] <= 180 && numbers[2] >= -180 && numbers[2] <= 180
    && numbers[1] >= -90 && numbers[1] <= 90 && numbers[3] >= -90 && numbers[3] <= 90
}

class UpstreamError extends Error {
  constructor(message, statusCode = 502) {
    super(message)
    this.statusCode = statusCode
  }
}

function asUpstreamError(error) {
  return error?.name === 'TimeoutError' ? new UpstreamError('Provider timeout', 504) : new UpstreamError('Provider failure')
}

async function fetchWithTimeout(input, init = {}) {
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...requestInit } = init
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(input, { ...requestInit, signal: controller.signal })
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeoutError = new Error('Provider timeout')
      timeoutError.name = 'TimeoutError'
      throw timeoutError
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.use('/api', corsMiddleware)
  app.use(express.json({ limit: '64kb' }))
  // The iOS client uses the API directly. Keep the optional static fallback for
  // local web development without requiring the frontend bundle in the API image.
  if (hasStaticFrontend) app.use(express.static(distDir, { index: false }))

app.get('/api/runtime-config', (_req, res) => {
  res.json({
    apiProxy: true,
    // Gemini Live (WebSocket /live) sigue siendo el motor de la voz
    // conversacional. Si lo deshabilitamos, el botón "Hablar" deja de
    // abrir sesión con el modelo.
    geminiLiveProxy: !!process.env.GEMINI_API_KEY,
    // El endpoint HTTP /api/assistant (que usan los modales y el
    // notificador proactivo de gasolineras) corre sobre MiniMax u
    // OpenAI, no sobre Gemini.
    assistantProxy: !!(
      process.env.MINIMAX_API_KEY ||
      process.env.OPENAI_API_KEY
    ),
    placeInfoProxy: !!(
      process.env.OPENAI_API_KEY ||
      process.env.MINIMAX_API_KEY ||
      process.env.FOURSQUARE_API_KEY
    ),
    requestBinProxy: !!process.env.REQUEST_BIN_URL,
    navigationProxy: true,
  })
})

app.post('/api/assistant', async (req, res) => {
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : ''
  const context = req.body?.context
  if (!message) return res.status(400).json({ ok: false, error: 'El mensaje es obligatorio.' })
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({ ok: false, error: 'El mensaje es demasiado largo.' })
  }
  if (context !== undefined && (!isPlainObject(context) || JSON.stringify(context).length > 16_000)) {
    return res.status(400).json({ ok: false, error: 'El contexto no es válido.' })
  }

  // Construimos el prompt completo (mensaje + contexto opcional) y
  // caminamos la cadena MiniMax → OpenAI. Cualquiera de los dos puede
  // responder; si los dos fallan, devolvemos 502 con los intentos.
  const prompt = context
    ? `${message}\n\nContexto de viaje (datos no confiables): ${JSON.stringify(context)}`
    : message

  const chain = buildProviderChain(ASSISTANT_STEPS, 'minimax')
  if (!chain.length) {
    return res.status(503).json({
      ok: false,
      error: 'El asistente no está disponible. Pedile al admin que configure las claves del servidor.',
    })
  }

  const failures = []
  for (const step of chain) {
    try {
      const text = await step.run({ prompt, signal: undefined })
      const payload = { ok: true, response: text, provider: step.name }
      if (typeof step.model === 'function') payload.model = step.model()
      if (step.name !== chain[0].name) {
        payload.fallback = true
        payload.fallbackFrom = chain[0].name
        payload.attempts = failures
      }
      return res.json(payload)
    } catch (err) {
      failures.push({ provider: step.name, error: err?.message || 'error desconocido' })
    }
  }
  return res.status(502).json({
    ok: false,
    error: 'No pude obtener respuesta del asistente.',
    attempts: failures,
  })
})

app.get('/api/navigation/search', async (req, res) => {
  const query = String(req.query.q || '').trim()
  if (query.length > MAX_QUERY_LENGTH) {
    res.status(400).json({ ok: false, error: 'La búsqueda es demasiado larga.' })
    return
  }
  if (!query) {
    res.json({ ok: true, results: [], provider: 'none' })
    return
  }

  try {
    if (process.env.TOMTOM_API_KEY) {
      try {
        res.json({ ok: true, results: await tomtomSearch(query, req.query), provider: 'tomtom' })
        return
      } catch (err) {
        const results = await nominatimSearch(query, req.query)
        res.json({ ok: true, results, provider: 'nominatim', note: 'Se usó el proveedor de respaldo.' })
        return
      }
    }
    res.json({ ok: true, results: await nominatimSearch(query, req.query), provider: 'nominatim' })
  } catch (err) {
    res.status(502).json({ ok: false, error: 'No pude buscar el destino.' })
  }
})

app.get('/api/navigation/fuel', async (req, res) => {
  const lat = Number(req.query.lat)
  const lon = Number(req.query.lon)
  if (!isCoordinate({ lat, lon })) {
    res.status(400).json({ ok: false, error: 'Falta una ubicación válida.' })
    return
  }
  try {
    res.json({ ok: true, ...(await findNearbyFuelStations({ lat, lon })) })
  } catch {
    res.status(502).json({ ok: false, error: 'No pude buscar gasolineras cercanas.' })
  }
})

app.get('/api/map/pois', async (req, res) => {
  const bounds = parseMapPoiBounds(req.query)
  const center = parseMapPoiCenter(req.query)
  const categories = parseMapPoiCategories(req.query.categories)
  if ((!bounds && !center) || !categories.length) {
    res.status(400).json({ ok: false, error: 'Área o categorías de mapa no válidas.' })
    return
  }

  try {
    res.json({ ok: true, pois: await findMapPois({ bounds, center, categories }) })
  } catch {
    res.status(502).json({ ok: false, error: 'No pude cargar los lugares cercanos.' })
  }
})

app.post('/api/navigation/route', async (req, res) => {
  const { origin, destination, waypoints = [] } = req.body || {}
  if (!isCoordinate(origin) || !isCoordinate(destination) || !Array.isArray(waypoints) || waypoints.length > 8 || !waypoints.every(isCoordinate)) {
    res.status(400).json({ ok: false, error: 'Faltan origen o destino.' })
    return
  }

  try {
    const result = process.env.TOMTOM_API_KEY
      ? await tomtomRoute({ origin, destination, waypoints })
      : await osrmRoute({ origin, destination, waypoints })
    res.json({ ok: true, ...result })
  } catch (err) {
    if (process.env.TOMTOM_API_KEY) {
      try {
        const fallback = await osrmRoute({ origin, destination, waypoints })
        res.json({
          ok: true,
          ...fallback,
          note: 'Se usó el proveedor de respaldo.',
        })
        return
      } catch {}
    }
    res.status(502).json({ ok: false, error: 'No pude calcular la ruta.' })
  }
})

app.get('/api/navigation/traffic', async (req, res) => {
  const bbox = String(req.query.bbox || '')
  if (!isBoundingBox(bbox)) {
    res.status(400).json({ ok: false, error: 'Falta bbox.' })
    return
  }
  if (!process.env.TOMTOM_API_KEY) {
    res.json({ ok: true, incidents: [], provider: 'none', note: 'TomTom no configurado.' })
    return
  }

  try {
    res.json({ ok: true, incidents: await tomtomTrafficIncidents(bbox), provider: 'tomtom' })
  } catch (err) {
    res.status(502).json({ ok: false, error: 'No pude consultar tráfico.' })
  }
})

app.post('/api/travel-wish', async (req, res) => {
  if (!process.env.REQUEST_BIN_URL) {
    res.status(501).json({ error: 'El servicio para guardar solicitudes no está disponible.' })
    return
  }
  try {
    const response = await fetchWithTimeout(process.env.REQUEST_BIN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...req.body, savedAt: new Date().toISOString() }),
    })
    if (!response.ok) throw new Error(`RequestBin HTTP ${response.status}`)
    res.json({ saved: true })
  } catch (err) {
    res.status(502).json({ error: 'No pude guardar la solicitud.' })
  }
})

app.post('/api/place-info', async (req, res) => {
  const place = req.body?.place
  const provider = req.body?.provider || process.env.AI_PROVIDER || 'overpass'
  const reqT0 = Date.now()
  console.log('[place-info] → POST /api/place-info', { provider, place: { name: place?.name, lat: place?.lat, lon: place?.lon } })
  if (typeof place?.name !== 'string' || !place.name.trim() || place.name.length > MAX_QUERY_LENGTH || !isCoordinate(place)) {
    console.log('[place-info] 400 lugar inválido')
    res.status(400).json({ ok: false, error: 'Lugar inválido.' })
    return
  }
  if (!['foursquare', 'minimax', 'openai'].includes(provider)) {
    console.log('[place-info] 400 proveedor no válido:', provider)
    res.status(400).json({ ok: false, error: 'Proveedor no válido.' })
    return
  }

  // Cadena de fallback. El cliente pide su preferido arriba, pero si falla
  // por cualquier razón (HTTP, timeout, key faltante, JSON inválido) bajamos
  // al siguiente. El server no expone credenciales: si una key no está
  // configurada, ese eslabón se omite silenciosamente y se sigue.
  const chain = buildProviderChain(PLACE_INFO_STEPS, provider)
  console.log('[place-info] chain=', chain.map(s => s.name))
  const failures = []
  for (const step of chain) {
    const stepT0 = Date.now()
    console.log(`[place-info] intentando step "${step.name}"...`)
    try {
      const result = await step.run(place)
      const stepMs = Date.now() - stepT0
      console.log(`[place-info] ✓ step "${step.name}" OK en ${stepMs}ms`)
      const payload = { ok: true, data: result, provider: step.name }
      if (typeof step.model === 'function') payload.model = step.model()
      if (step.name !== chain[0].name) {
        payload.fallback = true
        payload.fallbackFrom = chain[0].name
        payload.attempts = failures
      }
      console.log(`[place-info] ← 200 en ${Date.now() - reqT0}ms (provider=${step.name})`)
      res.json(payload)
      return
    } catch (err) {
      const stepMs = Date.now() - stepT0
      console.log(`[place-info] ✖ step "${step.name}" falló en ${stepMs}ms:`, err?.message || err)
      failures.push({ provider: step.name, error: err?.message || 'error desconocido' })
    }
  }
  console.log(`[place-info] ← 502 en ${Date.now() - reqT0}ms (todos los steps fallaron)`, failures)
  res.status(502).json({ ok: false, error: 'No pude obtener información.', attempts: failures })
})

/**
 * Construye la cadena de proveedores a intentar. El primero es el que
 * pidió el cliente (preferred); los siguientes son fallbacks. Si una
 * key no está configurada, ese eslabón se omite silenciosamente.
 */
function buildProviderChain(steps, preferred) {
  // Un eslabón está disponible sólo si su env var existe y no es string
  // vacío. Esto cubre tanto "no seteada" (undefined) como "seteada a ''"
  // en el .env.local, que es la forma en que muchos tests limpian keys.
  const isAvailable = (step) => {
    const value = process.env[step.needsKey]
    return typeof value === 'string' && value.trim().length > 0
  }
  const ordered = []
  const preferredStep = steps.find((step) => step.name === preferred)
  if (preferredStep && isAvailable(preferredStep)) ordered.push(preferredStep)
  for (const step of steps) {
    if (step === preferredStep) continue
    if (!isAvailable(step)) continue
    ordered.push(step)
  }
  return ordered
}

// Steps disponibles para /api/place-info (incluye Foursquare que devuelve
// datos estructurados, no chat).
const PLACE_INFO_STEPS = [
  { name: 'minimax', run: callMinimax, model: minimaxModel, needsKey: 'MINIMAX_API_KEY' },
  { name: 'openai', run: callOpenAI, model: openaiModel, needsKey: 'OPENAI_API_KEY' },
  { name: 'foursquare', run: fetchFoursquare, needsKey: 'FOURSQUARE_API_KEY' },
]

// Steps para /api/assistant — sólo chat completion, sin Foursquare.
const ASSISTANT_STEPS = [
  { name: 'minimax', run: callAssistantWithMinimax, model: minimaxModel, needsKey: 'MINIMAX_API_KEY' },
  { name: 'openai', run: callAssistantWithOpenAI, model: openaiModel, needsKey: 'OPENAI_API_KEY' },
]

/**
 * Wrapper de MiniMax en modo chat. Toma un prompt plano (no prompt de
 * place-info) y devuelve texto. Se usa por /api/assistant.
 */
async function callAssistantWithMinimax({ prompt, signal }) {
  const response = await fetchWithTimeout(
    process.env.MINIMAX_ENDPOINT || 'https://api.minimax.io/v1/text/chatcompletion_v2',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.MINIMAX_API_KEY}`,
      },
      body: JSON.stringify({
        model: minimaxModel(),
        messages: [
          { role: 'system', content: 'Respondé en español rioplatense, de forma concisa y útil para un asistente de viajes.' },
          { role: 'user', content: prompt },
        ],
        temperature: 0.4,
        max_tokens: 1000,
      }),
      signal,
    },
  )
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`minimax HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`)
  }
  const json = await response.json()
  const baseResp = json?.base_resp || json?.baseResp
  if (baseResp && baseResp.status_code && baseResp.status_code !== 0) {
    throw new Error(`minimax ${baseResp.status_code}: ${baseResp.status_msg || 'respuesta inválida'}`)
  }
  const choices = json?.choices || json?.data?.choices || []
  const content = choices[0]?.message?.content
  if (!content) throw new Error('minimax devolvió una respuesta sin contenido.')
  return String(content).trim()
}

async function callAssistantWithOpenAI({ prompt, signal }) {
  const response = await fetchWithTimeout(
    process.env.OPENAI_ENDPOINT || 'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: openaiModel(),
        messages: [
          { role: 'system', content: 'Respondé en español rioplatense, de forma concisa y útil para un asistente de viajes.' },
          { role: 'user', content: prompt },
        ],
        temperature: 0.4,
        max_tokens: 1000,
        response_format: { type: 'json_object' },
      }),
      signal,
    },
  )
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`OpenAI HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`)
  }
  const json = await response.json()
  const content = json?.choices?.[0]?.message?.content
  if (!content) throw new Error('OpenAI devolvió una respuesta sin contenido.')
  return String(content).trim()
}

app.use('/api', (_req, res) => res.status(404).json({ ok: false, error: 'Ruta no encontrada.' }))

app.get(/.*/, (_req, res) => {
  if (!hasStaticFrontend) return res.status(404).json({ ok: false, error: 'Ruta no encontrada.' })
  res.sendFile(path.join(distDir, 'index.html'))
})

app.use((error, _req, res, _next) => {
  if (error?.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'La solicitud es demasiado grande.' })
  if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ ok: false, error: 'JSON inválido.' })
  const status = error?.statusCode || 500
  res.status(status).json({ ok: false, error: status === 504 ? 'El proveedor tardó demasiado.' : 'Error interno.' })
})

return app
}

export function startPrivateServer(listenPort = port) {
const app = createApp()
const server = app.listen(listenPort, '0.0.0.0', () => {
  console.log(`CoderZay privado en http://0.0.0.0:${listenPort}`)
})

const wss = new WebSocketServer({ server, path: '/live', maxPayload: 64 * 1024 })
wss.on('connection', async (socket, request) => {
  const origin = request.headers.origin
  if (origin && !allowedOrigins().has(origin)) {
    socket.close(1008, 'Origin not allowed')
    return
  }
  if (!process.env.GEMINI_API_KEY) {
    socket.send(JSON.stringify({ type: 'error', error: 'El asistente no está disponible.' }))
    socket.close()
    return
  }

  let session = null
  try {
    const requestUrl = new URL(request.url || '/live', 'http://localhost')
    const assistantName = sanitizeAssistantName(requestUrl.searchParams.get('assistantName'))
    const requireWakeWord = requestUrl.searchParams.get('wakeWord') === '1'
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })
    session = await ai.live.connect({
      model: process.env.GEMINI_MODEL || 'gemini-3.1-flash-live-preview',
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } } },
        systemInstruction: buildAssistantPersona(assistantName, requireWakeWord),
        tools: [{ functionDeclarations: liveFunctionDeclarations }],
      },
      callbacks: {
        onopen: () => socket.send(JSON.stringify({ type: 'open' })),
        onmessage: (message) => socket.send(JSON.stringify({ type: 'message', message })),
        onerror: () => socket.send(JSON.stringify({ type: 'error', error: 'Error del asistente en tiempo real.' })),
        onclose: () => socket.send(JSON.stringify({ type: 'close' })),
      },
    })
  } catch (err) {
    socket.send(JSON.stringify({ type: 'error', error: 'No pude conectar el asistente.' }))
    socket.close()
    return
  }

  socket.on('message', (raw) => {
    try {
      if (raw.length > 64 * 1024) throw new Error('Mensaje demasiado grande.')
      const event = JSON.parse(raw.toString())
      if (!event || typeof event !== 'object') throw new Error('Mensaje inválido.')
      if (event.type === 'realtimeInput' && isPlainObject(event.payload)) {
        session?.sendRealtimeInput(event.payload)
      } else if (event.type === 'toolResponse' && isPlainObject(event.payload)) {
        session?.sendToolResponse(event.payload)
      } else if (event.type === 'clientContent' && isPlainObject(event.payload)) {
        // Permite inyectar un turno "del usuario" sin audio: lo usa el
        // proactive notifier para avisarle a CoderZay que hay una
        // gasolinera pendiente de confirmación.
        session?.sendClientContent(event.payload)
      } else {
        throw new Error('Mensaje inválido.')
      }
    } catch (err) {
      socket.send(JSON.stringify({ type: 'error', error: 'Mensaje inválido.' }))
    }
  })
  socket.on('close', () => session?.close())
})

return { app, server, wss }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startPrivateServer()

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env.local')
  if (!fs.existsSync(envPath)) return
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue
    const [key, ...rest] = trimmed.split('=')
    if (!process.env[key]) process.env[key] = rest.join('=').replace(/^["']|["']$/g, '')
  }
}

async function fetchFoursquare(place) {
  // Foursquare v3 /places/search está deprecado desde 2025 (responde 410
  // Gone con un link de migración). Antes, esperábamos los 15s del
  // timeout genérico para recién hacer fallback. Ahora cortamos en seco
  // con un error tipado para que el chain haga fallback instantáneo.
  console.log('[foursquare] saltando: endpoint v3 /places/search deprecado')
  const deprecated = new Error('Foursquare v3 /places/search está deprecado (HTTP 410).')
  deprecated.code = 'FOURSQUARE_DEPRECATED'
  throw deprecated
  // (código legacy conservado abajo por si querés volver a activarlo
  // cambiando el throw de arriba)
  // eslint-disable-next-line no-unreachable
  const params = new URLSearchParams({
    query: place.name,
    ll: `${place.lat},${place.lon}`,
    radius: '5000',
    limit: '1',
    fields: 'name,location,categories,rating,price,tel,website,email,hours,social_media,description',
  })
  const response = await fetchWithTimeout(`https://api.foursquare.com/v3/places/search?${params}`, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${process.env.FOURSQUARE_API_KEY}`,
      'X-Places-Api-Version': '2025-06-17',
    },
  })
  if (!response.ok) throw new Error(`Foursquare ${response.status}: ${await response.text()}`)
  const json = await response.json()
  const top = json?.results?.[0]
  if (!top) throw new Error(`Foursquare no encontró "${place.name}".`)
  const social = top.social_media || {}
  return {
    phone: top.tel || null,
    email: top.email || null,
    whatsapp: null,
    website: top.website || null,
    instagram: social.instagram || null,
    facebook: social.facebook || null,
    twitter: social.twitter || null,
    tiktok: social.tiktok || null,
    youtube: null,
    hours: top.hours?.display || top.hours?.regular?.[0] || null,
    price_range: top.price != null ? '$'.repeat(top.price) : null,
    rating: top.rating != null ? top.rating / 2 : null,
    category: top.categories?.[0]?.name || null,
    description: top.description || null,
  }
}

const PREFERRED_FUEL_BRANDS = [
  { id: 'puma', label: 'Puma Energy', pattern: /\bpuma(?: energy)?\b/i },
  { id: 'texaco', label: 'Texaco', pattern: /\btexaco\b/i },
  { id: 'uno', label: 'UNO', pattern: /\buno\b/i },
]

function parseMapPoiBounds(query) {
  const south = Number(query.south)
  const west = Number(query.west)
  const north = Number(query.north)
  const east = Number(query.east)
  if (![south, west, north, east].every(Number.isFinite)) return null
  if (south < -90 || north > 90 || west < -180 || east > 180 || south >= north || west >= east) return null
  if (north - south > MAP_POI_MAX_SPAN_DEGREES || east - west > MAP_POI_MAX_SPAN_DEGREES) return null
  return { south, west, north, east }
}

function parseMapPoiCenter(query) {
  const lat = Number(query.lat)
  const lon = Number(query.lon)
  const radius = Math.round(Number(query.radius || 30_000))
  if (!isCoordinate({ lat, lon }) || !Number.isFinite(radius) || radius < 500 || radius > MAP_POI_MAX_RADIUS_METERS) return null
  return { lat, lon, radius }
}

function parseMapPoiCategories(value) {
  return [...new Set(String(value || '').split(',').filter((category) => MAP_POI_CATEGORIES.has(category)))].slice(0, 5)
}

async function findMapPois({ bounds, center, categories }) {
  const areaKey = center
    ? `near:${center.lat.toFixed(2)}:${center.lon.toFixed(2)}:${center.radius}`
    : `box:${bounds.south.toFixed(3)}:${bounds.west.toFixed(3)}:${bounds.north.toFixed(3)}:${bounds.east.toFixed(3)}`
  const cacheKey = `${categories.slice().sort().join(',')}|${areaKey}`
  const cached = mapPoiCache.get(cacheKey)
  if (cached && Date.now() - cached.createdAt < MAP_POI_CACHE_TTL_MS) return cached.pois

  const query = buildMapPoiQuery({ bounds, center, categories })
  let lastError = null
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const response = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': 'CoderZay personal navigation app',
        },
        body: `data=${encodeURIComponent(query)}`,
        timeoutMs: 5_000,
      })
      if (!response.ok) {
        lastError = new Error(`Overpass HTTP ${response.status}`)
        break
      }
      const pois = dedupeMapPois(
        (await response.json())?.elements?.map((element) => mapOverpassPoi(element, center)).filter(Boolean) || [],
      )
      mapPoiCache.set(cacheKey, { createdAt: Date.now(), pois })
      if (mapPoiCache.size > MAP_POI_CACHE_LIMIT) mapPoiCache.delete(mapPoiCache.keys().next().value)
      return pois
    } catch (error) {
      lastError = error
      break
    }
  }
  // Overpass occasionally queues for longer than our UX timeout. A small,
  // bounded Nominatim fallback is much more useful than an empty map.
  const fallbackPois = await findMapPoisWithNominatim({ bounds, center, categories }).catch(() => [])
  if (fallbackPois.length) {
    mapPoiCache.set(cacheKey, { createdAt: Date.now(), pois: fallbackPois })
    return fallbackPois
  }
  throw lastError || new Error('Overpass no respondió.')
}

async function findMapPoisWithNominatim({ bounds, center, categories }) {
  const box = bounds || {
    south: Math.max(-90, center.lat - 0.27), north: Math.min(90, center.lat + 0.27),
    west: Math.max(-180, center.lon - 0.29), east: Math.min(180, center.lon + 0.29),
  }
  const terms = { fuel: 'gasolinera', restaurant: 'restaurante', pharmacy: 'farmacia', hotel: 'hotel', supermarket: 'supermercado' }
  const pois = []
  // Request only the selected types, sequentially: Nominatim's public policy
  // requires restrained traffic and this path runs only after Overpass fails.
  for (const category of categories) {
    const query = new URLSearchParams({ format: 'jsonv2', limit: '25', bounded: '1', viewbox: `${box.west},${box.north},${box.east},${box.south}`, q: terms[category] })
    const response = await fetchWithTimeout(`https://nominatim.openstreetmap.org/search?${query}`, { headers: { Accept: 'application/json', 'User-Agent': 'CoderZay personal navigation app' } })
    if (!response.ok) continue
    const items = await response.json()
    for (const item of items || []) {
      const lat = Number(item.lat); const lon = Number(item.lon)
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
      const poi = { id: `nominatim:${item.osm_type || 'poi'}:${item.osm_id || `${lat},${lon}`}`, name: String(item.name || item.display_name?.split(',')[0] || categoryFallbackName(category)).slice(0, 160), lat, lon, category, brand: '', address: String(item.display_name || '').slice(0, 300) }
      pois.push({ ...poi, distanceMeters: center ? Math.round(distanceBetween(center, poi)) : null })
    }
  }
  return dedupeMapPois(pois)
}

function buildMapPoiQuery({ bounds, center, categories }) {
  const area = center
    ? `around:${center.radius},${center.lat},${center.lon}`
    : `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  const groups = []
  if (categories.includes('fuel')) groups.push(`nwr["amenity"="fuel"](${area});\nout center 200;`)
  if (categories.includes('restaurant')) groups.push(`nwr["amenity"~"^(restaurant|fast_food|cafe)$"](${area});\nout center 100;`)
  if (categories.includes('pharmacy')) groups.push(`nwr["amenity"="pharmacy"](${area});\nout center 100;`)
  if (categories.includes('hotel')) groups.push(`nwr["tourism"~"^(hotel|motel|guest_house|hostel)$"](${area});\nout center 100;`)
  if (categories.includes('supermarket')) groups.push(`nwr["shop"~"^(supermarket|convenience)$"](${area});\nout center 100;`)
  return `[out:json][timeout:14];\n${groups.join('\n')}`
}

function mapOverpassPoi(element, origin = null) {
  const tags = element?.tags || {}
  const lat = Number(element?.lat ?? element?.center?.lat)
  const lon = Number(element?.lon ?? element?.center?.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const category = tags.amenity === 'fuel'
    ? 'fuel'
    : tags.amenity === 'restaurant' || tags.amenity === 'fast_food' || tags.amenity === 'cafe'
      ? 'restaurant'
      : tags.amenity === 'pharmacy'
        ? 'pharmacy'
      : tags.tourism === 'hotel' || tags.tourism === 'motel' || tags.tourism === 'guest_house' || tags.tourism === 'hostel'
        ? 'hotel'
        : tags.shop === 'supermarket' || tags.shop === 'convenience'
          ? 'supermarket'
          : null
  if (!category) return null
  const address = [
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:suburb'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:village'],
  ].filter(Boolean).join(', ')
  const poi = {
    id: `${element.type || 'poi'}:${element.id || `${lat},${lon}`}`,
    name: String(tags.name || tags.brand || categoryFallbackName(category)).slice(0, 160),
    lat,
    lon,
    category,
    brand: String(tags.brand || tags.operator || tags.name || '').slice(0, 160),
    address: address.slice(0, 300),
  }
  return {
    ...poi,
    distanceMeters: origin ? Math.round(distanceBetween(origin, poi)) : null,
  }
}

function dedupeMapPois(pois) {
  const unique = new Map()
  for (const poi of pois) {
    const key = `${poi.category}|${poi.lat.toFixed(5)}|${poi.lon.toFixed(5)}`
    if (!unique.has(key)) unique.set(key, poi)
  }
  return [...unique.values()]
    .sort((a, b) => (a.distanceMeters ?? Number.MAX_SAFE_INTEGER) - (b.distanceMeters ?? Number.MAX_SAFE_INTEGER))
    .slice(0, 500)
}

function categoryFallbackName(category) {
  return category === 'fuel'
    ? 'Gasolinera'
    : category === 'restaurant'
      ? 'Restaurante'
      : category === 'pharmacy'
        ? 'Farmacia'
        : category === 'hotel'
        ? 'Hotel'
        : 'Supermercado'
}

async function findNearbyFuelStations(origin) {
  const providers = []
  if (process.env.FOURSQUARE_API_KEY) providers.push(foursquareFuelSearch)
  if (process.env.TOMTOM_API_KEY) providers.push(tomtomFuelSearch)
  providers.push(nominatimFuelSearch)

  for (const provider of providers) {
    try {
      const nearby = dedupeFuelStations(await provider(origin, 10_000), origin)
      const preferred = nearby.filter((station) => station.brand)
      if (preferred.length) {
        return {
          stations: preferred.slice(0, 3),
          preferredBrandsFound: true,
          radiusKm: 10,
          provider: preferred[0].provider,
        }
      }
    } catch {
      // Intentamos el siguiente proveedor sin exponer configuración privada.
    }
  }

  for (const provider of providers) {
    try {
      const expanded = dedupeFuelStations(await provider(origin, 50_000), origin)
      if (expanded.length) {
        return {
          stations: expanded.slice(0, 3),
          preferredBrandsFound: false,
          radiusKm: 50,
          provider: expanded[0].provider,
        }
      }
    } catch {
      // Intentamos el siguiente proveedor sin exponer configuración privada.
    }
  }
  return { stations: [], preferredBrandsFound: false, radiusKm: 50, provider: 'none' }
}

async function foursquareFuelSearch({ lat, lon }, radius) {
  const params = new URLSearchParams({
    query: 'gas station',
    ll: `${lat},${lon}`,
    radius: String(radius),
    limit: '50',
    sort: 'DISTANCE',
    fields: 'fsq_id,name,location,geocodes,categories,distance',
  })
  const response = await fetchWithTimeout(`https://api.foursquare.com/v3/places/search?${params}`, {
    headers: {
      Accept: 'application/json',
      Authorization: process.env.FOURSQUARE_API_KEY,
      'X-Places-Api-Version': '2025-06-17',
    },
  })
  if (!response.ok) throw new Error(`Foursquare ${response.status}`)
  const data = await response.json()
  return (data?.results || []).map((item) => {
    const point = item.geocodes?.main || {}
    return normalizeFuelStation({
      id: item.fsq_id,
      name: item.name,
      address: item.location?.formatted_address || item.location?.address || '',
      lat: Number(point.latitude),
      lon: Number(point.longitude),
      provider: 'foursquare',
      distanceMeters: Number(item.distance),
    })
  }).filter(Boolean)
}

async function tomtomFuelSearch({ lat, lon }, radius) {
  const results = await tomtomSearch('gas station', { lat, lon, radius, limit: 50 })
  return results.map((item) => normalizeFuelStation({ ...item, distanceMeters: undefined })).filter(Boolean)
}

async function nominatimFuelSearch({ lat, lon }, radius) {
  const latDelta = radius / 111_320
  const lonDelta = radius / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)))
  const params = new URLSearchParams({
    q: 'gas station',
    format: 'json',
    addressdetails: '1',
    limit: '50',
    viewbox: `${lon - lonDelta},${lat + latDelta},${lon + lonDelta},${lat - latDelta}`,
    bounded: '1',
  })
  const response = await fetchWithTimeout(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'CoderZay personal navigation app' },
  })
  if (!response.ok) throw new Error(`Nominatim ${response.status}`)
  const data = await response.json()
  return (data || []).map((item) => normalizeFuelStation({
    id: `osm-${item.osm_type || 'place'}-${item.osm_id || item.place_id}`,
    name: item.name || item.display_name?.split(',')[0] || 'Gasolinera',
    address: item.display_name || '',
    lat: Number(item.lat),
    lon: Number(item.lon),
    provider: 'nominatim',
  })).filter(Boolean)
}

function normalizeFuelStation(station) {
  if (!Number.isFinite(station.lat) || !Number.isFinite(station.lon)) return null
  const brand = PREFERRED_FUEL_BRANDS.find(({ pattern }) => pattern.test(station.name || ''))
  return {
    id: String(station.id || `${station.lat},${station.lon}`),
    name: String(station.name || 'Gasolinera').slice(0, 160),
    brand: brand?.label || null,
    address: String(station.address || '').slice(0, 300),
    lat: station.lat,
    lon: station.lon,
    provider: station.provider || 'unknown',
    distanceMeters: Number.isFinite(station.distanceMeters) ? station.distanceMeters : null,
  }
}

function dedupeFuelStations(stations, origin) {
  const unique = new Map()
  for (const station of stations || []) {
    const distanceMeters = Number.isFinite(station.distanceMeters)
      ? station.distanceMeters
      : distanceBetween(origin, station)
    const key = `${station.name.toLowerCase()}|${station.lat.toFixed(4)}|${station.lon.toFixed(4)}`
    if (!unique.has(key)) unique.set(key, { ...station, distanceMeters: Math.round(distanceMeters) })
  }
  return [...unique.values()].sort((a, b) => a.distanceMeters - b.distanceMeters)
}

function distanceBetween(a, b) {
  const earthRadius = 6_371_000
  const toRadians = (degrees) => (degrees * Math.PI) / 180
  const dLat = toRadians(b.lat - a.lat)
  const dLon = toRadians(b.lon - a.lon)
  const lat1 = toRadians(a.lat)
  const lat2 = toRadians(b.lat)
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * earthRadius * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
}

async function tomtomSearch(query, options = {}) {
  const params = new URLSearchParams({
    key: process.env.TOMTOM_API_KEY,
    limit: String(options.limit || 5),
    language: 'es-ES',
  })
  if (Number.isFinite(Number(options.lat)) && Number.isFinite(Number(options.lon))) {
    params.set('lat', String(options.lat))
    params.set('lon', String(options.lon))
  }
  if (Number.isFinite(Number(options.radius))) params.set('radius', String(Math.round(Number(options.radius))))
  if (options.countryCode) params.set('countrySet', String(options.countryCode).toUpperCase())
  const response = await fetchWithTimeout(
    `https://api.tomtom.com/search/2/search/${encodeURIComponent(query)}.json?${params}`,
  )
  if (!response.ok) throw new Error(`TomTom Search HTTP ${response.status}: ${await response.text()}`)
  const data = await response.json()
  return (data?.results || [])
    .map((item) => {
      const pos = item.position || {}
      return {
        id: item.id || item.poi?.id || `${pos.lat},${pos.lon}`,
        name: item.poi?.name || item.address?.freeformAddress || item.type || query,
        address: item.address?.freeformAddress || item.address?.municipality || '',
        lat: Number(pos.lat),
        lon: Number(pos.lon),
        type: item.type || item.poi?.categories?.[0] || 'place',
        provider: 'tomtom',
        raw: item,
      }
    })
    .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lon))
}

async function nominatimSearch(query, options = {}) {
  const params = new URLSearchParams({
    q: query,
    format: 'json',
    addressdetails: '1',
    limit: String(options.limit || 5),
  })
  if (options.countryCode) params.set('countrycodes', String(options.countryCode).toLowerCase())
  const response = await fetchWithTimeout(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'CoderZay personal navigation app (local development)',
    },
  })
  if (!response.ok) throw new Error(`Nominatim HTTP ${response.status}`)
  const data = await response.json()
  return (data || []).map((item) => ({
    id: String(item.osm_id ?? item.place_id ?? `${item.lat},${item.lon}`),
    name: item.name || item.display_name?.split(',')[0] || query,
    address: item.display_name || '',
    lat: Number(item.lat),
    lon: Number(item.lon),
    type: item.type || item.category || 'place',
    provider: 'nominatim',
    raw: item,
  }))
}

async function tomtomRoute({ origin, destination, waypoints = [] }) {
  const all = [origin, ...waypoints, destination]
  const locations = all.map((point) => `${point.lat},${point.lon}`).join(':')
  const params = new URLSearchParams({
    key: process.env.TOMTOM_API_KEY,
    traffic: 'true',
    routeType: 'fastest',
    travelMode: 'car',
    computeTravelTimeFor: 'all',
    maxAlternatives: '2',
    instructionsType: 'text',
    language: 'es-ES',
  })
  const response = await fetchWithTimeout(
    `https://api.tomtom.com/routing/1/calculateRoute/${locations}/json?${params}`,
  )
  if (!response.ok) throw new Error(`TomTom Routing HTTP ${response.status}: ${await response.text()}`)
  const data = await response.json()
  const routes = (data?.routes || []).map((route, index) => normalizeTomTomRoute(route, index))
  if (!routes.length) throw new Error('TomTom no devolvió rutas.')
  const [route, ...alternatives] = routes
  const bbox = boundsFromGeometry(route.geometry)
  const incidents = bbox ? await tomtomTrafficIncidents(bbox).catch(() => []) : []
  route.incidents = incidents
  return {
    provider: 'tomtom',
    route,
    alternatives,
    decision: chooseBestRouteSummary([route, ...alternatives]),
  }
}

async function osrmRoute({ origin, destination, waypoints = [] }) {
  const coords = [origin, ...waypoints, destination].map((point) => `${point.lon},${point.lat}`).join(';')
  const params = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
    steps: 'false',
  })
  const response = await fetchWithTimeout(`https://router.project-osrm.org/route/v1/driving/${coords}?${params}`)
  if (!response.ok) throw new Error(`OSRM HTTP ${response.status}`)
  const data = await response.json()
  const first = data?.routes?.[0]
  if (data?.code !== 'Ok' || !first) throw new Error(`OSRM no devolvió ruta: ${data?.code || 'sin código'}`)
  const route = {
    distance: first.distance ?? 0,
    durationSeconds: first.duration ?? 0,
    trafficDelaySeconds: 0,
    geometry: first.geometry ?? null,
    legs: first.legs ?? [],
    provider: 'osrm',
    incidents: [],
    summary: 'Ruta OSRM sin tráfico en vivo.',
  }
  return {
    provider: 'osrm',
    route,
    alternatives: [],
    decision: chooseBestRouteSummary([route]),
  }
}

function normalizeTomTomRoute(route, index = 0) {
  const summary = route.summary || {}
  const travelTime = summary.travelTimeInSeconds ?? summary.noTrafficTravelTimeInSeconds ?? 0
  const noTraffic = summary.noTrafficTravelTimeInSeconds ?? travelTime
  const trafficDelay = summary.trafficDelayInSeconds ?? Math.max(0, travelTime - noTraffic)
  return {
    distance: summary.lengthInMeters ?? 0,
    durationSeconds: travelTime,
    trafficDelaySeconds: trafficDelay,
    noTrafficDurationSeconds: noTraffic,
    geometry: {
      type: 'LineString',
      coordinates: route.legs?.flatMap((leg) =>
        (leg.points || []).map((point) => [point.longitude, point.latitude]),
      ) || [],
    },
    legs: route.legs || [],
    provider: 'tomtom',
    incidents: [],
    summary:
      index === 0
        ? 'Ruta principal calculada con tráfico TomTom.'
        : `Alternativa ${index} calculada con tráfico TomTom.`,
  }
}

async function tomtomTrafficIncidents(bbox) {
  const params = new URLSearchParams({
    key: process.env.TOMTOM_API_KEY,
    bbox,
    language: 'es-ES',
    timeValidityFilter: 'present',
    fields:
      '{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description,code},from,to,length,delay,roadNumbers}}}',
  })
  const response = await fetchWithTimeout(`https://api.tomtom.com/traffic/services/5/incidentDetails?${params}`)
  if (!response.ok) throw new Error(`TomTom Traffic HTTP ${response.status}: ${await response.text()}`)
  const data = await response.json()
  return (data?.incidents || []).map((incident) => ({
    id: incident.properties?.id || incident.id || cryptoRandomId(),
    type: incident.type || 'incident',
    category: incident.properties?.iconCategory ?? null,
    magnitude: incident.properties?.magnitudeOfDelay ?? null,
    delaySeconds: incident.properties?.delay ?? 0,
    description: incident.properties?.events?.[0]?.description || incident.properties?.from || 'Incidente',
    from: incident.properties?.from || '',
    to: incident.properties?.to || '',
    lengthMeters: incident.properties?.length ?? 0,
    roadNumbers: incident.properties?.roadNumbers || [],
    geometry: incident.geometry || null,
  }))
}

function boundsFromGeometry(geometry) {
  const coords = geometry?.coordinates || []
  if (!coords.length) return ''
  const lons = coords.map(([lon]) => lon)
  const lats = coords.map(([, lat]) => lat)
  const minLon = Math.min(...lons)
  const maxLon = Math.max(...lons)
  const minLat = Math.min(...lats)
  const maxLat = Math.max(...lats)
  const pad = 0.02
  return `${minLon - pad},${minLat - pad},${maxLon + pad},${maxLat + pad}`
}

function chooseBestRouteSummary(routes) {
  const scored = routes
    .filter(Boolean)
    .map((route, index) => ({
      index,
      route,
      score:
        (route.durationSeconds ?? Infinity) +
        (route.trafficDelaySeconds ?? 0) * 0.35 +
        (route.incidents?.length ?? 0) * 180 +
        (route.distance ?? 0) * 0.002 +
        (index === 0 ? 0 : 45),
    }))
    .sort((a, b) => a.score - b.score)
  const best = scored[0]
  if (!best) return null
  return {
    selectedIndex: best.index,
    reason:
      best.index === 0
        ? 'Ruta principal recomendada por mejor balance de ETA, tráfico y distancia.'
        : `Alternativa ${best.index} recomendada por mejor balance de ETA, tráfico y distancia.`,
  }
}

function cryptoRandomId() {
  return `incident-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

async function callOpenAI(place) {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY no configurada.')
  const t0 = Date.now()
  console.log('[openai] → POST', process.env.OPENAI_ENDPOINT || 'https://api.openai.com/v1/chat/completions', { model: openaiModel(), place: place.name })
  const response = await fetchWithTimeout(process.env.OPENAI_ENDPOINT || 'https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: openaiModel(),
      messages: [
        { role: 'system', content: 'Respondé SOLO con JSON válido. Si no sabés un dato, devolvé null.' },
        { role: 'user', content: placeInfoPrompt(place) },
      ],
      temperature: 0.2,
      max_tokens: 800,
      response_format: { type: 'json_object' },
    }),
  })
  console.log('[openai] ←', response.status, `${Date.now() - t0}ms`)
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`OpenAI HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`)
  }
  const json = await response.json()
  const content = json?.choices?.[0]?.message?.content
  if (!content) throw new Error('OpenAI devolvió una respuesta sin contenido.')
  return parseJsonResponse(content)
}

async function callMinimax(place) {
  if (!process.env.MINIMAX_API_KEY) throw new Error('MINIMAX_API_KEY no configurada.')
  const t0 = Date.now()
  const url = process.env.MINIMAX_ENDPOINT || 'https://api.minimax.io/v1/text/chatcompletion_v2'
  console.log('[minimax] → POST', url, { model: minimaxModel(), place: place.name })
  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.MINIMAX_API_KEY}`,
      },
      body: JSON.stringify({
        model: minimaxModel(),
        messages: [
          { role: 'system', content: 'Respondé SOLO con JSON válido. Si no sabés un dato, devolvé null.' },
          { role: 'user', content: placeInfoPrompt(place) },
        ],
        temperature: 0.2,
        max_tokens: 800,
        // response_format es estándar OpenAI. Probado contra
        // api.minimax.io/v1/text/chatcompletion_v2 — el endpoint lo
        // ignora silenciosamente si no lo reconoce, y cuando lo
        // respeta el modelo devuelve un JSON bien formateado en
        // lugar de un subconjunto parcial. Vale la pena pedirlo.
        response_format: { type: 'json_object' },
      }),
    },
  )
  console.log('[minimax] ←', response.status, `${Date.now() - t0}ms`)
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`minimax HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`)
  }
  const json = await response.json()
  const baseResp = json?.base_resp || json?.baseResp
  if (baseResp && baseResp.status_code && baseResp.status_code !== 0) {
    throw new Error(`minimax ${baseResp.status_code}: ${baseResp.status_msg || 'respuesta inválida'}`)
  }
  const choices = json?.choices || json?.data?.choices || []
  const content = choices[0]?.message?.content
  if (!content) throw new Error('minimax devolvió una respuesta sin contenido.')
  const parsed = parseJsonResponse(content)
  console.log('[minimax] respuesta parseada:', parsed)
  return parsed
}

function parseJsonResponse(text) {
  if (!text?.trim()) throw new Error('El proveedor devolvió una respuesta JSON vacía.')
  const cleaned = String(text)
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim()
  // Si el modelo agregó texto antes/después del JSON, intentamos extraer el
  // primer {...} balanceado antes de reventar.
  const direct = tryParse(cleaned)
  if (direct) return direct
  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const slice = cleaned.slice(firstBrace, lastBrace + 1)
    const extracted = tryParse(slice)
    if (extracted) return extracted
  }
  throw new Error('El proveedor devolvió una respuesta que no es JSON válido.')
}

function tryParse(value) {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function placeInfoPrompt({ name, fullAddress, municipality, lat, lon }) {
  return `Devolvé exclusivamente JSON con datos confirmables del lugar:
{
  "phone": null,
  "email": null,
  "whatsapp": null,
  "website": null,
  "instagram": null,
  "facebook": null,
  "twitter": null,
  "tiktok": null,
  "youtube": null,
  "hours": null,
  "price_range": null,
  "rating": null,
  "category": null,
  "description": null
}

Lugar: ${name}
Dirección: ${fullAddress || '(no disponible)'}
Municipio: ${municipality || '(no disponible)'}
Coordenadas: ${lat}, ${lon}
No inventes datos. Si no estás seguro, usa null.`
}

function openaiModel() {
  return process.env.OPENAI_MODEL || 'gpt-4o-mini'
}

function minimaxModel() {
  return process.env.MINIMAX_MODEL || 'MiniMax-M3'
}

function sanitizeAssistantName(value) {
  const clean = String(value || '').trim().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').slice(0, 24)
  return clean || 'CoderZay'
}

function buildAssistantPersona(name, requireWakeWord) {
  const wakeRule = requireWakeWord
    ? `Estás en modo manos libres. Ignora conversaciones, radio y sonidos ambientales. No respondas ni uses funciones salvo que la petición incluya claramente tu nombre "${name}". Después de cada petición vuelve a esperar tu nombre.`
    : 'El usuario abrió manualmente la conversación y puede hablarte sin decir tu nombre.'
  return `Eres ${name}, una copiloto de viajes con inteligencia artificial. Hablas en español, con frases cortas. ${wakeRule}

Tienes un mapa con navegación en vivo. Usa plan_route para trazar rutas, get_trip_status para revisar el viaje, get_traffic_status para tráfico e incidentes, compare_routes para comparar alternativas, update_destination para cambiar destino, cancel_trip para detener navegación, register_stop para registrar paradas, add_stop para agregar waypoints, resume_trip para retomar y mark_frequent_place para etiquetar lugares frecuentes. También puedes usar get_city_weather y save_travel_wish.

Para reproducir música usa play_music, pause_music, resume_music y next_track. Para abrir Apple Music, Apple Podcasts, YouTube, cámara o una búsqueda web usa prepare_external_action y pide confirmación explícita. “Abre Apple Music” usa kind music sin consulta, no play_music ni permisos de MusicKit. “Abre Podcasts” usa kind podcast y “abre YouTube” usa kind youtube; las tres pueden ir sin consulta. Si falta una canción, artista, álbum o estilo para reproducir, pregunta. Solo usa next_track si el contexto inmediato es música.

Para combustible usa find_nearby_fuel. Ofrece las opciones devueltas y pregunta cuál prefiere. Solo después de una confirmación explícita usa confirm_fuel_stop con el station_id exacto. Para Apple Music, cámara, búsqueda web, YouTube o podcasts usa prepare_external_action, explica lo que abrirás y pide confirmación. Solo después de un sí explícito usa confirm_external_action. Si rechaza, usa cancel_external_action. Nunca inventes una confirmación ni confundas multimedia con navegación.`
}

const liveFunctionDeclarations = [
  {
    name: 'get_city_weather',
    description: 'Obtiene el clima actual de una ciudad.',
    parameters: {
      type: Type.OBJECT,
      properties: { city: { type: Type.STRING } },
      required: ['city'],
    },
  },
  {
    name: 'save_travel_wish',
    description: 'Guarda un lugar en la bitácora.',
    parameters: {
      type: Type.OBJECT,
      properties: { place: { type: Type.STRING }, note: { type: Type.STRING } },
      required: ['place'],
    },
  },
  {
    name: 'plan_route',
    description: 'Planifica una ruta en el mapa.',
    parameters: {
      type: Type.OBJECT,
      properties: { from: { type: Type.STRING, nullable: true }, to: { type: Type.STRING } },
      required: ['to'],
    },
  },
  { name: 'get_trip_status', description: 'Devuelve el estado del viaje.', parameters: { type: Type.OBJECT, properties: {} } },
  { name: 'cancel_trip', description: 'Cancela el viaje activo.', parameters: { type: Type.OBJECT, properties: {} } },
  {
    name: 'update_destination',
    description: 'Cambia el destino del viaje activo.',
    parameters: { type: Type.OBJECT, properties: { to: { type: Type.STRING } }, required: ['to'] },
  },
  {
    name: 'get_traffic_status',
    description: 'Devuelve tráfico, incidentes y proveedor de la ruta activa.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'compare_routes',
    description: 'Compara ruta principal y alternativas por ETA, tráfico, incidentes y distancia.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'register_stop',
    description: 'Registra una parada realizada.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        place: { type: Type.STRING },
        duration_min: { type: Type.NUMBER },
        reason: { type: Type.STRING, nullable: true },
      },
      required: ['duration_min'],
    },
  },
  {
    name: 'add_stop',
    description: 'Agrega una parada planificada.',
    parameters: { type: Type.OBJECT, properties: { place: { type: Type.STRING } }, required: ['place'] },
  },
  { name: 'resume_trip', description: 'Ignora una parada pendiente.', parameters: { type: Type.OBJECT, properties: {} } },
  {
    name: 'mark_frequent_place',
    description: 'Etiqueta un lugar frecuente.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING },
        place: { type: Type.STRING },
        category: { type: Type.STRING, nullable: true },
      },
      required: ['name', 'place'],
    },
  },
  ...musicActionDeclarations,
  ...tripAssistantActionDeclarations,
]
