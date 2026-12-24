import { Capacitor, registerPlugin } from '@capacitor/core'

const TTS_PLUGIN = 'TTS'
const TTSPlugin = registerPlugin(TTS_PLUGIN)

/**
 * Servicio que envuelve el plugin nativo iOS de TTS (AVSpeechSynthesizer)
 * con un fallback a Web Speech API para entornos donde el plugin no está
 * disponible (navegador, simulador, web build).
 *
 * Se usa para notificaciones proactivas (gasolineras, alertas) que tienen
 * que sonar sin que el usuario haya hecho un gesto de "Hablar".
 *
 * Expone callbacks onSpeakingStart / onSpeakingEnd para que el resto de la
 * app (ej. el mic de Gemini Live) pueda mutearse mientras CoderZay habla
 * y evitar el clásico VAD espurio que ejecuta tools por "transcripciones"
 * de la voz sintética.
 */
export class TTSService {
  constructor({
    plugin = TTSPlugin,
    isNativePlatform = () => Capacitor.isNativePlatform(),
    isPluginAvailable = () => Capacitor.isPluginAvailable(TTS_PLUGIN),
    webFallback = createWebSpeechFallback(),
  } = {}) {
    this.plugin = plugin
    this.isNativePlatform = isNativePlatform
    this.isPluginAvailable = isPluginAvailable
    this.webFallback = webFallback
    this.onSpeakingStart = null
    this.onSpeakingEnd = null
    this._pollTimer = null
  }

  isSupported() {
    return this.isNativePlatform()
      ? this.isPluginAvailable()
      : Boolean(this.webFallback?.isSupported())
  }

  /**
   * Reproduce un texto como voz. En iOS nativo usa AVSpeechSynthesizer
   * (voz del sistema, español por default). En web/SDK usa SpeechSynthesis.
   *
   * Si ya hay algo sonando, lo interrumpe (la notificación más reciente gana).
   */
  async speak(text, { rate = null, pitch = null, voice = null } = {}) {
    if (!text || !String(text).trim()) return { success: false, code: 'tts_empty_text' }
    if (!this.isSupported()) return { success: false, code: 'tts_unavailable' }
    // Avisar que empezamos a hablar ANTES de mandar el audio, para que el
    // mic del Gemini Live se mutee lo antes posible.
    this._fireStart()
    if (this.isNativePlatform() && this.isPluginAvailable()) {
      try {
        const result = await this.plugin.speak({ text, rate, pitch, voice })
        // En el path nativo la promesa se resuelve cuando el engine acepta el
        // texto, no cuando termina de hablar. Polleamos isSpeaking() para
        // detectar el final y disparar onSpeakingEnd.
        this._startNativeWatcher()
        return { success: true, provider: 'native', ...result }
      } catch (err) {
        // Si el plugin falla, caemos al fallback web si está disponible.
        if (this.webFallback?.isSupported()) {
          this.webFallback.speak(text, { rate, pitch, voice })
          this._startWebWatcher()
          return { success: true, provider: 'web-fallback', error: err?.message }
        }
        this._fireEnd()
        return { success: false, code: 'tts_native_failed', error: err?.message }
      }
    }
    if (this.webFallback?.isSupported()) {
      this.webFallback.speak(text, { rate, pitch, voice })
      this._startWebWatcher()
      return { success: true, provider: 'web' }
    }
    this._fireEnd()
    return { success: false, code: 'tts_unavailable' }
  }

  async stop() {
    if (this.isNativePlatform() && this.isPluginAvailable()) {
      try {
        await this.plugin.stop()
      } catch {
        // ignore
      }
    }
    this.webFallback?.stop?.()
    this._stopWatchers()
    this._lastNativeSpeaking = false
    this._fireEnd()
  }

  async isSpeaking() {
    if (this.isNativePlatform() && this.isPluginAvailable()) {
      try {
        const result = await this.plugin.isSpeaking()
        return Boolean(result?.speaking)
      } catch {
        return false
      }
    }
    return Boolean(this.webFallback?.isSpeaking?.())
  }

  /**
   * Versión sincrónica para chequeos rápidos en hot paths (ej. el loop de
   * chunks de audio de Gemini Live). En el path nativo cacheamos el
   * último valor conocido actualizado por el watcher; en web es trivial
   * porque speechSynthesis.speaking es sync.
   */
  isSpeakingSync() {
    if (this.isNativePlatform() && this.isPluginAvailable()) {
      return this._lastNativeSpeaking === true
    }
    return Boolean(this.webFallback?.isSpeaking?.())
  }

  _fireStart() {
    if (typeof this.onSpeakingStart === 'function') {
      try { this.onSpeakingStart() } catch { /* ignore */ }
    }
  }

  _fireEnd() {
    if (typeof this.onSpeakingEnd === 'function') {
      try { this.onSpeakingEnd() } catch { /* ignore */ }
    }
  }

  // El plugin nativo de iOS no emite un evento de "terminé de hablar",
  // así que polleamos isSpeaking() cada 250ms hasta que devuelva false.
  // Mientras tanto, vamos cacheando el último valor en _lastNativeSpeaking
  // para que isSpeakingSync() pueda responder sin pegarle al plugin.
  _startNativeWatcher() {
    this._stopWatchers()
    let lastSpeaking = true
    this._pollTimer = setInterval(async () => {
      let speaking = false
      try {
        speaking = await this.isSpeaking()
      } catch {
        speaking = false
      }
      this._lastNativeSpeaking = speaking
      if (lastSpeaking && !speaking) {
        this._stopWatchers()
        this._fireEnd()
      }
      lastSpeaking = speaking
    }, 250)
  }

  // En web, la API SpeechSynthesis tiene utterance.onend y onerror que
  // podríamos enganchar directamente, pero por simplicidad y para mantener
  // una sola implementación (mismo timer que la ruta nativa), polleamos.
  _startWebWatcher() {
    this._stopWatchers()
    let lastSpeaking = true
    this._pollTimer = setInterval(() => {
      const speaking = Boolean(this.webFallback?.isSpeaking?.())
      if (lastSpeaking && !speaking) {
        this._stopWatchers()
        this._fireEnd()
      }
      lastSpeaking = speaking
    }, 250)
  }

  _stopWatchers() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer)
      this._pollTimer = null
    }
  }
}

function createWebSpeechFallback() {
  if (typeof window === 'undefined') return null
  const synth = window.speechSynthesis
  if (!synth) return null
  return {
    isSupported: () => typeof window.SpeechSynthesisUtterance === 'function',
    speak: (text, { rate, pitch, voice } = {}) => {
      try {
        synth.cancel()
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.lang = 'es-ES'
        if (typeof rate === 'number') utterance.rate = rate
        if (typeof pitch === 'number') utterance.pitch = pitch
        if (voice) utterance.voice = voice
        synth.speak(utterance)
      } catch {
        // ignore
      }
    },
    stop: () => {
      try {
        synth.cancel()
      } catch {
        // ignore
      }
    },
    isSpeaking: () => synth.speaking,
  }
}

export const ttsService = new TTSService()
