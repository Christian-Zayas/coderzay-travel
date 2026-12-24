import { apiUrl } from './api'
import { hasApiProxy } from './runtime'

export async function findNearbyFuel({ lat, lon, signal } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error('Necesito tu ubicación actual para buscar gasolineras.')
  }
  if (!(await hasApiProxy('navigationProxy'))) {
    throw new Error('La búsqueda de gasolineras no está disponible en este momento.')
  }
  const params = new URLSearchParams({ lat: String(lat), lon: String(lon) })
  const response = await fetch(apiUrl(`/api/navigation/fuel?${params}`), { signal })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok || !payload.ok) {
    throw new Error(payload.error || 'No pude buscar gasolineras cercanas.')
  }
  return payload
}
