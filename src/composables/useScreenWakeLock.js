/**
 * Composable que mantiene la pantalla del dispositivo encendida
 * mientras hay un viaje activo. Usa la API estándar `navigator.wakeLock`
 * (Screen Wake Lock API), soportada en iOS Safari 16.4+ y en el WebView
 * de Capacitor para iOS.
 *
 * Comportamiento:
 *   - request() pide un wake lock. Si lo obtiene, la pantalla no se apaga.
 *   - release() lo libera y la pantalla vuelve a comportarse normal.
 *   - Si la app pasa a background (visibilitychange hidden), el wake
 *     lock se libera automáticamente (Safari/Chrome lo hacen). Cuando
 *     vuelve a foreground, intentamos re-solicitarlo.
 *   - Si el navegador no soporta la API (ej. iOS < 16.4), request()
 *     devuelve false silenciosamente. La pantalla se apaga normal.
 *
 * Importante: la Screen Wake Lock API requiere que la página esté
 * visible. Si llamás request() desde un handler que no es user gesture
 * y la página está oculta, falla. La manejamos reactivamente.
 */

let sentinel = null
let visibilityHandler = null

function isSupported() {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator
}

async function request() {
  if (!isSupported()) return false
  if (sentinel) return true // ya está activa
  try {
    sentinel = await navigator.wakeLock.request('screen')
    // Si el OS la libera por alguna razón, intentamos re-solicitar
    // silenciosamente cuando volvamos a foreground.
    sentinel.addEventListener('release', () => {
      sentinel = null
    })
    // Re-solicitar al volver de background.
    if (typeof document !== 'undefined' && !visibilityHandler) {
      visibilityHandler = async () => {
        if (document.visibilityState === 'visible' && !sentinel) {
          try {
            sentinel = await navigator.wakeLock.request('screen')
            sentinel.addEventListener('release', () => { sentinel = null })
          } catch {
            // ignore
          }
        }
      }
      document.addEventListener('visibilitychange', visibilityHandler)
    }
    return true
  } catch (err) {
    console.warn('[wakeLock] request failed', err)
    return false
  }
}

async function release() {
  if (visibilityHandler && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityHandler)
    visibilityHandler = null
  }
  if (sentinel) {
    try {
      await sentinel.release()
    } catch {
      // ignore
    }
    sentinel = null
  }
}

export function useScreenWakeLock() {
  return { request, release, isSupported }
}
