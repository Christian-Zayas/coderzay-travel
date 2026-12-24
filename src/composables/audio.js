// Utilidades de audio para hablar con Gemini Live API sin backend:
// captura de micrófono a PCM16/16kHz y reproducción en streaming de PCM16/24kHz.

const INPUT_SAMPLE_RATE = 16000
const OUTPUT_SAMPLE_RATE = 24000

const MICROPHONE_SETTINGS_MESSAGE =
  'El acceso al micrófono está desactivado. Puedes habilitarlo desde Ajustes > Privacidad y seguridad > Micrófono.'

/**
 * Consulta el estado si el navegador lo expone. Safari/iOS no siempre soporta
 * Permissions API para micrófono, por lo que `unknown` nunca bloquea el flujo:
 * getUserMedia será quien solicite el permiso desde el gesto del usuario.
 */
export async function getMicrophonePermissionState() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return 'unavailable'
  try {
    const result = await navigator.permissions?.query?.({ name: 'microphone' })
    return result?.state || 'unknown'
  } catch {
    return 'unknown'
  }
}

export function microphonePermissionMessage(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError') {
    return MICROPHONE_SETTINGS_MESSAGE
  }
  if (error?.name === 'NotFoundError') return 'No encontré un micrófono disponible en este dispositivo.'
  return 'No pude acceder al micrófono. Inténtalo de nuevo.'
}

/**
 * Debe llamarse directamente desde la acción "Hablar". Abrimos y cerramos un
 * stream corto para disparar el diálogo nativo antes de abrir el WebSocket.
 */
export async function requestMicrophoneAccess() {
  // No hacemos un await a Permissions API aquí: en iOS eso puede romper la
  // activación de usuario que getUserMedia necesita para mostrar el diálogo.
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Tu dispositivo no permite usar el micrófono.')
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  stream.getTracks().forEach((track) => track.stop())
  return 'granted'
}

function floatTo16BitPCM(float32Array) {
  const buffer = new ArrayBuffer(float32Array.length * 2)
  const view = new DataView(buffer)
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]))
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return buffer
}

function bufferToBase64(buffer) {
  let binary = ''
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function base64ToInt16Array(base64) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Int16Array(bytes.buffer)
}

function downsample(float32Array, inRate, outRate) {
  if (outRate === inRate) return float32Array
  const ratio = inRate / outRate
  const newLength = Math.round(float32Array.length / ratio)
  const result = new Float32Array(newLength)
  for (let i = 0; i < newLength; i++) {
    const srcIndex = i * ratio
    const lower = Math.floor(srcIndex)
    const upper = Math.min(lower + 1, float32Array.length - 1)
    const frac = srcIndex - lower
    result[i] = float32Array[lower] * (1 - frac) + float32Array[upper] * frac
  }
  return result
}

/** Captura el micrófono y emite chunks PCM16 en base64 listos para sendRealtimeInput. */
export class MicCapture {
  constructor({ onChunk, onVolume }) {
    this.onChunk = onChunk
    this.onVolume = onVolume
    this.audioContext = null
    this.stream = null
    this.processor = null
    this.source = null
    // Half-duplex: cuando el asistente está hablando, muteamos la pista a
    // nivel del MediaStreamTrack (no se transmite nada) Y descartamos los
    // chunks en onaudioprocess (doble red de seguridad: si por alguna razón
    // el track.enabled no se respeta, el audio nunca llega al WebSocket).
    // Esto evita el clásico problema de que la voz sintética de CoderZay
    // active el VAD del modelo, el modelo "transcriba" un command fantasma
    // y nos cambie la ruta mientras estamos escuchando una notificación.
    this.muted = false
  }

  setMuted(muted) {
    if (this.muted === muted) return
    this.muted = muted
    // track.enabled = false silencia el envío a nivel del SO, así que el
    // audio que llega a onaudioprocess también deja de entrar.
    this.stream?.getAudioTracks().forEach((track) => {
      track.enabled = !muted
    })
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    })
    this.audioContext = new (window.AudioContext || window.webkitAudioContext)()
    this.source = this.audioContext.createMediaStreamSource(this.stream)
    this.processor = this.audioContext.createScriptProcessor(4096, 1, 1)

    this.processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0)

      // Si el mic está muteado, descartamos el chunk silenciosamente.
      if (this.muted) {
        this.onVolume?.(0)
        return
      }

      let sum = 0
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i]
      this.onVolume?.(Math.min(1, Math.sqrt(sum / input.length) * 4))

      const downsampled = downsample(input, this.audioContext.sampleRate, INPUT_SAMPLE_RATE)
      this.onChunk?.(bufferToBase64(floatTo16BitPCM(downsampled)))
    }

    this.source.connect(this.processor)
    this.processor.connect(this.audioContext.destination)
  }

  stop() {
    this.processor?.disconnect()
    this.source?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    this.audioContext?.close()
    this.onVolume?.(0)
    this.processor = null
    this.source = null
    this.stream = null
    this.audioContext = null
    this.muted = false
  }
}

