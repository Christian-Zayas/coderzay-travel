import { watch } from 'vue'
import { useTripStore } from '../store/trip'
import { useReroute } from './useReroute'
import { ttsService } from '../services/tts'

const TICK_INTERVAL_MS = 90 * 1000 // 90 segundos
const MIN_DISTANCE_METERS = 500 // o cada 500m de movimiento

/**
 * Composable que vigila la ruta activa en background (Waze-like).
 *
 * Comportamiento:
 *   - Cada 90s o cada 500m de movimiento del usuario, llama a
 *     useReroute.checkForBetterRoute() que pide a TomTom una ruta nueva
 *     con tráfico en vivo.
 *   - Si la nueva ruta es >=2 min más rápida, actualiza el mapa y avisa
 *     por TTS: "Mejoré la ruta, te ahorrás 3 minutos por una alternativa
 *     por Av. X".
 *   - Hysteresis: una vez aplicada una mejora, no vuelve a cambiar la
 *     ruta por 5 minutos (asentamos el tráfico antes de re-evaluar).
 *
 * Se arranca apenas hay viaje activo y se detiene cuando el viaje
 * termina o se cancela.
 */
export function useRouteMonitor() {
  const trip = useTripStore()
  const reroute = useReroute()
  let intervalId = null
  let stopWatcher = null
  let lastCheckedPosition = null
  let lastTickAt = 0

  function haversineMeters(a, b) {
    const R = 6371_000
    const toRad = (d) => (d * Math.PI) / 180
    const dLat = toRad(b.lat - a.lat)
    const dLon = toRad(b.lon - a.lon)
    const lat1 = toRad(a.lat)
    const lat2 = toRad(b.lat)
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
    return 2 * R * Math.asin(Math.sqrt(x))
  }

  async function tick() {
    if (!trip.active || !trip.destination) return
    const now = Date.now()
    if (now - lastTickAt < TICK_INTERVAL_MS) return
    const pos = trip.lastPosition
    if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return
    if (lastCheckedPosition) {
      const moved = haversineMeters(lastCheckedPosition, pos)
      if (moved < MIN_DISTANCE_METERS && now - lastTickAt < TICK_INTERVAL_MS) return
    }
    lastTickAt = now
    lastCheckedPosition = { lat: pos.lat, lon: pos.lon }
    const result = await reroute.checkForBetterRoute()
    if (result.changed) {
      const minutes = Math.round(result.improvedSeconds / 60)
      // Aviso por TTS. Si hay sesión Live de CoderZay abierta, el mic
      // está muteado (half-duplex) y se oye bien; si no hay sesión, el
      // TTS suena solo y se mezcla con la música.
      const phrase = minutes >= 1
        ? `Mejoré la ruta. Te ahorrás unos ${minutes} minutos por una alternativa.`
        : 'Mejoré la ruta, es un poco más rápida.'
      await ttsService.speak(phrase)
    }
  }

  function start() {
    if (intervalId) return
    lastTickAt = 0
    lastCheckedPosition = null
    // Primer chequeo a los 30s (no inmediato, le damos tiempo a OSRM a
    // estabilizar el route inicial).
    intervalId = setInterval(tick, 30 * 1000)
    stopWatcher = watch(
      () => trip.active,
      (active) => {
        if (!active) stop()
      },
    )
  }

  function stop() {
    if (intervalId) {
      clearInterval(intervalId)
      intervalId = null
    }
    if (stopWatcher) {
      stopWatcher()
      stopWatcher = null
    }
    lastCheckedPosition = null
    lastTickAt = 0
  }

  return { start, stop, tick }
}
