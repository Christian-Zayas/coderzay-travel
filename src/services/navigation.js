import { hasApiProxy } from './runtime'
import { apiUrl } from './api'

export async function searchDestination(query, { limit = 5, biasLat, biasLon, scope, signal } = {}) {
  if (!(await hasApiProxy('navigationProxy'))) return null
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
  })
  if (Number.isFinite(biasLat) && Number.isFinite(biasLon)) {
    params.set('lat', String(biasLat))
    params.set('lon', String(biasLon))
  }
  if (scope?.countryCode) params.set('countryCode', scope.countryCode)
  if (scope?.country) params.set('country', scope.country)
  if (scope?.department) params.set('department', scope.department)
  const response = await fetch(apiUrl(`/api/navigation/search?${params}`), { signal })
  if (!response.ok) throw new Error(`Búsqueda de destino (HTTP ${response.status})`)
  const payload = await response.json()
  if (!payload.ok) throw new Error(payload.error || 'No pude buscar el destino.')
  return payload.results || []
}

export async function calculateNavigationRoute({ origin, destination, waypoints = [], signal } = {}) {
  if (!(await hasApiProxy('navigationProxy'))) return null
  const response = await fetch(apiUrl('/api/navigation/route'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ origin, destination, waypoints }),
    signal,
  })
  if (!response.ok) throw new Error(`Cálculo de ruta (HTTP ${response.status})`)
  const payload = await response.json()
  if (!payload.ok) throw new Error(payload.error || 'No pude calcular la ruta.')
  return payload
}

export async function getTrafficIncidents({ bbox, signal } = {}) {
  if (!(await hasApiProxy('navigationProxy'))) return null
  const params = new URLSearchParams({ bbox })
  const response = await fetch(apiUrl(`/api/navigation/traffic?${params}`), { signal })
  if (!response.ok) throw new Error(`Consulta de tráfico (HTTP ${response.status})`)
  const payload = await response.json()
  if (!payload.ok) throw new Error(payload.error || 'No pude consultar tráfico.')
  return payload
}
