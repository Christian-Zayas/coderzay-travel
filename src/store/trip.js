import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

const ACTIVE_TRIP_STORAGE_KEY = 'coderzay:active-trip'

function loadPersistedTrip() {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(ACTIVE_TRIP_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    // Un viaje activo necesita origin, destination y route. Si falta alguno
    // pero igual quedó guardado un lastPosition (después de un clear con
    // preservePosition), lo aceptamos igual: el marker se restaura sin ruta.
    if (parsed?.active && parsed?.origin && parsed?.destination && parsed?.route) return parsed
    if (parsed?.lastPosition) return parsed
    return null
  } catch {
    return null
  }
}

function savePersistedTrip(payload) {
  if (typeof localStorage === 'undefined') return
  localStorage.setItem(ACTIVE_TRIP_STORAGE_KEY, JSON.stringify(payload))
}

function clearPersistedTrip() {
  if (typeof localStorage === 'undefined') return
  localStorage.removeItem(ACTIVE_TRIP_STORAGE_KEY)
}

/**
 * Estado del viaje activo.
 *
 * FASE 4: se agregan los campos que las fases 5-8 van a usar.
 *   - startedAt: timestamp del inicio del viaje (para calcular tiempos).
 *   - lastPosition: última posición GPS conocida.
 *   - stops: paradas registradas con su duración.
 *   - accumulatedStopTime: suma de los minutos de paradas ya consumidos.
 *   - pendingStopDuration: tiempo de la parada actual en curso (si CoderZay
 *     está "esperando" que termines).
 *   - lastRecalculationAt: timestamp del último recálculo (evita polling).
 *
 * El store NO contiene lógica: solo datos. La lógica vive en useTrip.js.
 * Eso permite que CoderZay y la UI lean lo mismo sin acoplarse.
 */
