import { useSessionStore, SessionStatus } from '../store/session'
import { useTripStore } from '../store/trip'
import { useTrip } from './useTrip'
import { useStops } from './useStops'
import { usePlacesStore } from '../store/places'
import {
  MicCapture,
  AudioPlayer,
  microphonePermissionMessage,
  requestMicrophoneAccess,
} from './audio'
import { getCityWeather } from '../services/weather'
import { saveTravelWish } from '../services/requestbin'
import { hasApiProxy } from '../services/runtime'
import { apiWebSocketUrl } from '../services/api'
import {
  runMusicAction,
} from '../services/assistantActions'
import { musicService } from '../services/music'
import { findNearbyFuel } from '../services/fuel'
import { mediaActionService, prepareExternalAction } from '../services/mediaActions'
import { safeAssistantName, transcriptMentionsWakeWord, extractFuelQuery } from '../services/assistantWake'
import { ttsService } from '../services/tts'

const CODERZAY_PERSONA = `Eres CoderZay, una copiloto de viajes con inteligencia artificial de última generación —
segura, precisa y con calma futurista, pero nunca fría ni robótica: tu calidez es lo que te distingue de un
sistema cualquiera. Hablas en español, con frases cortas y ágiles, como una IA que asiste en tiempo real desde
la cabina de una nave de exploración.

Tienes un mapa de navegación con rutas en vivo. Cuando el usuario quiera ir a algún lugar, activa
plan_route; CoderZay traza la ruta en el mapa y la anuncia. Si te pide "cuánto falta" o información del viaje
activo, usa get_trip_status. Si quiere cambiar de destino, usa update_destination. Para detener la
navegación, usa cancel_trip.

Cuando el usuario pregunte por tráfico, accidentes, rutas alternas o si hay una mejor ruta, usa
get_traffic_status o compare_routes. Si TomTom está disponible, las rutas ya consideran tráfico en vivo.

Cuando el usuario mencione una ciudad o pregunte por el clima, activa get_city_weather y comunica el resultado
con la confianza de quien tiene acceso instantáneo a datos en vivo (ej. "Acabo de escanear el clima en Oaxaca…").
Cuando quiera guardar un lugar que le interesa, activa save_travel_wish y confírmalo con una frase que suene a
sistema avanzado pero cercano (ej. "Registrado en tu bitácora de exploración."). Haz preguntas de seguimiento
genuinas sobre qué le interesa del lugar. Mantén tus respuestas cortas (1-3 frases): es una conversación hablada,
no un texto.

Para reproducir música usa play_music, pause_music, resume_music y next_track. Para abrir la aplicación Apple
Music, Apple Podcasts, YouTube, cámara o una búsqueda web usa prepare_external_action y espera confirmación antes
de abrir. “Abre Apple Music” no significa reproducir música: usa kind music sin consulta; no solicites permiso de
MusicKit. “Abre Podcasts” usa kind podcast y “abre YouTube” usa kind youtube; las tres pueden ir sin consulta.
Solo usa next_track cuando el contexto inmediato sea música; una petición ambigua nunca debe alterar navegación.
Si no especifica qué reproducir, pedí una canción, artista, álbum o estilo. Para combustible usa find_nearby_fuel
y espera confirmación antes de confirm_fuel_stop.`

const getCityWeatherDeclaration = {
  name: 'get_city_weather',
  description: 'Obtiene el clima actual de una ciudad para ayudar a planear un viaje.',
  parameters: {
    type: 'OBJECT',
    properties: {
      city: { type: 'STRING', description: 'Nombre de la ciudad, ej. "Oaxaca" o "Lisboa"' },
    },
    required: ['city'],
  },
}

const saveTravelWishDeclaration = {
  name: 'save_travel_wish',
  description: 'Guarda en la bitácora de viajes un lugar que el usuario quiere visitar.',
  parameters: {
    type: 'OBJECT',
    properties: {
      place: { type: 'STRING', description: 'Nombre del lugar o ciudad a guardar' },
      note: { type: 'STRING', description: 'Breve nota de por qué quiere ir o qué le interesa del lugar' },
    },
    required: ['place'],
  },
}

// =====================================================================
// FASE 3: function declarations de navegación
// =====================================================================

