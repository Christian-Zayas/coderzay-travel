import { Browser } from '@capacitor/browser'
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
import { Capacitor, registerPlugin } from '@capacitor/core'

export const EXTERNAL_ACTION_KINDS = ['web', 'music', 'youtube', 'podcast', 'camera']

// Bridge propio para entregar los enlaces al sistema operativo, no al
// navegador embebido. iOS abre la app instalada o usa el enlace web como respaldo.
const ExternalApps = registerPlugin('ExternalApps')

const labels = {
  web: 'búsqueda web',
  music: 'Apple Music',
  youtube: 'YouTube',
  podcast: 'Apple Podcasts',
  camera: 'cámara',
}

function safeQuery(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 300) : ''
}

export function prepareExternalAction(kind, query) {
  if (!EXTERNAL_ACTION_KINDS.includes(kind)) {
    return { success: false, code: 'external_action_invalid', message: 'Esa acción no está disponible.' }
  }
  const normalizedQuery = safeQuery(query)
  // Una búsqueda web necesita consulta, pero las apps nativas se pueden abrir
  // sin una. Esto permite “abre Apple Music/Podcasts/YouTube” sin forzar MusicKit.
  if (kind === 'web' && !normalizedQuery) {
    return { success: false, code: 'external_query_required', message: 'Decime qué querés buscar.' }
  }
  return {
    success: true,
    pending: true,
    action: { kind, query: normalizedQuery },
    message: kind === 'camera'
      ? 'La cámara está lista. Pedí confirmación antes de abrirla.'
      : normalizedQuery
        ? `${labels[kind]} lista para “${normalizedQuery}”. Pedí confirmación antes de abrirla.`
        : `${labels[kind]} lista para abrir. Pedí confirmación antes de abrirla.`,
  }
}

export function externalActionUrl({ kind, query }) {
  const encoded = encodeURIComponent(safeQuery(query))
  if (kind === 'web') return `https://www.google.com/search?q=${encoded}`
  if (kind === 'music') return 'https://music.apple.com/us/browse'
  if (kind === 'youtube') return `https://www.youtube.com/results?search_query=${encoded}`
  if (kind === 'podcast') return `https://podcasts.apple.com/us/search?term=${encoded}`
  return ''
}

function friendlyMediaError(error, kind) {
  const message = String(error?.message || error || '').toLowerCase()
  if (message.includes('cancel') || error?.code === 'PICKER_CANCELLED') {
    return { success: false, cancelled: true, code: 'action_cancelled', message: 'Acción cancelada.' }
  }
  if (message.includes('permission') || message.includes('denied')) {
    // Mensajes específicos por app para no engañar al usuario ni al LLM.
    // Antes este branch devolvía siempre "no tengo permiso para usar la cámara",
    // incluso cuando el kind era music/podcast/youtube/web.
    if (kind === 'camera') {
      return {
        success: false,
        code: 'camera_permission_denied',
        message: 'No tengo permiso para usar la cámara. Podés habilitarlo en los ajustes del dispositivo.',
      }
    }
    if (kind === 'music') {
      return {
        success: false,
        code: 'music_authorization_denied',
        message: 'No tengo permiso para abrir Apple Music. Habilitalo en Ajustes > Privacidad > Apple Music.',
      }
    }
    if (kind === 'podcast') {
      return {
        success: false,
        code: 'podcast_authorization_denied',
        message: 'No tengo permiso para abrir Apple Podcasts. Habilitalo en Ajustes > Privacidad > Apple Podcasts.',
      }
    }
    if (kind === 'youtube') {
      return {
        success: false,
        code: 'youtube_open_denied',
        message: 'No pude abrir YouTube. Si la app no está instalada, decime "abrí YouTube" y uso el navegador.',
      }
    }
    return {
      success: false,
      code: 'web_open_denied',
      message: 'El dispositivo bloqueó la búsqueda web. Probá de nuevo o usá Safari manualmente.',
    }
  }
  return {
    success: false,
    code: kind === 'camera' ? 'camera_unavailable' : 'external_open_failed',
    message: kind === 'camera'
      ? 'No pude abrir la cámara en este dispositivo.'
      : kind === 'music'
        ? 'No pude abrir Apple Music en este dispositivo.'
        : kind === 'podcast'
          ? 'No pude abrir Apple Podcasts en este dispositivo.'
          : kind === 'youtube'
            ? 'No pude abrir YouTube en este dispositivo.'
            : 'El dispositivo bloqueó la apertura. Tocá el enlace desde la pantalla para continuar.',
  }
}

