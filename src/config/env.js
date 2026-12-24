export const env = {
  // La única configuración que el bundle puede leer. En web se deja vacía para
  // usar el mismo origen; en Capacitor apunta a un backend desplegado o de desarrollo.
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, ''),
  nominatimBaseUrl: 'https://nominatim.openstreetmap.org',
  osrmBaseUrl: 'https://router.project-osrm.org',
  overpassEndpoint: '',
}

export function validAiProvider(value, fallback = 'overpass') {
  return ['overpass', 'foursquare', 'openai', 'minimax'].includes(value) ? value : fallback
}