export const useTripStore = defineStore('trip', () => {
  const persisted = loadPersistedTrip()
  const active = ref(!!persisted?.active)
  const origin = ref(persisted?.origin || null) // { name, lat, lon }
  const destination = ref(persisted?.destination || null) // { name, lat, lon }
  const waypoints = ref(persisted?.waypoints || []) // [{ name, lat, lon }]

  const route = ref(persisted?.route || null) // { distance, durationSeconds, trafficDelaySeconds, geometry, legs, summary }
  const alternatives = ref(persisted?.alternatives || [])
  const isCalculating = ref(false)
  const lastError = ref('')

  // FASE 4-5
  const startedAt = ref(persisted?.startedAt || null)
  const lastPosition = ref(persisted?.lastPosition || null) // { lat, lon, accuracy, speed, heading, timestamp }
  const isTracking = ref(false)
  // true cuando el usuario arrastró manualmente el marker. Mientras esté en
  // true, el tracking GPS se pausa para no pisar la posición elegida.
  const isPositionManual = ref(false)

  // FASE 4-7-8: paradas
  const stops = ref(persisted?.stops || []) // [{ place, durationMin, reason, startedAt, endedAt, coords }]
  const accumulatedStopTime = ref(persisted?.accumulatedStopTime || 0) // segundos ya consumidos en paradas
  const pendingStop = ref(persisted?.pendingStop || null) // { place, reason, startedAt } mientras la parada está activa

  // FASE 6: control de recálculo
  const lastRecalculationAt = ref(persisted?.lastRecalculationAt || null)
  const isOffRoute = ref(false) // true cuando el GPS detecta desvío

  // Métricas derivadas
  const distanceMeters = computed(() => route.value?.distance ?? 0)
  const drivingDurationSeconds = computed(() => route.value?.durationSeconds ?? 0)
  const trafficDelaySeconds = computed(() => route.value?.trafficDelaySeconds ?? 0)
  const routeProvider = computed(() => route.value?.provider ?? '')
  const trafficIncidents = computed(() => route.value?.incidents ?? [])
  const trafficIncidentCount = computed(() => trafficIncidents.value.length)

  /**
   * ETA final: tiempo de manejo actualizado por OSRM + tiempo de
   * paradas ya acumulado + tiempo de la parada pendiente (si hay).
   * NO se duplica el tráfico: el drivingEta ya lo incluye (cuando se
   * integre un provider con tráfico en vivo, esto queda igual).
   */
  const finalEtaSeconds = computed(() => {
    const driving = drivingDurationSeconds.value
    const stopsDone = accumulatedStopTime.value
    const pending = pendingStop.value
      ? Math.max(0, Math.floor((Date.now() - new Date(pending.startedAt).getTime()) / 1000))
      : 0
    return driving + stopsDone + pending
  })

  const distanceKm = computed(() => (distanceMeters.value / 1000).toFixed(1))
  const durationMin = computed(() => Math.round(drivingDurationSeconds.value / 60))
  const finalEtaMin = computed(() => Math.round(finalEtaSeconds.value / 60))

  function persistActiveTrip() {
    if (!active.value || !origin.value || !destination.value || !route.value) {
      clearPersistedTrip()
      return
    }
    savePersistedTrip({
      active: active.value,
      origin: origin.value,
      destination: destination.value,
      waypoints: waypoints.value,
      route: route.value,
      alternatives: alternatives.value,
      startedAt: startedAt.value,
      lastPosition: lastPosition.value,
      stops: stops.value,
      accumulatedStopTime: accumulatedStopTime.value,
      pendingStop: pendingStop.value,
      lastRecalculationAt: lastRecalculationAt.value,
    })
  }

  function setRoute({ origin: o, destination: d, waypoints: w = [], route: r, alternatives: a = [] }) {
    origin.value = o
    destination.value = d
    waypoints.value = w
    route.value = r
    alternatives.value = a
    active.value = !!(o && d && r)
    if (active.value && !startedAt.value) startedAt.value = new Date().toISOString()
    lastError.value = ''
    lastRecalculationAt.value = new Date().toISOString()
    persistActiveTrip()
  }

  function setOrigin(o) {
    origin.value = o
    persistActiveTrip()
  }
  function setDestination(d) {
    destination.value = d
    persistActiveTrip()
  }

  function setCalculating(value) {
    isCalculating.value = !!value
  }

  function setError(message) {
    lastError.value = message
    isCalculating.value = false
  }

  function setPosition(pos) {
    lastPosition.value = pos
    persistActiveTrip()
  }

  function setTracking(value) {
    isTracking.value = !!value
  }

  function setPositionManual(value) {
    isPositionManual.value = !!value
  }

  function setOffRoute(value) {
    isOffRoute.value = !!value
  }

  /**
   * Registra una parada finalizada y suma su duración al tiempo acumulado.
   * Devuelve el ETA final actualizado para que CoderZay lo pueda anunciar.
   */
  function registerStop({ place, durationMin, reason, coords }) {
    const now = new Date()
    const endedAt = now.toISOString()
    const startedAtIso = pendingStop.value?.startedAt
      ? new Date(new Date(pendingStop.value.startedAt).getTime() - durationMin * 60_000).toISOString()
      : new Date(now.getTime() - durationMin * 60_000).toISOString()
    const stop = {
      place: place || pendingStop.value?.place || 'Parada',
      durationMin,
      reason: reason || pendingStop.value?.reason || 'other',
      coords: coords || lastPosition.value || null,
      startedAt: startedAtIso,
      endedAt,
    }
    stops.value = [stop, ...stops.value]
    accumulatedStopTime.value += durationMin * 60
    pendingStop.value = null
    persistActiveTrip()
    return stop
  }

  /**
   * Marca una parada como "en curso" (todavía no sabemos cuánto va a durar).
   * Se usa cuando CoderZay detecta que probablemente paraste y va a preguntar.
   */
  function beginPendingStop({ place, reason, coords, startedAt }) {
    pendingStop.value = {
      place: place || 'Parada',
      reason: reason || 'other',
      coords: coords || lastPosition.value || null,
      startedAt: startedAt || new Date().toISOString(),
    }
    persistActiveTrip()
  }

  function clearPendingStop() {
    pendingStop.value = null
    persistActiveTrip()
  }

  function clear({ preservePosition = false } = {}) {
    const lastKnownPosition = lastPosition.value
    active.value = false
    origin.value = null
    destination.value = null
    waypoints.value = []
    route.value = null
    alternatives.value = []
    isCalculating.value = false
    lastError.value = ''
    startedAt.value = null
    lastPosition.value = preservePosition ? lastKnownPosition : null
    isTracking.value = false
    stops.value = []
    accumulatedStopTime.value = 0
    pendingStop.value = null
    lastRecalculationAt.value = null
    isOffRoute.value = false
    // Cuando preservamos la posición, persistimos un mini-payload que sólo
    // guarda lastPosition, así un reload de la app la mantiene en el mapa.
    if (preservePosition && lastKnownPosition) {
      savePersistedTrip({ lastPosition: lastKnownPosition, active: false, origin: null, destination: null, route: null, waypoints: [], alternatives: [], startedAt: null, stops: [], accumulatedStopTime: 0 })
    } else {
      clearPersistedTrip()
    }
  }

  return {
    // state
    active,
    origin,
    destination,
    waypoints,
    route,
    alternatives,
    isCalculating,
    lastError,
    startedAt,
    lastPosition,
    isTracking,
    isPositionManual,
    stops,
    accumulatedStopTime,
    pendingStop,
    lastRecalculationAt,
    isOffRoute,
    // computed
    distanceMeters,
    distanceKm,
    drivingDurationSeconds,
    durationMin,
    trafficDelaySeconds,
    routeProvider,
    trafficIncidents,
    trafficIncidentCount,
    finalEtaSeconds,
    finalEtaMin,
    // setters
    setRoute,
    setOrigin,
    setDestination,
    setCalculating,
    setError,
    setPosition,
    setTracking,
    setPositionManual,
    setOffRoute,
    registerStop,
    beginPendingStop,
    clearPendingStop,
    clear,
    persistActiveTrip,
  }
})

export const _internal = {
  ACTIVE_TRIP_STORAGE_KEY,
  loadPersistedTrip,
}
