import { fetchBackendPlaceInfo } from '../services/placeInfo'

/**
 * Adaptador de compatibilidad para datos Foursquare. La petición se realiza
 * exclusivamente por el backend para que el token de Foursquare no llegue al bundle.
 */
export function useFoursquare() {
  async function fetchPlaceInfo(place, { signal } = {}) {
    try {
      const result = await fetchBackendPlaceInfo({ provider: 'foursquare', place, signal })
      if (!result) return { ok: false, error: 'El servicio de lugares no está disponible.' }
      return { ...result, source: 'foursquare' }
    } catch (err) {
      return { ok: false, error: err?.message || 'Error con Foursquare.' }
    }
  }

  return { fetchPlaceInfo }
}