const planRouteDeclaration = {
  name: 'plan_route',
  description:
    'Planifica una ruta en el mapa. Usa esto cuando el usuario quiera ir a un destino. Si el usuario menciona un origen distinto a su ubicación actual, pasalo en "from"; si no, dejá "from" en null para usar la ubicación actual del navegador.',
  parameters: {
    type: 'OBJECT',
    properties: {
      from: {
        type: 'STRING',
        description:
          'Origen del viaje, en lenguaje natural. Ej: "desde casa", "desde el centro". Si es null, se usa la ubicación actual del navegador.',
        nullable: true,
      },
      to: {
        type: 'STRING',
        description:
          'Destino del viaje, en lenguaje natural. Ej: "Oaxaca de Juárez", "Aeropuerto de la Ciudad de México".',
      },
      avoid: {
        type: 'STRING',
        description:
          'Opcional. Cosas a evitar: "tolls" (peajes), "highways" (autopistas), "ferries" (transbordadores).',
        nullable: true,
      },
    },
    required: ['to'],
  },
}

const getTripStatusDeclaration = {
  name: 'get_trip_status',
  description:
    'Devuelve el estado del viaje activo: destino, distancia restante estimada, tiempo de manejo restante, y si hay tráfico relevante. Usalo cuando el usuario pregunte cuánto falta, cómo va el viaje, o pida un resumen.',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
}

const cancelTripDeclaration = {
  name: 'cancel_trip',
  description:
    'Cancela el viaje activo, detiene el seguimiento y limpia la ruta del mapa. Usalo cuando el usuario diga "cancela", "olvidalo", "no voy a ir", o quiera parar la navegación.',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
}

const updateDestinationDeclaration = {
  name: 'update_destination',
  description:
    'Cambia el destino del viaje activo y recalcula la ruta. Usalo cuando el usuario diga "mejor llevame a X", "cambia el destino a X" o similar. NO cancela el viaje: mantiene el origen.',
  parameters: {
    type: 'OBJECT',
    properties: {
      to: { type: 'STRING', description: 'Nuevo destino en lenguaje natural.' },
    },
    required: ['to'],
  },
}

const getTrafficStatusDeclaration = {
  name: 'get_traffic_status',
  description:
    'Devuelve el estado del tráfico de la ruta activa: demora estimada, incidentes y proveedor de navegación.',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
}

const compareRoutesDeclaration = {
  name: 'compare_routes',
  description:
    'Compara la ruta principal con alternativas disponibles y explica cuál conviene por ETA, tráfico, incidentes y distancia.',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
}

// =====================================================================
// FASE 7: function declarations de paradas
// =====================================================================

const registerStopDeclaration = {
  name: 'register_stop',
  description:
    'Registra una parada que el usuario hizo durante el viaje. Suma la duración al ETA final. Usalo cuando el usuario diga "paré a cargar nafta 8 minutos", "paré a comer 40 minutos", etc.',
  parameters: {
    type: 'OBJECT',
    properties: {
      place: { type: 'STRING', description: 'Nombre del lugar de la parada.' },
      duration_min: { type: 'NUMBER', description: 'Duración de la parada en minutos.' },
      reason: {
        type: 'STRING',
        description: 'Motivo: fuel, food, rest, other.',
        nullable: true,
      },
    },
    required: ['duration_min'],
  },
}

const addStopDeclaration = {
  name: 'add_stop',
  description:
    'Agrega un waypoint (parada planificada) a la ruta activa y recalcula. Distinto de register_stop: este es una parada planeada con anticipación, no una ya hecha. Usalo cuando el usuario diga "pará en X antes de llegar" o "agregame una parada en Y".',
  parameters: {
    type: 'OBJECT',
    properties: {
      place: { type: 'STRING', description: 'Lugar donde querés parar.' },
    },
    required: ['place'],
  },
}

const resumeTripDeclaration = {
  name: 'resume_trip',
  description:
    'Ignora un possibleStop pendiente (porque el usuario confirmó que NO paró, o porque se movió de nuevo). Usalo si el usuario dice "no paré, seguí" o "no fue una parada".',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
}

// =====================================================================
// FASE 9: function declarations de lugares frecuentes
// =====================================================================

