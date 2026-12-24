import { useSessionStore } from '../store/session'
import { useOverpass } from './useOverpass'
import { fetchBackendPlaceInfo } from '../services/placeInfo'

/**
 * Obtiene datos de un comercio. Los proveedores con credenciales (Foursquare,
 * OpenAI y MiniMax) se consumen solo mediante el backend interno. El server
 * hace fallback automático entre ellos (minimax → openai → foursquare) cuando
 * el principal falla. Overpass sigue siendo el último respaldo, sin
 * credenciales, cuando el backend no está disponible o todos los proveedores
 * autenticados fallan.
 */
export function usePlaceInfo() {
  const store = useSessionStore()
  const { fetchPlaceInfo: fetchOverpass } = useOverpass()

  async function fetchPlaceInfo(place, { signal } = {}) {
    const provider = store.aiProvider || 'overpass'
    console.log('[usePlaceInfo] provider=', provider, 'place=', place)
    if (provider === 'overpass') {
      const r = await fetchOverpass(place)
      return { ...r, provider: 'overpass' }
    }

    try {
      const result = await fetchBackendPlaceInfo({ provider, place, signal })
      if (result?.ok) return result
      // El server agotó la cadena y devolvió ok:false con attempts[].
      // Bajamos a Overpass para tener al menos algo.
      console.log('[usePlaceInfo] backend devolvió ok:false, bajando a Overpass. attempts=', result?.attempts)
      return tryOverpassFallback(place, result?.error || 'El servicio de información no está disponible.')
    } catch (err) {
      console.log('[usePlaceInfo] backend tiró error:', err?.message)
      // Error de transporte (server caído, sin red, CORS). Overpass puede
      // seguir funcionando si el cliente tiene conexión directa.
      return tryOverpassFallback(place, err?.message || 'No pude obtener información del lugar.')
    }
  }

  async function tryOverpassFallback(place, originalError) {
    console.log('[usePlaceInfo] fallback Overpass por:', originalError)
    const result = await fetchOverpass(place)
    if (result.ok) return { ...result, provider: 'overpass', fallback: true, note: originalError }
    return {
      ok: false,
      provider: store.aiProvider,
      error: `${originalError} El respaldo de OpenStreetMap tampoco está disponible.`,
    }
  }

  return { fetchPlaceInfo }
}
