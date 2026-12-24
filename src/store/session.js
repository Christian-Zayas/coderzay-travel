import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { validAiProvider } from '../config/env'

// Estados posibles de la conversación con CoderZay.
export const SessionStatus = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  LISTENING: 'listening',
  THINKING: 'thinking',
  SPEAKING: 'speaking',
  ERROR: 'error',
}

export const useSessionStore = defineStore('session', () => {
  // El proveedor se elige en el cliente, pero sus credenciales siempre viven en el backend.
  // Por defecto usamos MiniMax: el backend de CoderZay ya está configurado con
  // MINIMAX_API_KEY y responde en ~3s, mientras que Overpass público se cuelga
  // 60+ segundos por request. Si el usuario fuerza overpass en localStorage
  // (o lo elige desde la UI), lo respetamos.
  const DEFAULT_AI_PROVIDER = 'minimax'
  function readProvider() {
    if (typeof localStorage === 'undefined') return DEFAULT_AI_PROVIDER
    const raw = localStorage.getItem('coderzay:ai-provider')
    // Si había un valor legacy (gemini), lo limpiamos silenciosamente.
    if (raw === 'gemini') {
      localStorage.removeItem('coderzay:ai-provider')
      return DEFAULT_AI_PROVIDER
    }
    // Migramos preferencias antiguas de claves. No se leen ni se conservan en Vue.
    ;[
      'coderzay:gemini-api-key',
      'coderzay:openai-api-key',
      'coderzay:minimax-api-key',
      'coderzay:foursquare-api-key',
      'coderzay:requestbin-url',
    ].forEach((key) => localStorage.removeItem(key))
    if (['foursquare', 'openai', 'minimax'].includes(raw)) {
      return raw
    }
    // Migración: si el usuario tenía 'overpass' persistido de antes, lo
    // cambiamos a MiniMax (Overpass público está saturado, ~60s por request).
    // Dejamos la preferencia borrada así la próxima escritura usa el default.
    if (raw === 'overpass') {
      localStorage.removeItem('coderzay:ai-provider')
      return DEFAULT_AI_PROVIDER
    }
    // Si no hay valor guardado O es un valor legacy, usamos el default.
    if (raw) localStorage.removeItem('coderzay:ai-provider')
    return validAiProvider(raw, DEFAULT_AI_PROVIDER)
  }
  const aiProvider = ref(readProvider())
  watch(aiProvider, (v) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem('coderzay:ai-provider', v)
  })

  // Wake word del asistente de gasolineras. Si decís "asistente ..." se
  // enruta la consulta al sistema proactivo de combustible; cualquier
  // otra cosa va a CoderZay. Por default es "asistente" pero el user
  // lo puede cambiar si quiere.
  const FUEL_WAKE_DEFAULT = 'asistente'
  function readFuelWake() {
    if (typeof localStorage === 'undefined') return FUEL_WAKE_DEFAULT
    const raw = localStorage.getItem('coderzay:fuel-wake')
    if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 24)
    return FUEL_WAKE_DEFAULT
  }
  const fuelWakeWord = ref(readFuelWake())
  watch(fuelWakeWord, (v) => {
    if (typeof localStorage !== 'undefined') {
      if (v && v !== FUEL_WAKE_DEFAULT) localStorage.setItem('coderzay:fuel-wake', v)
      else localStorage.removeItem('coderzay:fuel-wake')
    }
  })

  const status = ref(SessionStatus.IDLE)
  const errorMessage = ref('')
  const volume = ref(0) // amplitud de audio 0..1, para animar el orbe

  // Transcripción en vivo: [{ role: 'user' | 'coderzay', text, final, pending }]
  const transcript = ref([])

  // Bitácora de lugares guardados: [{ place, note, city, savedAt }]
  const bitacora = ref([])

  function appendTranscript(role, text, final) {
    const last = transcript.value[transcript.value.length - 1]
    if (last && last.role === role && !last.final) {
      last.text = text
      last.final = final
      last.pending = false
    } else {
      transcript.value.push({ role, text, final, pending: false })
    }
  }

  // Burbuja transitoria tipo "CoderZay está escribiendo…": se reemplaza sola en cuanto
  // llega la respuesta real, porque appendTranscript funde el texto en la misma entrada.
  function addPendingNotice(text) {
    transcript.value.push({ role: 'coderzay', text, final: false, pending: true })
  }

  function addBitacoraEntry(entry) {
    bitacora.value.unshift({ ...entry, savedAt: new Date().toISOString() })
  }

  function reset() {
    status.value = SessionStatus.IDLE
    errorMessage.value = ''
    volume.value = 0
    transcript.value = []
  }

  return {
    aiProvider,
    fuelWakeWord,
    status,
    errorMessage,
    volume,
    transcript,
    bitacora,
    appendTranscript,
    addPendingNotice,
    addBitacoraEntry,
    reset,
  }
})
