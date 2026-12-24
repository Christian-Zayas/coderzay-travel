import { Capacitor, registerPlugin } from '@capacitor/core'

export const APPLE_MUSIC_PLUGIN = 'AppleMusic'

const AppleMusicPlugin = registerPlugin(APPLE_MUSIC_PLUGIN)

/** @typedef {{success: boolean, code?: string, message?: string, status?: string, title?: string, artist?: string, album?: string, playbackState?: string}} MusicResult */

function unavailableResult() {
  return {
    success: false,
    code: 'music_unavailable',
    message: 'Apple Music solo está disponible desde la app en un iPhone compatible.',
  }
}

function normalizeError(error) {
  const nativeCode = typeof error?.code === 'string' ? error.code : 'music_error'
  const code = {
    AUTHORIZATION_REQUIRED: 'music_authorization_denied',
    NO_RESULTS: 'music_no_results',
    PLAYBACK_FAILED: 'music_playback_failed',
    MUSIC_KIT_ERROR: 'music_unavailable',
    INVALID_QUERY: 'music_query_required',
  }[nativeCode] || nativeCode
  const messages = {
    music_authorization_denied: 'No tengo permiso para acceder a Apple Music.',
    music_authorization_restricted: 'Apple Music no está disponible con las restricciones actuales.',
    music_no_results: 'No encontré esa canción o artista en Apple Music.',
    music_subscription_required: 'Necesitas una suscripción activa de Apple Music para reproducir ese contenido.',
    music_unavailable: 'Apple Music no está disponible en este dispositivo.',
  }
  return { success: false, code, message: messages[code] || 'No pude controlar Apple Music en este momento.' }
}

function normalizeResult(value) {
  if (!value || typeof value !== 'object') return { success: true }
  if (value.success === false) return normalizeError(value)
  return { success: true, ...value }
}

/**
 * Adaptador aislado del bridge nativo. La inyección de bridge facilita pruebas
 * unitarias y evita que las llamadas nativas se dispersen por componentes.
 */
export class MusicService {
  constructor({ bridge = AppleMusicPlugin, isAvailable = () => Capacitor.isPluginAvailable(APPLE_MUSIC_PLUGIN) } = {}) {
    this.bridge = bridge
    this.isAvailable = isAvailable
  }

  isSupported() {
    return this.isAvailable()
  }

  async requestAuthorization() {
    const result = await this.#call('requestAuthorization')
    if (result.authorized === false) {
      return normalizeError({
        code: result.status === 'restricted' ? 'music_authorization_restricted' : 'music_authorization_denied',
      })
    }
    return result
  }

  async getAuthorizationStatus() {
    return this.#call('authorizationStatus')
  }

  async play(query) {
    const normalizedQuery = typeof query === 'string' ? query.trim().replace(/\s+/g, ' ') : ''
    if (!normalizedQuery) {
      return { success: false, code: 'music_query_required', message: 'Indica qué música quieres reproducir.' }
    }
    // Pedimos autorización solo ante una acción explícita de reproducción. Así no
    // interrumpimos al conductor al abrir la app ni repetimos el diálogo si ya la
    // rechazó o el sistema la restringe.
    const authorization = await this.getAuthorizationStatus()
    if (!authorization.authorized) {
      if (authorization.status === 'notDetermined') {
        const requested = await this.requestAuthorization()
        if (!requested.success || !requested.authorized) return requested
      } else {
        return normalizeError({
          code: authorization.status === 'restricted' ? 'music_authorization_restricted' : 'music_authorization_denied',
        })
      }
    }
    return this.#call('play', { query: normalizedQuery })
  }

  async pause() {
    return this.#call('pause')
  }

  async resume() {
    return this.#call('resume')
  }

  async next() {
    return this.#call('next')
  }

  async previous() {
    return this.#call('previous')
  }

  async stop() {
    return this.#call('stop')
  }

  async getPlaybackState() {
    return this.#call('getPlaybackState')
  }

  async #call(method, options) {
    if (!this.isAvailable()) return unavailableResult()
    try {
      return normalizeResult(await this.bridge[method](options))
    } catch (error) {
      return normalizeError(error)
    }
  }
}

export const musicService = new MusicService()
