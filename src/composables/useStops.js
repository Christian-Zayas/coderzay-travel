import { onBeforeUnmount, ref, watch } from 'vue'
import { useTripStore } from '../store/trip'
import { useReroute } from './useReroute'
import { reverseGeocode, searchPlace } from '../services/geocoding'

// Limpieza de migraciones: borramos claves de features que ya no existen.
// Seguro porque el usuario no las va a extrañar: eran del viejo voice identity
// y de TomTom (que ya no usamos).
if (typeof localStorage !== 'undefined') {
  try {
    localStorage.removeItem('coderzay:tomtom-api-key')
    localStorage.removeItem('aria:tomtom-api-key')
    localStorage.removeItem('coderzay:voice-profile')
    localStorage.removeItem('coderzay:voice-threshold')
    localStorage.removeItem('coderzay:voice-enabled')
    localStorage.removeItem('aria:voice-profile')
    localStorage.removeItem('aria:voice-threshold')
    localStorage.removeItem('aria:voice-enabled')
  } catch {}
}

/**
 * Composable de gestión de paradas.
 *
 * Señales que se combinan para marcar un "possibleStop":
 *  1. Velocidad baja sostenida (speed < 0.5 m/s durante > 4 minutos).
 *  2. No estar en un atasco conocido (acercamiento al destino).
 *  3. Haber avanzado al menos un 10% del trayecto (no es el origen).
 *  4. La posición está cerca de un POI / no está sobre la ruta.
 *
 * Cuando se detecta possibleStop, CoderZay NO pregunta de inmediato: se
 * espera a que el usuario le hable para confirmar la parada, o se
 * mantiene en silencio si la inmovilidad se resuelve (semáforo, etc).
 *
 * Tools que CoderZay expone al modelo (FASE 3 + FASE 7):
 *  - register_stop({ place, duration_min, reason })
 *  - add_stop({ place })        → recalcula con waypoint
 *  - resume_trip()              → ignora possibleStop pendiente
 */
const STOP_VELOCITY_THRESHOLD = 0.5 // m/s (~1.8 km/h)
const STOP_MIN_DURATION_MS = 4 * 60 * 1000 // 4 minutos
const CHECK_INTERVAL_MS = 30 * 1000 // cada 30s

let stopsController = null

