import { watch } from 'vue'
import { useTripStore } from '../store/trip'
import { findNearbyFuel } from '../services/fuel'
import { ttsService } from '../services/tts'
import { apiUrl } from '../services/api'
import { haversineMeters } from '../utils/geo'
import { hasApiProxy } from '../services/runtime'

/**
 * Composable de notificaciones proactivas.
 *
 * Detecta gasolineras dentro de un radio configurable de la posición actual
 * durante un viaje activo y las anuncia por voz usando el plugin TTS nativo
 * (AVSpeechSynthesizer en iOS, SpeechSynthesis en web).
 *
 * Reglas:
 *  - Solo dispara durante viaje activo (trip.active === true).
 *  - Refresca la lista de gasolineras cada SEARCH_INTERVAL_MS aunque la
 *    posición cambie constantemente — el endpoint ya devuelve un radio
 *    razonable y la query es barata.
 *  - Una gasolinera se anuncia una sola vez; se vuelve a habilitar después
 *    de que el usuario se aleja más de ANNOUNCE_REPEAT_RADIUS_M.
 *  - Si hay varias gasolineras nuevas simultáneamente, se anuncian en orden
 *    de menor distancia con un pequeño delay entre cada una para que el
 *    usuario no reciba un bloque de audio.
 */
const NOTIFY_RADIUS_METERS = 10_000
const SEARCH_INTERVAL_MS = 30_000
const SEARCH_RADIUS_KM = 15 // generoso: 10 km de notificación + buffer para próxima vez
const ANNOUNCE_REPEAT_RADIUS_M = NOTIFY_RADIUS_METERS
const INTER_ANNOUNCE_DELAY_MS = 1_500
const STATION_COOLDOWN_MS = 5 * 60_000 // 5 minutos: re-anunciar la misma estación si no ha pasado