/** Reproduce en streaming los chunks PCM16 (base64) que envía Gemini, sin cortes. */
export class AudioPlayer {
  constructor({ onVolume, onPlaybackState } = {}) {
    this.onVolume = onVolume
    this.onPlaybackState = onPlaybackState
    this.audioContext = new (window.AudioContext || window.webkitAudioContext)({
      sampleRate: OUTPUT_SAMPLE_RATE,
    })
    this.nextStartTime = 0
    this.activeSources = []
    this.animationFrames = new Map()
  }

  get isPlaying() {
    return this.activeSources.length > 0
  }

  /**
   * Reanuda el AudioContext si el sistema lo suspendió.
   *
   * iOS WebKit arranca los AudioContext en estado `suspended` y los suspende
   * de nuevo cada vez que la app pasa a background. Sin un resume() los
   * source.start() se programan pero nunca suenan: el orbe se mueve porque
   * la transcripción y el WebSocket funcionan, pero no se oye respuesta.
   *
   * Hay que llamarlo dentro de un user gesture handler (tap en "Hablar")
   * la primera vez, y desde un listener de visibilitychange en las
   * siguientes (iOS re-suspende después de cada backgrounding).
   */
  async resume() {
    if (this.audioContext?.state === 'suspended') {
      try {
        await this.audioContext.resume()
      } catch (err) {
        // Si falla el resume no podemos hacer mucho más; dejamos que el
        // próximo playChunk reporte el problema vía el volumen.
        console.warn('[AudioPlayer] resume() failed', err)
      }
    }
  }

  playChunk(base64) {
    const int16 = base64ToInt16Array(base64)
    const float32 = new Float32Array(int16.length)
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768

    const buffer = this.audioContext.createBuffer(1, float32.length, OUTPUT_SAMPLE_RATE)
    buffer.copyToChannel(float32, 0)

    const source = this.audioContext.createBufferSource()
    source.buffer = buffer

    const analyser = this.audioContext.createAnalyser()
    analyser.fftSize = 256
    source.connect(analyser)
    analyser.connect(this.audioContext.destination)

    const now = this.audioContext.currentTime
    const startAt = Math.max(now, this.nextStartTime)
    source.start(startAt)
    this.nextStartTime = startAt + buffer.duration

    if (this.onVolume) {
      const data = new Uint8Array(analyser.frequencyBinCount)
      const tick = () => {
        if (!this.activeSources.includes(source)) return
        analyser.getByteFrequencyData(data)
        const avg = data.reduce((a, b) => a + b, 0) / data.length
        this.onVolume(Math.min(1, avg / 128))
        this.animationFrames.set(source, requestAnimationFrame(tick))
      }
      tick()
    }

    this.activeSources.push(source)
    this.onPlaybackState?.(true)
    source.onended = () => {
      this.activeSources = this.activeSources.filter((s) => s !== source)
      const frame = this.animationFrames.get(source)
      if (frame) cancelAnimationFrame(frame)
      this.animationFrames.delete(source)
      if (!this.activeSources.length) {
        this.onVolume?.(0)
        this.onPlaybackState?.(false)
      }
    }
  }

  /** Detiene toda reproducción en curso (usado en interrupciones/barge-in). */
  clear() {
    this.animationFrames.forEach((frame) => cancelAnimationFrame(frame))
    this.animationFrames.clear()
    this.activeSources.forEach((source) => {
      try {
        source.stop()
      } catch {
        // el source ya pudo haber terminado de reproducirse
      }
    })
    this.activeSources = []
    this.nextStartTime = this.audioContext.currentTime
    this.onVolume?.(0)
    this.onPlaybackState?.(false)
  }

  close() {
    this.clear()
    this.audioContext.close()
  }
}