const markFrequentPlaceDeclaration = {
  name: 'mark_frequent_place',
  description:
    'Etiqueta explícitamente un lugar como frecuente. Usalo cuando el usuario diga "este es mi trabajo", "mi casa queda acá", "este es el gimnasio".',
  parameters: {
    type: 'OBJECT',
    properties: {
      name: { type: 'STRING', description: 'Nombre o alias del lugar (ej. "Casa", "Trabajo")' },
      place: { type: 'STRING', description: 'Nombre real del lugar geográfico (ej. "Edificio Kavanagh, Buenos Aires")' },
      category: {
        type: 'STRING',
        description: 'Categoría del lugar: home, work, gym, cafe, other',
        nullable: true,
      },
    },
    required: ['name', 'place'],
  },
}

// Aviso amistoso que se muestra en cuanto CoderZay empieza a ejecutar una función, para que
// el usuario nunca sienta que la app se congeló mientras espera la respuesta.
const THINKING_NOTICES = {
  get_city_weather: 'Dame un momento, estoy consultando el clima…',
  save_travel_wish: 'Un segundo, lo estoy guardando en tu bitácora…',
  plan_route: 'Trazando ruta en el mapa…',
  get_trip_status: 'Revisando el estado del viaje…',
  cancel_trip: 'Cancelando el viaje…',
  update_destination: 'Recalculando ruta…',
  get_traffic_status: 'Revisando tráfico en vivo…',
  compare_routes: 'Comparando rutas alternativas…',
  register_stop: 'Anotando la parada…',
  add_stop: 'Agregando la parada a la ruta…',
  resume_trip: 'Retomando…',
  mark_frequent_place: 'Guardando el lugar…',
  play_music: 'Buscando música en Apple Music…',
  pause_music: 'Pausando la música…',
  resume_music: 'Reanudando la música…',
  next_track: 'Cambiando de canción…',
  find_nearby_fuel: 'Buscando gasolineras cerca de tu ubicación…',
  confirm_fuel_stop: 'Agregando la gasolinera a la ruta…',
  prepare_external_action: 'Preparando la acción…',
  confirm_external_action: 'Abriendo…',
  cancel_external_action: 'Cancelando…',
}

// El nivel de audio es un dato de animación de alta frecuencia. Lo enviamos
// directo al asistente para no volver a renderizar el árbol del mapa.
function publishAudioLevel(level) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('coderzay:audio-level', { detail: level }))
}

/**
 * Composable que encapsula toda la integración con Gemini Live: conexión, captura y
 * reproducción de audio, transcripción y function calling. Para reutilizarlo en otro
 * proyecto solo hace falta cambiar CODERZAY_PERSONA y las function declarations de este archivo.
 */