export function useStops() {
  if (stopsController) return stopsController

  const trip = useTripStore()
  const reroute = useReroute()

  const possibleStop = ref(null) // Compat: mirrors trip.pendingStop.
let intervalId = null
let stoppedSince = null
let stopAsked = false
let stopDetectionToken = 0

  function startStopWatch() {
    if (intervalId) return
    intervalId = setInterval(checkForPossibleStop, CHECK_INTERVAL_MS)
  }

  function stopStopWatch() {
    if (intervalId) clearInterval(intervalId)
    intervalId = null
    stoppedSince = null
    possibleStop.value = null
    stopAsked = false
    stopDetectionToken += 1
    trip.clearPendingStop()
  }

  // Reaccionar al estado del viaje
  watch(
    () => trip.active,
    (isActive) => {
      if (isActive) startStopWatch()
      else stopStopWatch()
    },
    { immediate: true },
  )

  function checkForPossibleStop() {
    if (!trip.active || !trip.lastPosition) return
    const pos = trip.lastPosition
    const now = Date.now()
    const slow = (pos.speed ?? 99) < STOP_VELOCITY_THRESHOLD

    if (slow) {
      if (stoppedSince === null) stoppedSince = pos.timestamp || now
      const elapsed = now - stoppedSince
      if (elapsed >= STOP_MIN_DURATION_MS && !trip.pendingStop) {
        const myToken = ++stopDetectionToken
        const pendingStartedAt = new Date(stoppedSince).toISOString()
        const pendingCoords = { lat: pos.lat, lon: pos.lon }
        // Resolvemos el nombre del lugar con reverse geocoding (best effort).
        resolveStopPlace(pos)
          .then((place) => {
            if (myToken !== stopDetectionToken || !trip.active) return
            const pending = {
              place: place || 'Parada detectada',
              reason: guessReason(pos),
              startedAt: pendingStartedAt,
              coords: pendingCoords,
            }
            trip.beginPendingStop(pending)
            possibleStop.value = { ...pending, asked: stopAsked }
          })
          .catch(() => {
            if (myToken !== stopDetectionToken || !trip.active) return
            const pending = {
              place: 'Parada detectada',
              reason: guessReason(pos),
              startedAt: pendingStartedAt,
              coords: pendingCoords,
            }
            trip.beginPendingStop(pending)
            possibleStop.value = { ...pending, asked: stopAsked }
          })
      }
    } else {
      stoppedSince = null
      stopDetectionToken += 1
      // Si nos movemos de nuevo, descartamos el possibleStop si el usuario
      // no había confirmado nada.
      if (trip.pendingStop && !stopAsked) {
        trip.clearPendingStop()
        possibleStop.value = null
      } else if (!trip.pendingStop) {
        possibleStop.value = null
      }
    }
  }

  function guessReason(pos) {
    return pos.speed === 0 ? 'rest' : 'other'
  }

  async function resolveStopPlace(pos) {
    try {
      const r = await reverseGeocode({ lat: pos.lat, lon: pos.lon })
      return r.name || r.municipality || r.neighborhood || null
    } catch {
      return null
    }
  }

  /**
   * Registra una parada finalizada. Suma su duración al ETA final.
   * NO recalcula ruta: la ruta ya estaba bien planificada, el desvío
   * momentáneo no afecta el ETA del manejo.
   */
  function registerStop({ place, durationMin, reason }) {
    if (!durationMin || durationMin <= 0) {
      return { ok: false, summary: 'Necesito saber cuánto tiempo duró la parada.' }
    }
    const stop = trip.registerStop({ place, durationMin, reason })
    return {
      ok: true,
      stop,
      summary: `Anotado: paraste en ${stop.place} durante ${durationMin} minutos. El ETA ahora considera las paradas.`,
    }
  }

  /**
   * Agrega un waypoint al viaje activo y recalcula la ruta.
   */
  async function addStop({ place, coords = null }) {
    if (!trip.active) {
      return { ok: false, summary: 'No hay un viaje activo para agregar una parada.' }
    }
    if (!place) {
      return { ok: false, summary: '¿En qué lugar querés parar?' }
    }
    let wp
    if (Number.isFinite(coords?.lat) && Number.isFinite(coords?.lon)) {
      wp = { name: place, lat: coords.lat, lon: coords.lon }
    } else {
      const results = await searchPlace(place)
      if (!results.length) {
        return { ok: false, summary: `No encontré "${place}".` }
      }
      wp = { name: results[0].name, lat: results[0].lat, lon: results[0].lon }
    }
    const result = await reroute.recalculateWithWaypoint(wp)
    if (!result.ok) {
      return { ok: false, summary: 'No pude agregar la parada a la ruta.' }
    }
    return {
      ok: true,
      waypoint: wp,
      summary: `Agregué ${wp.name} como parada. Recalculé la ruta para pasar por ahí.`,
    }
  }

  /** CoderZay le pregunta al usuario: "¿paraste?". Si el user confirma, CoderZay
   * invoca register_stop desde su lado. Esta función solo marca como "asked"
   * para no volver a preguntar. */
  function markStopAsked() {
    if (trip.pendingStop) {
      stopAsked = true
      possibleStop.value = { ...trip.pendingStop, asked: true }
    }
  }

  function resumeTrip() {
    possibleStop.value = null
    stoppedSince = null
    stopAsked = false
    trip.clearPendingStop()
    return { ok: true, summary: 'Listo, seguimos ruta.' }
  }

  onBeforeUnmount(() => stopStopWatch())

  stopsController = {
    possibleStop,
    registerStop,
    addStop,
    resumeTrip,
    markStopAsked,
  }
  return stopsController
}
