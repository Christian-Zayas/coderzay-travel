import { watch } from 'vue'
import { useRoute } from './useRoute'
import { useTripStore } from '../store/trip'
import { useLocation } from './useLocation'
import { useReroute } from './useReroute'
import { usePlacesStore } from '../store/places'

let tripController = null

/**
 * Composable de alto nivel que orquesta el viaje.
 *
 * Responsabilidades:
 *  - Planificar / actualizar / cancelar rutas (delegando a useRoute).
 *  - Recalcular ruta cuando hay desvío (FASE 6).
 *  - Registrar visitas a lugares para alimentar lugares frecuentes (FASE 9).
 *  - Exponer helpers para que CoderZay formule respuestas en lenguaje natural.
 *
 * Nota: el tracking de GPS ahora es continuo y lo arranca App.vue en
 * onMounted; este composable ya no lo gestiona para no competir con la
 * suscripción global.
 */
export function useTrip() {
  if (tripController) return tripController

  const trip = useTripStore()
  const places = usePlacesStore()
  const { planRoute } = useRoute()
  const location = useLocation()
  const reroute = useReroute()

  // Resetear el flag offRoute al cancelar/terminar un viaje. El tracking de
  // GPS sigue corriendo en background, simplemente ya no hay polyline contra
  // la cual comparar.
  watch(
    () => trip.active,
    (isActive) => {
      if (!isActive) trip.setOffRoute(false)
    },
  )

  // Recálculo por desvío: si el flag se prende y hay viaje activo,
  // pedimos una nueva ruta desde la posición actual.
  watch(
    () => trip.isOffRoute,
    async (off) => {
      if (!off || !trip.active || !trip.lastPosition) return
      const result = await reroute.recalculateFromCurrentPosition({ reason: 'off_route' })
      if (result?.ok) {
        trip.setOffRoute(false)
      }
    },
  )

  async function startTrip({ from = null, to }) {
    if (!to) throw new Error('Falta el destino.')
    trip.setCalculating(true)
    try {
      // Si no se pasa `from` y tenemos posición GPS actual, usamos esa
      // como origen (caso típico: click en el mapa).
      let effectiveFrom = from
      if (!effectiveFrom && trip.lastPosition) {
        effectiveFrom = {
          name: 'Tu ubicación actual',
          lat: trip.lastPosition.lat,
          lon: trip.lastPosition.lon,
        }
      }
      const { origin, destination, route } = await planRoute({ from: effectiveFrom, to })
      // FASE 9: registrar visita para alimentar lugares frecuentes
      places.recordVisit({ name: destination.name, coords: { lat: destination.lat, lon: destination.lon } })
      const summary = buildRouteSummary({ origin, destination, route, fresh: true })
      return { ok: true, ...summary, origin, destination, route }
    } catch (err) {
      trip.setError(err.message)
      return { ok: false, summary: `No pude trazar la ruta. ${err.message}` }
    } finally {
      trip.setCalculating(false)
    }
  }

  async function changeDestination({ to }) {
    if (!trip.active || !trip.origin) {
      return startTrip({ to })
    }
    trip.setCalculating(true)
    try {
      const { destination, route } = await planRoute({ from: trip.origin, to })
      const summary = buildRouteSummary({
        origin: trip.origin,
        destination,
        route,
        fresh: false,
      })
      places.recordVisit({ name: destination.name, coords: { lat: destination.lat, lon: destination.lon } })
      return { ok: true, ...summary, destination, route }
    } catch (err) {
      trip.setError(err.message)
      return { ok: false, summary: `No pude cambiar el destino. ${err.message}` }
    } finally {
      trip.setCalculating(false)
    }
  }

  function cancelTrip() {
    if (!trip.active) return { ok: false, summary: 'No había ningún viaje activo.' }
    // Conservamos el último GPS para que la siguiente ruta arranque desde
    // donde está el usuario, sin mantener la navegación activa.
    trip.clear({ preservePosition: true })
    return { ok: true, summary: 'Listo, cancelé la ruta.' }
  }

  function getStatus() {
    if (!trip.active) return { ok: true, active: false, summary: 'No hay un viaje activo ahora mismo.' }
    const km = trip.distanceKm
    const min = trip.finalEtaMin
    const delay = Math.round(trip.trafficDelaySeconds / 60)
    const stopsCount = trip.stops.length
    const incidentsCount = trip.trafficIncidentCount
    const alternativesCount = trip.alternatives.length
    const provider = trip.routeProvider || 'osrm'
    let extra = ''
    if (delay > 0) extra += `, con ${delay} minutos de tráfico`
    if (incidentsCount > 0) extra += `, ${incidentsCount} incidente${incidentsCount > 1 ? 's' : ''} detectado${incidentsCount > 1 ? 's' : ''}`
    if (alternativesCount > 0) extra += `, con ${alternativesCount} alternativa${alternativesCount > 1 ? 's' : ''} disponible${alternativesCount > 1 ? 's' : ''}`
    if (stopsCount > 0) extra += `, contando ${stopsCount} parada${stopsCount > 1 ? 's' : ''}`
    return {
      ok: true,
      active: true,
      destination: trip.destination?.name,
      km,
      min,
      stopsCount,
      incidentsCount,
      alternativesCount,
      provider,
      decision: trip.route?.decision || null,
      summary: `Vas camino a ${trip.destination?.name}. Faltan unos ${km} kilómetros${extra}, tiempo estimado total: ${min} minutos.`,
    }
  }

  function getTrafficStatus() {
    if (!trip.active) return { ok: true, active: false, summary: 'No hay un viaje activo ahora mismo.' }
    const delay = Math.round(trip.trafficDelaySeconds / 60)
    const incidents = trip.trafficIncidents
    return {
      ok: true,
      active: true,
      provider: trip.routeProvider || 'osrm',
      delayMin: delay,
      incidents,
      alternatives: trip.alternatives,
      decision: trip.route?.decision || null,
      summary:
        delay || incidents.length
          ? `Hay ${delay} minutos de demora estimada y ${incidents.length} incidente${incidents.length === 1 ? '' : 's'} en la zona de la ruta.`
          : 'No tengo demoras o incidentes relevantes en la ruta actual.',
    }
  }

  tripController = {
    startTrip,
    changeDestination,
    cancelTrip,
    getStatus,
    getTrafficStatus,
  }
  return tripController
}

/**
 * Helper: arma el string que CoderZay lee para anunciar el resultado de
 * planificar/cambiar la ruta. Se centraliza acá para que las 2 tools
 * (plan_route y update_destination) hablen igual.
 */
function buildRouteSummary({ origin, destination, route, fresh }) {
  const km = (route.distance / 1000).toFixed(0)
  const min = Math.round(route.durationSeconds / 60)
  const delay = Math.round((route.trafficDelaySeconds || 0) / 60)
  const trafficNote = delay > 0 ? ` Hay ${delay} minutos de demora por tráfico.` : ''
  const verb = fresh ? 'trazada' : 'actualizada'
  return {
    km,
    min,
    delay,
    summary: `Ruta ${verb} desde ${origin.name} hasta ${destination.name}: ${km} kilómetros, unas ${min} minutos${trafficNote}.`,
  }
}