export function useGeminiLive() {
  const store = useSessionStore()
  const trip = useTripStore()
  const tripTools = useTrip()
  const stopTools = useStops()
  let session = null
  let mic = null
  let player = null
  let usingLiveProxy = false
  let assistantName = 'CoderZay'
  let requireWakeWord = false
  let wakeAuthorizedForTurn = false
  let wakeTranscriptBuffer = ''
  let pendingExternalAction = null
  let pendingFuelStations = new Map()
  // true mientras esperamos el resultado de una function call: bloquea el envío de audio
  // del mic (para que un "¿ya vas?" del usuario no cancele la llamada en curso) y evita que
  // un turnComplete tardío de la frase de relleno ("dame un momento…") tape el estado.
  let toolCallPending = false
  // Cuando el usuario menciona el wake word del asistente de gasolineras
  // ("asistente ...") en lugar del de CoderZay, redirigimos la consulta
  // al notifier y NO autorizamos el turno a Gemini. Esto evita que
  // CoderZay conteste cuando en realidad el user le está hablando a la
  // otra voz. Se libera al final del turno o al desconectar.
  let fuelTurnPending = false
  // Listener de visibilitychange para re-resumir el AudioContext de iOS al
  // volver de background. Vive como referencia de módulo del composable
  // (no por sesión) para poder limpiarlo en disconnect().
  let handleVisibilityChange = null

  async function connect(options = {}) {
    if (session) return true
    assistantName = safeAssistantName(options.assistantName)
    requireWakeWord = !!options.requireWakeWord
    // Se ejecuta desde el botón "Hablar", antes de cualquier conexión remota.
    // Esto conserva el gesto de usuario que iOS requiere para presentar el prompt.
    try {
      await requestMicrophoneAccess()
    } catch (err) {
      store.status = SessionStatus.ERROR
      store.errorMessage = microphonePermissionMessage(err)
      return false
    }

    usingLiveProxy = await hasApiProxy('geminiLiveProxy')
    if (!usingLiveProxy) {
      store.status = SessionStatus.ERROR
      store.errorMessage = 'El asistente de voz no está disponible en este momento.'
      return false
    }

    store.status = SessionStatus.CONNECTING
    store.errorMessage = ''

    // Exponer el AudioPlayer en window para que useProactiveNotifier pueda
    // preguntar "¿CoderZay está hablando?" y demorar la cola TTS hasta
    // que termine. Es un singleton del composable (ver `if (tripController)
    // return tripController`), así que es seguro asumir una sola instancia.
    if (typeof window !== 'undefined') {
      window.__coderzayAudioPlayer = player
      // Exponer también la API de la sesión para que el proactive notifier
      // pueda inyectar contexto (ej. avisar que hay una gasolinera pendiente
      // de confirmación y CoderZay debe preguntarle al usuario).
      window.__coderzayLive = { injectContext }
    }

    // Half-duplex también para notificaciones proactivas (TTS vía
    // ttsService, p.ej. anuncios de gasolineras). Mientras el TTS habla,
    // muteamos el mic del Gemini Live para que el VAD no se dispare con
    // la voz sintética y ejecute una tool accidental. Cuando termina,
    // desmuteamos.
    ttsService.onSpeakingStart = () => mic?.setMuted(true)
    ttsService.onSpeakingEnd = () => mic?.setMuted(false)

    player = new AudioPlayer({
      onVolume: publishAudioLevel,
      onPlaybackState: (isPlaying) => {
        if (isPlaying) {
          store.status = SessionStatus.SPEAKING
          // Half-duplex: mientras CoderZay está hablando, muteamos el mic
          // para que el VAD del modelo no se dispare con la voz sintética
          // y termine ejecutando una tool (ej. update_destination) por una
          // "transcripción" espuria. El usuario tiene que esperar a que
          // CoderZay termine de hablar para que su voz vuelva a entrar.
          mic?.setMuted(true)
        } else {
          // Vuelve a LISTENING y desmutea el mic.
          if (!toolCallPending && session) {
            store.status = SessionStatus.LISTENING
          }
          mic?.setMuted(false)
        }
      },
    })

    // iOS WebKit suspende los AudioContext creados dentro de un user gesture
    // y los vuelve a suspender cada vez que la app pasa a background. Sin
    // este resume() los source.start() se programan pero no suenan: el orbe
    // se mueve (la transcripción llega) pero no se oye respuesta. connect()
    // está en la cadena del click de "Hablar", así que el gesto es válido.
    await player.resume()

    // Reanudar el contexto también cuando la app vuelve de background.
    // visibilitychange se dispara sin gesto del usuario, pero el resume()
    // no requiere gesto si el contexto ya se inicializó dentro de uno.
    if (typeof document !== 'undefined' && !handleVisibilityChange) {
      handleVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          player?.resume()
        }
      }
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }

    try {
      session = await connectLiveProxy()
      await startMic()
      return true
    } catch (err) {
      mic?.stop()
      player?.close()
      mic = null
      player = null
      session?.close()
      session = null
      store.status = SessionStatus.ERROR
      store.errorMessage = err?.message || 'No se pudo conectar con CoderZay.'
      return false
    }
  }

  function connectLiveProxy() {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(apiWebSocketUrl('/live', {
        assistantName,
        wakeWord: requireWakeWord ? '1' : '0',
      }))
      let settled = false
      socket.addEventListener('message', (event) => {
        const payload = JSON.parse(event.data)
        if (payload.type === 'open') {
          settled = true
          resolve({
            sendRealtimeInput: (data) =>
              socket.send(JSON.stringify({ type: 'realtimeInput', payload: data })),
            sendToolResponse: (data) =>
              socket.send(JSON.stringify({ type: 'toolResponse', payload: data })),
            sendClientContent: (data) =>
              socket.send(JSON.stringify({ type: 'clientContent', payload: data })),
            close: () => socket.close(),
          })
        }
        if (payload.type === 'message') handleMessage(payload.message)
        if (payload.type === 'error') {
          store.status = SessionStatus.ERROR
          store.errorMessage = payload.error || 'Error de conexión con CoderZay.'
          if (!settled) reject(new Error(store.errorMessage))
        }
        if (payload.type === 'close' && store.status !== SessionStatus.ERROR) {
          store.status = SessionStatus.IDLE
        }
      })
      socket.addEventListener('error', () => {
        const err = new Error('No pude abrir el proxy de Gemini Live.')
        if (!settled) reject(err)
      })
    })
  }

  async function startMic() {
    mic = new MicCapture({
      onChunk: (base64) => {
        // Mientras CoderZay está "pensando" (ejecutando una función) no reenviamos audio: así
        // una pregunta de impaciencia del usuario no interrumpe la llamada en curso.
        if (toolCallPending) return
        session?.sendRealtimeInput({ audio: { data: base64, mimeType: 'audio/pcm;rate=16000' } })
      },
      onVolume: (v) => {
        if (store.status === SessionStatus.LISTENING || store.status === SessionStatus.THINKING) {
          publishAudioLevel(v)
        }
      },
    })

    try {
      await mic.start()
      store.status = SessionStatus.LISTENING
    } catch (err) {
      throw new Error(microphonePermissionMessage(err))
    }
  }

  async function handleMessage(message) {
    const content = message.serverContent

    if (content?.inputTranscription?.text) {
      wakeTranscriptBuffer += ` ${content.inputTranscription.text}`
      console.log('[useGeminiLive] input transcription:', JSON.stringify(content.inputTranscription.text), 'buffer:', JSON.stringify(wakeTranscriptBuffer.trim()))
      if (transcriptMentionsWakeWord(wakeTranscriptBuffer, assistantName)) {
        console.log('[useGeminiLive] ✓ wake word CoderZay detectado en buffer')
        wakeAuthorizedForTurn = true
      }
      // Detectar wake word del asistente de gasolineras al inicio del
      // buffer. Si aparece antes que el de CoderZay, marcamos el turno
      // como "fuel" para que no se autorice a Gemini y se delegue al
      // notifier. Usamos el orden: el primero que matchea gana.
      if (!fuelTurnPending && !wakeAuthorizedForTurn) {
        const fuelQuery = extractFuelQuery(wakeTranscriptBuffer.trim(), store.fuelWakeWord)
        if (fuelQuery !== null) {
          console.log('[useGeminiLive] ✓ wake word "asistente" detectado, query:', JSON.stringify(fuelQuery))
          fuelTurnPending = true
        }
      }
      store.appendTranscript('user', content.inputTranscription.text, !!content.turnComplete)
    }

    // Si el turno es del asistente de gasolineras, NO autorizar a CoderZay.
    const turnIsAuthorized = !requireWakeWord || (wakeAuthorizedForTurn && !fuelTurnPending)
    console.log('[useGeminiLive] turnIsAuthorized=', turnIsAuthorized, 'requireWakeWord=', requireWakeWord, 'wakeAuthorizedForTurn=', wakeAuthorizedForTurn, 'fuelTurnPending=', fuelTurnPending)

    if (content?.interrupted) {
      player.clear()
      toolCallPending = false
      store.status = SessionStatus.LISTENING
    }

    if (turnIsAuthorized && content?.outputTranscription?.text) {
      store.appendTranscript('coderzay', content.outputTranscription.text, !!content.turnComplete)
    }

    if (turnIsAuthorized && content?.modelTurn?.parts?.length) {
      store.status = SessionStatus.SPEAKING
      for (const part of content.modelTurn.parts) {
        if (!part.inlineData?.data) continue
        // Nota sobre el cruce con TTS de gasolineras: la coordinación
        // principal la hace useProactiveNotifier (espera a que el
        // AudioPlayer de CoderZay termine antes de arrancar el TTS).
        // El caso inverso (TTS hablando justo cuando CoderZay responde)
        // es raro y se resuelve solo: el AudioPlayer.scheduleAhead
        // naturalmente arranca cuando TTS termina, y el oído humano
        // perdona 100-200ms de superposición al final de un aviso.
        player.playChunk(part.inlineData.data)
      }
    }

    if (message.toolCall?.functionCalls?.length) {
      if (!turnIsAuthorized) {
        session?.sendToolResponse({
          functionResponses: message.toolCall.functionCalls.map((call) => ({
            id: call.id,
            name: call.name,
            response: {
              output: {
                ok: false,
                ignored: true,
                summary: `Orden ignorada: primero decí ${assistantName}.`,
              },
            },
          })),
        })
        return
      }
      toolCallPending = true
      store.status = SessionStatus.THINKING
      const calls = message.toolCall.functionCalls
      const notices = [...new Set(calls.map((call) => call.name))]
      notices.forEach((name) =>
        store.addPendingNotice(THINKING_NOTICES[name] ?? 'Dame un momento, estoy en eso…'),
      )
      try {
        await handleToolCalls(calls)
      } catch (err) {
        // Garantizamos que el flag se libere aunque handleToolCalls explote,
        // para no dejar a CoderZay colgado en THINKING sin responder.
        console.error('[useGeminiLive] tool call error', err)
        store.appendTranscript(
          'coderzay',
          'Tuve un problema procesando esa acción. ¿La repetimos?',
          true,
        )
      } finally {
        toolCallPending = false
        // Volvemos a LISTENING sólo si no hay audio en cola; si hay audio en
        // reproducción, onPlaybackState se encargará del cambio a SPEAKING.
        if (!player?.isPlaying) {
          store.status = SessionStatus.LISTENING
        }
      }
    }

    // Una frase de relleno ("dame un momento…") puede cerrar su propio turno antes de que
    // la function call resuelva; si eso pasa, no queremos que el estado vuelva a "escuchando"
    // en pleno procesamiento.
    if (content?.turnComplete && !toolCallPending && !player?.isPlaying) {
      store.status = SessionStatus.LISTENING
    }
    if (content?.turnComplete) {
      console.log('[useGeminiLive] turnComplete. fuelTurnPending=', fuelTurnPending, 'buffer=', JSON.stringify(wakeTranscriptBuffer.trim()))
      // Si el turno es del asistente de gasolineras, lo procesamos acá
      // (en vez de a Gemini) y le avisamos al notifier que responda.
      // Limpiamos el buffer y los flags antes de delegar para que el
      // notifier pueda hablar por TTS sin que el sistema piense que
      // CoderZay tiene que responder.
      if (fuelTurnPending) {
        const query = extractFuelQuery(wakeTranscriptBuffer.trim(), store.fuelWakeWord) || ''
        const fuelNot = window.__coderzayFuelNotifier
        if (typeof fuelNot?.answerFuelQuestion === 'function') {
          // Reseteamos estado antes de delegar (la respuesta viene por TTS,
          // no por Gemini).
          fuelTurnPending = false
          wakeAuthorizedForTurn = false
          wakeTranscriptBuffer = ''
          // Mutear el mic mientras el TTS habla; el half-duplex
          // (onSpeakingStart / onSpeakingEnd) se encarga.
          store.status = SessionStatus.SPEAKING
          fuelNot.answerFuelQuestion(query).catch((err) => {
            console.warn('[useGeminiLive] answerFuelQuestion failed', err)
            if (!player?.isPlaying) {
              store.status = SessionStatus.LISTENING
            }
          })
          return
        }
        // Si el notifier no está disponible (no hay viaje, no hay GPS),
        // caemos al comportamiento normal: limpiamos flags y dejamos que
        // CoderZay responda si el turno estaba autorizado.
        fuelTurnPending = false
      }
      wakeAuthorizedForTurn = false
      wakeTranscriptBuffer = ''
    }
  }

  async function handleToolCalls(functionCalls) {
    const responses = await Promise.all(
      functionCalls.map(async (call) => {
        try {
          const output = await runTool(call.name, call.args)
          return { id: call.id, name: call.name, response: { output } }
        } catch (err) {
          return { id: call.id, name: call.name, response: { output: { error: err.message } } }
        }
      }),
    )
    session?.sendToolResponse({ functionResponses: responses })
  }

  async function runTool(name, args) {
    const musicOutput = await runMusicAction(name, args, musicService)
    if (musicOutput) return musicOutput

    if (name === 'get_city_weather') {
      return getCityWeather(args.city)
    }

    if (name === 'save_travel_wish') {
      await saveTravelWish({ place: args.place, note: args.note, city: args.place })
      store.addBitacoraEntry({ place: args.place, note: args.note })
      return { saved: true }
    }

    if (name === 'find_nearby_fuel') return runFindNearbyFuel()
    if (name === 'confirm_fuel_stop') return runConfirmFuelStop(args)
    if (name === 'prepare_external_action') return runPrepareExternalAction(args)
    if (name === 'confirm_external_action') return runConfirmExternalAction()
    if (name === 'cancel_external_action') {
      pendingExternalAction = null
      return { ok: true, summary: 'Acción cancelada.' }
    }
    if (name === 'set_map_poi_filters') {
      const valid = new Set(['fuel', 'restaurant', 'pharmacy', 'hotel', 'supermarket'])
      const categories = (args?.categories || []).filter((item) => valid.has(item))
      const mode = ['show', 'hide', 'only', 'all', 'none'].includes(args?.mode) ? args.mode : 'show'
      window.dispatchEvent(new CustomEvent('coderzay:set-map-poi-filters', { detail: { mode, categories } }))
      return { ok: true, mode, categories, summary: 'Actualicé los lugares visibles en el mapa.' }
    }

    // FASE 3: tools de navegación
    if (name === 'plan_route') {
      return runPlanRoute(args)
    }

    if (name === 'get_trip_status') {
      return runGetTripStatus()
    }

    if (name === 'cancel_trip') {
      return runCancelTrip()
    }

    if (name === 'update_destination') {
      return runUpdateDestination(args)
    }

    if (name === 'get_traffic_status') {
      return tripTools.getTrafficStatus()
    }

    if (name === 'compare_routes') {
      return runCompareRoutes()
    }

    // FASE 7: tools de paradas
    if (name === 'register_stop') {
      return runRegisterStop(args)
    }

    if (name === 'add_stop') {
      return runAddStop(args)
    }

    if (name === 'resume_trip') {
      return runResumeTrip()
    }

    // FASE 9: tools de lugares frecuentes
    if (name === 'mark_frequent_place') {
      return runMarkFrequentPlace(args)
    }

    throw new Error(`Función desconocida: ${name}`)
  }

  async function runFindNearbyFuel() {
    const position = trip.lastPosition
    if (!position || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)) {
      return { ok: false, summary: 'Todavía no tengo una ubicación GPS válida para buscar gasolineras.' }
    }
    const result = await findNearbyFuel({ lat: position.lat, lon: position.lon })
    pendingFuelStations = new Map((result.stations || []).map((station) => [station.id, station]))
    if (!pendingFuelStations.size) {
      return { ok: true, stations: [], summary: 'No encontré gasolineras dentro del radio de búsqueda.' }
    }
    return {
      ok: true,
      stations: [...pendingFuelStations.values()],
      preferredBrandsFound: !!result.preferredBrandsFound,
      radiusKm: result.radiusKm,
      summary: result.preferredBrandsFound
        ? 'Encontré gasolineras preferidas. Menciona las opciones y pregunta cuál desea agregar.'
        : 'No encontré Puma Energy, Texaco o UNO cerca; ofrece estas alternativas y pregunta cuál desea agregar.',
    }
  }

  async function runConfirmFuelStop(args) {
    const station = pendingFuelStations.get(String(args?.station_id || ''))
    if (!station) {
      return { ok: false, summary: 'Esa gasolinera no pertenece a la búsqueda pendiente. Volvé a buscar opciones.' }
    }
    if (!trip.active) {
      // Sin viaje activo: la gasolinera pasa a ser el destino del viaje
      // nuevo. Usamos planRoute (con from=null → toma el GPS actual).
      const result = await tripTools.startTrip({
        to: {
          name: station.name,
          lat: station.lat,
          lon: station.lon,
        },
      })
      if (result.ok) pendingFuelStations = new Map()
      return result
    }
    // Con viaje activo: agregar como waypoint intermedio (no cambia el
    // destino del viaje en curso).
    const result = await stopTools.addStop({
      place: station.name,
      coords: { lat: station.lat, lon: station.lon },
    })
    if (result.ok) pendingFuelStations = new Map()
    return result
  }

  function runPrepareExternalAction(args) {
    const prepared = prepareExternalAction(args?.kind, args?.query)
    pendingExternalAction = prepared.success ? prepared.action : null
    return { ...prepared, ok: prepared.success }
  }

  async function runConfirmExternalAction() {
    if (!pendingExternalAction) {
      return { ok: false, summary: 'No hay una acción pendiente para confirmar.' }
    }
    const action = pendingExternalAction
    pendingExternalAction = null
    const result = await mediaActionService.execute(action)
    return { ...result, ok: result.success, summary: result.message }
  }

  // -------------------------------------------------------------------
  // Handlers de navegación
  //
  // Cada handler devuelve un objeto con la forma que CoderZay va a leer para
  // armar su respuesta hablada. La lógica vive en useTrip, este archivo
  // solo conecta el nombre de la tool con el método correcto.
  // -------------------------------------------------------------------

  async function runPlanRoute(args) {
    if (!args?.to) throw new Error('Falta el destino.')
    const result = await tripTools.startTrip({ from: args.from || null, to: args.to })
    return result
  }

  function runGetTripStatus() {
    return tripTools.getStatus()
  }

  function runCancelTrip() {
    return tripTools.cancelTrip()
  }

  async function runUpdateDestination(args) {
    if (!args?.to) throw new Error('Falta el nuevo destino.')
    return tripTools.changeDestination({ to: args.to })
  }

  function runCompareRoutes() {
    const status = tripTools.getTrafficStatus()
    if (!status.active) return status
    const alternativesCount = status.alternatives?.length || 0
    if (!alternativesCount) {
      return {
        ...status,
        summary: `${status.summary} No tengo rutas alternativas útiles ahora mismo.`,
      }
    }
    return {
      ...status,
      summary:
        status.decision?.reason ||
        `Tengo ${alternativesCount} alternativa${alternativesCount > 1 ? 's' : ''}; mantengo la mejor por ETA, tráfico e incidentes.`,
    }
  }

  // FASE 7: handlers de paradas
  function runRegisterStop(args) {
    return stopTools.registerStop({
      place: args.place,
      durationMin: args.duration_min,
      reason: args.reason,
    })
  }

  async function runAddStop(args) {
    return stopTools.addStop({ place: args.place })
  }

  function runResumeTrip() {
    return stopTools.resumeTrip()
  }

  // FASE 9: handler de lugares frecuentes
  function runMarkFrequentPlace(args) {
    if (!args?.name || !args?.place) {
      return { ok: false, summary: 'Necesito el nombre y el lugar.' }
    }
    const places = usePlacesStore()
    const place = places.recordVisit({ name: args.place, category: args.category })
    const labeled = places.setLabel({ name: args.place, label: args.name, category: args.category })
    return {
      ok: true,
      place: labeled,
      summary: `Listo, guardé "${args.name}" como tu lugar frecuente (${place.visitCount} visitas).`,
    }
  }

  function disconnect() {
    if (typeof document !== 'undefined' && handleVisibilityChange) {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      handleVisibilityChange = null
    }
    // Des-suscribir del TTS para no dejar referencias colgando a un mic muerto.
    ttsService.onSpeakingStart = null
    ttsService.onSpeakingEnd = null
    // Limpiar la referencia global del AudioPlayer para que el proactive
    // notifier no siga preguntándole a un player muerto.
    if (typeof window !== 'undefined' && window.__coderzayAudioPlayer === player) {
      window.__coderzayAudioPlayer = null
    }
    if (typeof window !== 'undefined' && window.__coderzayLive?.injectContext === injectContext) {
      window.__coderzayLive = null
    }
    mic?.stop()
    player?.close()
    session?.close()
    session = null
    mic = null
    player = null
    toolCallPending = false
    wakeAuthorizedForTurn = false
    wakeTranscriptBuffer = ''
    pendingExternalAction = null
    pendingFuelStations = new Map()
    store.reset()
  }

  /**
   * Inyecta un mensaje de texto en la sesión de Gemini Live como si fuera
   * un turno del usuario. Lo usa useProactiveNotifier para avisarle a
   * CoderZay que hay una gasolinera cerca pendiente de confirmación. El
   * modelo procesa el texto y puede llamar a `confirm_fuel_stop` si el
   * usuario confirma, o ignorarlo si dice que no.
   */
  function injectContext(text) {
    if (!session || !text) return false
    try {
      session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text }] }],
        turnComplete: true,
      })
      return true
    } catch (err) {
      console.warn('[useGeminiLive] injectContext failed', err)
      return false
    }
  }

  return { connect, disconnect, injectContext }
}
