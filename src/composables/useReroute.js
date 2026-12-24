import { useTripStore } from '../store/trip'
import { getRoute as osrmGetRoute } from '../services/routing'

// Cuántos segundos de mejora mínima se requieren para aceptar una nueva
// ruta. Evita que el sistema oscile entre dos rutas casi iguales (el
// "efecto Waze" que confunde al conductor).
const MIN_IMPROVEMENT_SECONDS = 120

// Ventana de hysteresis: si ya cambiamos la ruta hace menos de este
// tiempo, no la volvemos a cambiar automáticamente (esperamos a que se
// estabilice el tráfico).
const RECALC_COOLDOWN_MS = 5 * 60 * 1000

/**
 * Recálculo inteligente de ruta.
 *
 * Eventos que disparan recálculo:
 *  1) Desvío del usuario (isOffRoute true, manejado por useTrip.watch).
 *  2) update_destination (lo llama useTrip.changeDestination, que ya
 *     recalcula via useRoute).
 *  3) add_stop (FASE 7): si el viaje está activo, recalcula con la
 *     nueva parada como waypoint.
 *  4) Proactivo (FASE 10): un monitor externo llama
 *     `checkForBetterRoute()` cada 90s/500m y, si TomTom devuelve una
 *     ruta >=2min más rápida, la aplica y avisa.
 *
 * NO hay polling interno: el polling lo maneja el monitor (App.vue).
 *
 * Recalcular desde la posición actual usa la última coordenada GPS como
 * nuevo origen. Si no hay posición, mantiene el origen anterior.
 *
 * Routing: OSRM (OpenStreetMap) por default. Si TomTom está configurado
 * en el server, el endpoint /api/route devuelve tráfico en vivo y se usa
 * para las comparaciones proactivas.
 */
export function useReroute() {
  const trip = useTripStore()
  // Timestamp de la última vez que actualizamos la ruta proactivamente.
  // Lo usamos para hysteresis: si cambió hace poco, no la cambiamos de
  // nuevo (el tráfico fluctúa mucho y Waze aprendió por las malas).
  let lastProactiveChangeAt = 0

  async function recalculateFromCurrentPosition({ reason = 'manual' } = {}) {
    if (!trip.active || !trip.destination) {
      return { ok: false, reason: 'no_active_trip' }
    }

    const newOrigin = trip.lastPosition
      ? { name: 'Posición actual', lat: trip.lastPosition.lat, lon: trip.lastPosition.lon }
      : trip.origin

    trip.setCalculating(true)
    try {
      const route = await osrmGetRoute({
        origin: { lat: newOrigin.lat, lon: newOrigin.lon },
        destination: { lat: trip.destination.lat, lon: trip.destination.lon },
        waypoints: trip.waypoints,
      })
      trip.setRoute({
        origin: newOrigin,
        destination: trip.destination,
        waypoints: trip.waypoints,
        route,
        alternatives: route.alternatives || trip.alternatives,
      })
      return { ok: true, reason }
    } catch (err) {
      trip.setError(err.message)
      return { ok: false, reason: 'api_error', error: err.message }
    } finally {
      trip.setCalculating(false)
    }
  }

  async function recalculateWithWaypoint(waypoint) {
    if (!trip.active) return { ok: false, reason: 'no_active_trip' }
    if (!trip.destination) return { ok: false, reason: 'no_destination' }

    const newWaypoints = [...trip.waypoints, waypoint]
    trip.setCalculating(true)
    try {
      const route = await osrmGetRoute({
        origin: { lat: trip.origin.lat, lon: trip.origin.lon },
        destination: { lat: trip.destination.lat, lon: trip.destination.lon },
        waypoints: newWaypoints,
      })
      trip.setRoute({
        origin: trip.origin,
        destination: trip.destination,
        waypoints: newWaypoints,
        route,
        alternatives: route.alternatives || trip.alternatives,
      })
      return { ok: true }
    } catch (err) {
      trip.setError(err.message)
      return { ok: false, error: err.message }
    } finally {
      trip.setCalculating(false)
    }
  }

  /**
   * Chequea si TomTom propone una ruta mejor (>= MIN_IMPROVEMENT_SECONDS
   * más rápida) y, si la hay y pasó el cooldown, la aplica.
   *
   * Devuelve:
   *   { ok, changed, improvedSeconds, reason }
   *
   * Casos:
   *   - sin viaje activo        → { ok: false, reason: 'no_active_trip' }
   *   - sin TomTom configurado → { ok: false, reason: 'tomtom_unavailable' }
   *   - sin mejora suficiente   → { ok: true, changed: false, reason: 'no_improvement' }
   *   - en cooldown             → { ok: true, changed: false, reason: 'cooldown' }
   *   - mejora aplicada         → { ok: true, changed: true, improvedSeconds: N }
   */
  async function checkForBetterRoute() {
    if (!trip.active || !trip.destination) {
      return { ok: false, reason: 'no_active_trip' }
    }
    const position = trip.lastPosition
    if (!position || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)) {
      return { ok: false, reason: 'no_gps' }
    }
    // Hysteresis: si ya cambiamos hace poco, no cambiamos de nuevo.
    if (Date.now() - lastProactiveChangeAt < RECALC_COOLDOWN_MS) {
      return { ok: true, changed: false, reason: 'cooldown' }
    }
    // Pedimos una ruta fresca desde la posición actual. El server
    // detecta TomTom vs OSRM por la env var y devuelve tráfico en vivo
    // cuando está disponible.
    trip.setCalculating(true)
    try {
      const route = await osrmGetRoute({
        origin: { lat: position.lat, lon: position.lon },
        destination: { lat: trip.destination.lat, lon: trip.destination.lon },
        waypoints: trip.waypoints,
      })
      const newDuration = route?.durationSeconds || 0
      const currentDuration = trip.route?.durationSeconds || 0
      const improved = currentDuration - newDuration
      if (improved < MIN_IMPROVEMENT_SECONDS) {
        return { ok: true, changed: false, reason: 'no_improvement', improvedSeconds: improved }
      }
      // Hay mejora suficiente: actualizamos la ruta en el store y
      // marcamos el timestamp para el hysteresis.
      const newOrigin = { name: 'Posición actual', lat: position.lat, lon: position.lon }
      trip.setRoute({
        origin: newOrigin,
        destination: trip.destination,
        waypoints: trip.waypoints,
        route,
        alternatives: route.alternatives || trip.alternatives,
      })
      lastProactiveChangeAt = Date.now()
      return { ok: true, changed: true, improvedSeconds: improved, route }
    } catch (err) {
      return { ok: false, reason: 'api_error', error: err.message }
    } finally {
      trip.setCalculating(false)
    }
  }

  return {
    recalculateFromCurrentPosition,
    recalculateWithWaypoint,
    checkForBetterRoute,
  }
}
