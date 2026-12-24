import { Capacitor, registerPlugin } from '@capacitor/core'

const ALWAYS_ON_PLUGIN = 'AlwaysOnVoice'
const AlwaysOnVoicePlugin = registerPlugin(ALWAYS_ON_PLUGIN)

/**
 * Wrapper JS del plugin nativo iOS `AlwaysOnVoicePlugin`.
 *
 * El plugin corre SFSpeechRecognizer + AVAudioEngine en background con
 * `requiresOnDeviceRecognition = true` (privacidad: el audio NO sale del
 * teléfono hasta que el user dice un wake word). Cuando detecta "coderzay"
 * o "asistente" al inicio del transcript, emite el evento `wakeDetected`
 * con la query restante.
 *
 * En plataformas no-nativas (web, simulador) el plugin no existe. Acá
 * exponemos un fallback con la misma API que no hace nada: isSupported()
 * devuelve false, start() rechaza silenciosamente, etc. Así el resto de
 * la app puede llamar a start() sin checkear plataforma.
 */
class AlwaysOnVoiceService {
  constructor() {
    this.plugin = AlwaysOnVoicePlugin
    this._isNative = typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform?.()
  }

  isSupported() {
    if (!this._isNative) return false
    // En iOS el plugin existe a partir de iOS 15 (lo definimos así en Package.swift)
    return typeof this.plugin?.start === 'function'
  }

  async requestPermission() {
    if (!this.isSupported()) {
      return { speech: false, microphone: false, authorized: false, supported: false }
    }
    try {
      return await this.plugin.requestPermission()
    } catch (err) {
      return { speech: false, microphone: false, authorized: false, error: err?.message }
    }
  }

  async setWakeWords(words) {
    if (!this.isSupported()) return null
    try {
      return await this.plugin.setWakeWords({ words })
    } catch (err) {
      console.warn('[alwaysOnVoice] setWakeWords failed', err)
      return null
    }
  }

  async start() {
    if (!this.isSupported()) return { running: false, supported: false }
    try {
      return await this.plugin.start()
    } catch (err) {
      console.warn('[alwaysOnVoice] start failed', err)
      return { running: false, error: err?.message }
    }
  }

  async stop() {
    if (!this.isSupported()) return { running: false }
    try {
      return await this.plugin.stop()
    } catch (err) {
      console.warn('[alwaysOnVoice] stop failed', err)
      return { running: false, error: err?.message }
    }
  }

  async isRunning() {
    if (!this.isSupported()) return false
    try {
      const result = await this.plugin.isRunning()
      return Boolean(result?.running)
    } catch {
      return false
    }
  }

  /**
   * Suscribe a eventos. Devuelve una función de cleanup.
   *
   * Eventos:
   *   - 'wakeDetected' → { wake, query, transcript }
   *   - 'stateChange'  → { running }
   *   - 'cyclePause'   → { reason } (Apple mata el reconocimiento cada ~10min)
   *   - 'error'        → { message }
   */
  addListener(eventName, handler) {
    if (!this.isSupported()) return () => {}
    const handle = this.plugin.addListener(eventName, handler)
    return () => handle?.remove?.()
  }
}

export const alwaysOnVoice = new AlwaysOnVoiceService()
