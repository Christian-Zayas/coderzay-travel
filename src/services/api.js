import { env } from '../config/env'

/** Construye URLs hacia el backend sin incluir proveedores ni secretos en Vue. */
export function apiUrl(path) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${env.apiBaseUrl}${normalizedPath}`
}

/** Convierte una ruta HTTP interna a su equivalente WebSocket. */
export function apiWebSocketUrl(path, params = {}) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  let url
  if (env.apiBaseUrl) {
    url = new URL(env.apiBaseUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.pathname = normalizedPath
    url.search = ''
  } else if (typeof window === 'undefined') {
    const search = new URLSearchParams(params).toString()
    return `${normalizedPath}${search ? `?${search}` : ''}`
  } else {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    url = new URL(`${protocol}//${window.location.host}${normalizedPath}`)
  }
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
  })
  return url.toString()
}
