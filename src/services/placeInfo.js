import { apiUrl } from './api'
import { hasApiProxy } from './runtime'

/** Solicita datos de un lugar al backend; las claves de proveedores nunca salen del servidor. */
export async function fetchBackendPlaceInfo({ provider, place, signal } = {}) {
  if (!(await hasApiProxy('placeInfoProxy'))) return null
  const url = apiUrl('/api/place-info')
  const body = JSON.stringify({ provider, place })
  console.log('[placeInfo] → POST', url, { provider, place })
  const t0 = performance.now()
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  })
  const elapsed = Math.round(performance.now() - t0)
  const payload = await response.json().catch(() => null)
  console.log('[placeInfo] ←', response.status, `${elapsed}ms`, { ok: payload?.ok, provider: payload?.provider, attempts: payload?.attempts })
  if (response.ok && payload?.ok) return payload
  throw new Error(payload?.error || `Información del lugar (HTTP ${response.status})`)
}