export function useProactiveNotifier() {
  const trip = useTripStore()
  const announcedStations = new Map() // stationId -> { lastAnnouncedAt, lastLat, lastLon }
  let lastSearchAt = 0
  let lastSearchPosition = null
  let pendingAnnouncements = []
  let announcing = false
  let intervalId = null
  let stopWatcher = null

  /**
   * Decide si una gasolinera debe ser anunciada ahora.
   */
  function shouldAnnounce(station) {
    const previous = announcedStations.get(station.id)
    if (!previous) return true
    const now = Date.now()
    if (now - previous.lastAnnouncedAt < STATION_COOLDOWN_MS) {
      // Anunciada hace poco: ver si el usuario se alejó lo suficiente para
      // que tenga sentido volver a avisar.
      const distance = haversineMeters(previous.lastLat, previous.lastLon, station.lat, station.lon)
      return distance > ANNOUNCE_REPEAT_RADIUS_M
    }
    return true
  }

  function markAnnounced(station) {
    announcedStations.set(station.id, {
      lastAnnouncedAt: Date.now(),
      lastLat: station.lat,
      lastLon: station.lon,
    })
  }

  /**
   * Genera la frase corta de notificación vía el LLM (Gemini vía
   * /api/assistant) y la dice con TTS. Si la generación falla, usa un
   * fallback estático. Después del TTS, inyecta el contexto en la sesión
   * de Gemini Live para que CoderZay sepa que hay una gasolinera pendiente
   * y pueda preguntarle al usuario si quiere parar.
   */
  async function announceStation(station, distanceMeters) {
    const km = (distanceMeters / 1000).toFixed(1)
    const name = station.name || 'una gasolinera'
    const brand = station.brand ? ` (${station.brand})` : ''
    // El cierre de la frase cambia según haya viaje activo: con viaje
    // ofrece agregar la gasolinera como parada intermedia, sin viaje
    // ofrece marcarla como destino nuevo.
    const onTrip = !!trip.active
    const trailingFallback = onTrip
      ? ' ¿La agrego como parada?'
      : ' ¿La marco como ruta?'
    let phrase = `A ${km} kilómetros hay una gasolinera: ${name}${brand}.${trailingFallback}`
    if (await hasApiProxy('geminiLiveProxy')) {
      try {
        const response = await fetch(apiUrl('/api/assistant'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: onTrip
              ? `El usuario está conduciendo con un viaje activo. Acaba de entrar en un radio de 10 km de una gasolinera. Avisale en una sola frase corta (máximo 12 palabras) en español rioplatense y terminá preguntando si la agrega como parada intermedia. Sin rodeos.`
              : `El usuario está conduciendo SIN un viaje activo. Acaba de entrar en un radio de 10 km de una gasolinera. Avisale en una sola frase corta (máximo 12 palabras) en español rioplatense y terminá preguntando si la marcamos como ruta (destino nuevo). Sin rodeos.`,
            context: {
              station: { name, brand: station.brand, distanceKm: Number(km), provider: station.provider },
              onTrip,
            },
          }),
        })
        const payload = await response.json().catch(() => null)
        const generated = typeof payload?.response === 'string' ? payload.response.trim() : ''
        if (generated && generated.length < 200) phrase = generated
      } catch {
        // Fallback: usar la frase genérica.
      }
    }
    await ttsService.speak(phrase)
    markAnnounced(station)
    // Después de avisar, le pasamos la pelota a CoderZay para que
    // pregunte "¿paramos?" y procese la respuesta del usuario. Si no
    // hay sesión de Live activa (caso web sin micrófono), esto es no-op
    // y la gasolinera queda solo como informativa.
    injectFuelContextToCoderZay(station, distanceMeters)
  }

  /**
   * Inyecta en la sesión activa de Gemini Live el contexto de la
   * gasolinera pendiente. Lo hace después del TTS para que el modelo
   * sepa que hay una decisión pendiente del usuario.
   *
   * IMPORTANTE: NO le pedimos a Gemini que genere OTRA pregunta (eso
   * confunde al usuario que ya escuchó el TTS). Solo le decimos que
   * hay una decisión pendiente y los datos concretos para actuar si el
   * usuario confirma.
   *
   * Si la sesión Live NO está abierta, la gasolinera queda como
   * informativa (el usuario la escuchó por TTS pero no la puede
   * confirmar con la voz). Si querés poder confirmarla sin abrir la
   * sesión manualmente, el always-on iOS se va a encargar de abrirla
   * cuando detecte "coderzay" o "asistente".
   */
  function injectFuelContextToCoderZay(station, distanceMeters) {
    if (typeof window === 'undefined') {
      console.log('[proactiveNotifier] injectFuelContext: window undefined')
      return
    }
    const live = window.__coderzayLive
    if (typeof live?.injectContext !== 'function') {
      console.log('[proactiveNotifier] injectFuelContext: Live no disponible, gasolinera queda solo como informativa')
      return
    }
    console.log('[proactiveNotifier] injectFuelContext: inyectando contexto de gasolinera', station.name, 'id=', station.id)
    const km = (distanceMeters / 1000).toFixed(1)
    const brand = station.brand ? ` (${station.brand})` : ''
    const onTrip = !!trip.active
    const action = onTrip
      ? `Si el usuario confirma (dice "sí", "dale", "pará", "ok", "vamos"), ` +
        `llamá directamente a find_nearby_fuel para refrescar y luego ` +
        `confirm_fuel_stop con station_id="${station.id}" para agregarla como ` +
        `parada intermedia del viaje activo. NO cambies el destino del viaje.`
      : `Si el usuario confirma (dice "sí", "dale", "marcá", "vamos"), ` +
        `llamá directamente a find_nearby_fuel para refrescar y luego ` +
        `confirm_fuel_stop con station_id="${station.id}" — eso va a crear ` +
        `un viaje nuevo con esa gasolinera como destino.`
    const text = `[Sistema] El usuario acaba de escuchar el aviso de la gasolinera ` +
      `"${station.name || 'gasolinera'}${brand}" a ${km} km. ` +
      `id=${station.id}, lat=${station.lat}, lon=${station.lon}. ` +
      `Viaje activo: ${onTrip ? 'sí' : 'no'}. ` +
      `NO le preguntes de nuevo (ya escuchó el aviso por TTS). ` +
      `Esperá su respuesta. ${action} ` +
      `Si dice "no", "seguí", "olvidalo" o no responde, ignorala.`
    live.injectContext(text)
  }

  /**
   * Responde una consulta del usuario dirigida al wake word del
   * asistente de gasolineras (ej. "asistente, ¿cuál es la más cercana?").
   * Usa la lista cacheada de gasolineras cercanas; si está vacía o
   * vencida, refresca. La respuesta sale por TTS.
   *
   * Devuelve true si la pregunta fue procesada (independiente de si
   * había gasolineras para reportar); false si no se puede procesar
   * (ej. no hay posición GPS).
   */
  async function answerFuelQuestion(question) {
    const position = trip.lastPosition
    if (!position || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)) {
      await ttsService.speak('No tengo tu ubicación todavía. Esperá un momento.')
      return true
    }
    // Refrescar la lista (puede ser que el cache esté viejo o vacío).
    let result
    try {
      result = await findNearbyFuel({ lat: position.lat, lon: position.lon })
    } catch (err) {
      await ttsService.speak('No pude buscar gasolineras ahora. Probá más tarde.')
      return true
    }
    const stations = (result?.stations || []).filter(
      (s) => Number.isFinite(s.lat) && Number.isFinite(s.lon),
    )
    if (!stations.length) {
      await ttsService.speak('No encontré gasolineras cerca en este momento.')
      return true
    }
    // Ordenar por distancia y formatear las 3 más cercanas.
    const ranked = stations
      .map((s) => ({ ...s, _dist: haversineMeters(position.lat, position.lon, s.lat, s.lon) }))
      .sort((a, b) => a._dist - b._dist)
    const top = ranked[0]
    const km = (top._dist / 1000).toFixed(1)
    const brand = top.brand ? ` ${top.brand}` : ''
    const name = top.name || 'una gasolinera'
    let phrase
    if (ranked.length === 1) {
      phrase = `La más cercana es${brand} ${name}, a ${km} kilómetros.`
    } else {
      const second = ranked[1]
      const km2 = (second._dist / 1000).toFixed(1)
      const brand2 = second.brand ? ` ${second.brand}` : ''
      const name2 = second.name || 'otra'
      phrase = `Las dos más cercanas son${brand} ${name} a ${km} kilómetros, ` +
        `y${brand2} ${name2} a ${km2}.`
    }
    await ttsService.speak(phrase)
    return true
  }

  /**
   * Procesa la cola de anuncios uno a uno, con un pequeño delay entre cada
   * uno para que el usuario no reciba un bloque de audio.
   *
   * Cruce de voces con CoderZay: si el asistente principal (Gemini Live)
   * está reproduciendo audio cuando llega un anuncio de gasolinera, NO
   * arrancamos el TTS — esperamos a que el audio termine. Esto evita el
   * problema clásico de que se oigan dos voces superpuestas y no se
   * entienda ninguna.
   *
   * Mientras la cola TTS está activa, también exponemos
   * ttsService.isSpeaking === true, que useGeminiLive usa para demorar
   * el envío del primer chunk de su respuesta. Resultado: las dos
   * "voces" nunca hablan al mismo tiempo.
   */
  async function waitForGeminiIdle() {
    // useGeminiLive expone AudioPlayer por módulo singleton: si está
    // reproduciendo (isPlaying), esperamos. Si no, salimos inmediato.
    const player = window.__coderzayAudioPlayer
    while (player?.isPlaying) {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  async function flushAnnouncements() {
    if (announcing) return
    announcing = true
    try {
      while (pendingAnnouncements.length) {
        // Si CoderZay está hablando en este momento, esperamos a que
        // termine antes de arrancar el primer TTS. Una vez que arrancó
        // la cola, dejamos que se procese entera aunque CoderZay arranque
        // a hablar de nuevo (cada anuncio es corto y la cola se vacía
        // rápido).
        await waitForGeminiIdle()
        const next = pendingAnnouncements.shift()
        if (!next) break
        await announceStation(next.station, next.distanceMeters)
        if (pendingAnnouncements.length) {
          await new Promise((resolve) => setTimeout(resolve, INTER_ANNOUNCE_DELAY_MS))
        }
      }
    } finally {
      announcing = false
    }
  }

  async function evaluatePosition() {
    // El notifier corre siempre que tengamos GPS, con o sin viaje activo.
    // El contexto (frase + sugerencia a CoderZay) se adapta a si hay ruta
    // o no, así que no hay razón para cortar la búsqueda sin viaje: si
    // el usuario maneja sin destino, también puede querer parar a
    // cargar nafta y que le marquemos la ruta hasta la gasolinera.
    const position = trip.lastPosition
    if (!position || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)) return
    const now = Date.now()

    // Throttle: re-evaluar como máximo una vez por SEARCH_INTERVAL_MS o si
    // el usuario se movió más de 500 m desde la última búsqueda.
    if (lastSearchPosition) {
      const moved = haversineMeters(
        lastSearchPosition.lat,
        lastSearchPosition.lon,
        position.lat,
        position.lon,
      )
      if (now - lastSearchAt < SEARCH_INTERVAL_MS && moved < 500) return
    }
    lastSearchAt = now
    lastSearchPosition = { lat: position.lat, lon: position.lon }

    let result
    try {
      result = await findNearbyFuel({ lat: position.lat, lon: position.lon })
    } catch {
      return
    }
    const stations = result?.stations || []
    if (!stations.length) return

    const newAnnouncements = []
    for (const station of stations) {
      if (!Number.isFinite(station.lat) || !Number.isFinite(station.lon)) continue
      const distance = haversineMeters(position.lat, position.lon, station.lat, station.lon)
      if (distance > NOTIFY_RADIUS_METERS) continue
      if (!shouldAnnounce(station)) continue
      newAnnouncements.push({ station, distanceMeters: distance })
    }
    if (!newAnnouncements.length) return

    // Ordenar por distancia para que el usuario oiga primero la más cercana.
    newAnnouncements.sort((a, b) => a.distanceMeters - b.distanceMeters)
    pendingAnnouncements.push(...newAnnouncements)
    flushAnnouncements()
  }

  function start() {
    if (intervalId) return
    // Disparar una vez al arrancar (por si la app abre ya en viaje) y luego
    // cada SEARCH_INTERVAL_MS.
    evaluatePosition()
    intervalId = setInterval(evaluatePosition, SEARCH_INTERVAL_MS)
    stopWatcher = watch(
      () => [trip.active, trip.lastPosition?.lat, trip.lastPosition?.lon, trip.lastPosition?.timestamp],
      () => evaluatePosition(),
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
    pendingAnnouncements = []
    ttsService.stop()
  }

  return {
    start,
    stop,
    answerFuelQuestion,
    _internal: { evaluatePosition, announcedStations },
  }
}

export const _internal = {
  NOTIFY_RADIUS_METERS,
  SEARCH_INTERVAL_MS,
  STATION_COOLDOWN_MS,
  ANNOUNCE_REPEAT_RADIUS_M,
}
