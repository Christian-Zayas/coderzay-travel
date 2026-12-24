const STORAGE_KEY = 'coderzay:saved-map-markers:v1'
export const SAVED_MARKER_LIMIT = 100
export const SAVED_MARKER_CATEGORIES = [
  'favorite',
  'home',
  'work',
  'school',
  'child_home',
  'tourist_1',
  'tourist_2',
  'custom',
]
export const SAVED_MARKER_ICONS = ['★', '⌂', '●', '✦', '♥', '⚑', '✎', '⛺']

/**
 * Lista de "atajos rápidos" que se muestran en Preferencias de viaje. Cada
 * slot tiene una categoría fija y un nombre por defecto que el usuario
 * puede editar; si no hay un marker guardado todavía, la tarjeta aparece
 * vacía con un CTA para crear uno con la posición actual.
 */
export const QUICK_PLACE_SLOTS = [
  { id: 'home', category: 'home', name: 'Casa', icon: '⌂' },
  { id: 'work', category: 'work', name: 'Trabajo', icon: '✎' },
  { id: 'school', category: 'school', name: 'Escuela', icon: '✦' },
  { id: 'child_home', category: 'child_home', name: 'Casa de mi hijo', icon: '♥' },
  { id: 'tourist_1', category: 'tourist_1', name: 'Turístico 1', icon: '⛺' },
  { id: 'tourist_2', category: 'tourist_2', name: 'Turístico 2', icon: '⚑' },
]

function validCoordinate(value, max) { return Number.isFinite(Number(value)) && Math.abs(Number(value)) <= max }
function normalize(value) {
  if (!value || !validCoordinate(value.lat, 90) || !validCoordinate(value.lon, 180)) return null
  return {
    id: String(value.id || crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`),
    name: String(value.name || 'Punto guardado').trim().slice(0, 100) || 'Punto guardado',
    lat: Number(value.lat), lon: Number(value.lon),
    address: String(value.address || '').trim().slice(0, 300),
    category: SAVED_MARKER_CATEGORIES.includes(value.category) ? value.category : 'custom',
    icon: SAVED_MARKER_ICONS.includes(value.icon) ? value.icon : '★',
    createdAt: Number(value.createdAt) || Date.now(), updatedAt: Number(value.updatedAt) || Date.now(),
  }
}
export function listSavedMapMarkers() {
  try { return (JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') || []).map(normalize).filter(Boolean).slice(0, SAVED_MARKER_LIMIT) } catch { return [] }
}
function persist(markers) { localStorage.setItem(STORAGE_KEY, JSON.stringify(markers)); return markers }
export function saveMapMarker(value) {
  const marker = normalize(value); if (!marker) throw new Error('Las coordenadas del punto no son válidas.')
  const all = listSavedMapMarkers(); const index = all.findIndex((item) => item.id === marker.id)
  if (index < 0 && all.length >= SAVED_MARKER_LIMIT) throw new Error(`Solo puedes guardar hasta ${SAVED_MARKER_LIMIT} puntos.`)
  if (index >= 0) { marker.createdAt = all[index].createdAt; all[index] = { ...marker, updatedAt: Date.now() } } else all.unshift(marker)
  return persist(all)
}
export function deleteSavedMapMarker(id) { return persist(listSavedMapMarkers().filter((item) => item.id !== id)) }