export class MediaActionService {
  constructor({
    browser = Browser,
    camera = Camera,
    externalApps = ExternalApps,
    isNativePlatform = () => Capacitor.isNativePlatform(),
    // isExternalAppsAvailable ya no se usa en la ruta de ejecución: el
    // bridge nativo puede no estar anunciado todavía por Capacitor aunque
    // el plugin esté enlazado al binario, así que intentamos el open()
    // siempre que estemos en plataforma nativa y caemos al navegador
    // sólo si la llamada falla.
  } = {}) {
    this.browser = browser
    this.camera = camera
    this.externalApps = externalApps
    this.isNativePlatform = isNativePlatform
  }

  async execute(action) {
    const prepared = prepareExternalAction(action?.kind, action?.query)
    if (!prepared.success) return prepared
    const { kind } = prepared.action
    try {
      if (kind === 'camera') {
        const permissions = typeof this.camera.checkPermissions === 'function'
          ? await this.camera.checkPermissions()
          : null
        if (permissions?.camera === 'denied') {
          return friendlyMediaError({ code: 'camera_permission_denied' }, kind)
        }
        if (permissions?.camera !== 'granted' && typeof this.camera.requestPermissions === 'function') {
          const requested = await this.camera.requestPermissions({ permissions: ['camera'] })
          if (requested?.camera !== 'granted') {
            return friendlyMediaError({ code: 'camera_permission_denied' }, kind)
          }
        }
        const photo = await this.camera.getPhoto({
          quality: 85,
          allowEditing: false,
          saveToGallery: false,
          resultType: CameraResultType.Uri,
          source: CameraSource.Camera,
          promptLabelHeader: 'Cámara de CoderZay',
          promptLabelCancel: 'Cancelar',
          promptLabelPhoto: 'Tomar foto',
        })
        return {
          success: true,
          kind,
          webPath: photo.webPath || null,
          format: photo.format || null,
          message: 'Foto capturada correctamente.',
        }
      }
      const url = externalActionUrl(prepared.action)
      // Intentar el bridge nativo siempre que estemos en plataforma nativa.
      // No gateamos por isExternalAppsAvailable() porque Capacitor puede no
      // anunciarlo todavía (recién cargado, refresh del bridge, etc.) y
      // el plugin ya está registrado en el binario. Si la llamada nativa
      // falla porque el bridge realmente no responde, caemos al navegador.
      if (['music', 'podcast', 'youtube'].includes(kind) && this.isNativePlatform()) {
        try {
          const opened = await this.externalApps.open({ app: kind, query: prepared.action.query })
          if (opened?.opened) {
            return {
              success: true,
              kind,
              url: opened.url || url,
              nativeApp: !!opened.nativeApp,
              message: `Abrí ${labels[kind]}${opened.nativeApp ? ' en la app' : ''}.`,
            }
          }
        } catch {
          // Sin la app instalada o si el sistema rechaza el esquema, continúa
          // con el enlace universal en lugar de abandonar la petición.
        }
      }
      await this.browser.open({ url })
      return { success: true, kind, url, nativeApp: false, message: `Abrí ${labels[kind]} en el navegador.` }
    } catch (error) {
      return friendlyMediaError(error, kind)
    }
  }
}

export const mediaActionService = new MediaActionService()
