import { apiUrl } from './api'

/** @typedef {'fuel'|'restaurant'|'pharmacy'|'hotel'|'supermarket'} PoiCategory */
/** @typedef {'puma'|'texaco'|'uno'|null} PoiBrand */
/** @typedef {{id:string,name:string,lat:number,lon:number,category:PoiCategory,brand:PoiBrand,address:string,distanceMeters:number|null}} MapPoi */

export const POI_CATEGORIES = Object.freeze([
  { id: 'fuel', label: 'Gasolineras', glyph: '⛽' },
  { id: 'restaurant', label: 'Restaurantes', glyph: '♨' },
  { id: 'pharmacy', label: 'Farmacias', glyph: '⚕' },
  { id: 'hotel', label: 'Hoteles', glyph: '▣' },
  { id: 'supermarket', label: 'Supermercados', glyph: '▤' },
])

export const DEFAULT_POI_FILTERS = Object.freeze({
  fuel: true,
  restaurant: true,
  pharmacy: true,
  hotel: true,
  supermarket: true,
})

export const POI_ICON_ASSETS = Object.freeze({
  fuel: '/poi-icons/fuel.svg',
})

const CATEGORY_IDS = new Set(POI_CATEGORIES.map((category) => category.id))

export function sanitizePoiFilters(value) {
  return Object.fromEntries(
    POI_CATEGORIES.map(({ id }) => [id, value?.[id] !== false]),
  )
}

export function enabledPoiCategories(filters) {
  const safeFilters = sanitizePoiFilters(filters)
  return POI_CATEGORIES.filter(({ id }) => safeFilters[id]).map(({ id }) => id)
}

export function normalizePoiBrand(value) {
  const normalized = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

  if (/\bpuma(?: energy)?\b/.test(normalized)) return 'puma'
  if (/\btexaco\b/.test(normalized)) return 'texaco'
  if (/\buno\b/.test(normalized)) return 'uno'
  return null
}

export function normalizeMapPoi(value) {
  if (!value || !CATEGORY_IDS.has(value.category)) return null
  const lat = Number(value.lat)
  const lon = Number(value.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null

  const name = String(value.name || '').trim() || categoryFallbackName(value.category)
  const textForBrand = [value.brand, value.name].filter(Boolean).join(' ')
  return {
    id: String(value.id || `${value.category}:${lat.toFixed(5)}:${lon.toFixed(5)}`),
    name: name.slice(0, 160),
    lat,
    lon,
    category: value.category,
    brand: value.category === 'fuel' ? normalizePoiBrand(textForBrand) : null,
    address: String(value.address || '').trim().slice(0, 300),
    distanceMeters: Number.isFinite(value.distanceMeters) ? value.distanceMeters : null,
  }
}

export async function fetchMapPois({ bounds, center, radiusMeters = 30_000, categories, signal } = {}) {
  const safeCategories = (categories || []).filter((category) => CATEGORY_IDS.has(category))
  if (!safeCategories.length) return []
  const params = new URLSearchParams({ categories: safeCategories.join(',') })
  const lat = Number(center?.lat)
  const lon = Number(center?.lon)
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    params.set('lat', String(lat))
    params.set('lon', String(lon))
    params.set('radius', String(radiusMeters))
  } else {
    const south = Number(bounds?.south)
    const west = Number(bounds?.west)
    const north = Number(bounds?.north)
    const east = Number(bounds?.east)
    if (![south, west, north, east].every(Number.isFinite)) throw new Error('El área visible del mapa no es válida.')
    params.set('south', String(south))
    params.set('west', String(west))
    params.set('north', String(north))
    params.set('east', String(east))
  }
  const response = await fetch(apiUrl(`/api/map/pois?${params}`), { signal })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok || !payload.ok) throw new Error(payload.error || 'No pude cargar los lugares cercanos.')
  return (payload.pois || []).map(normalizeMapPoi).filter(Boolean)
}

export function nearestPoisByCategory(pois, origin) {
  if (!Number.isFinite(origin?.lat) || !Number.isFinite(origin?.lon)) return []
  const nearest = new Map()
  for (const poi of pois || []) {
    const distance = Number.isFinite(poi.distanceMeters)
      ? poi.distanceMeters
      : haversineMeters(origin, poi)
    const current = nearest.get(poi.category)
    if (!current || distance < current.distance) nearest.set(poi.category, { poi, distance })
  }
  return [...nearest.values()].map(({ poi, distance }) => ({ ...poi, distanceMeters: Math.round(distance) }))
}

export function categoryLabel(category) {
  return POI_CATEGORIES.find((item) => item.id === category)?.label || 'Lugar'
}

export function categoryGlyph(category) {
  return POI_CATEGORIES.find((item) => item.id === category)?.glyph || '•'
}

function categoryFallbackName(category) {
  return category === 'fuel'
    ? 'Gasolinera'
    : category === 'restaurant'
      ? 'Restaurante'
      : category === 'pharmacy'
        ? 'Farmacia'
        : category === 'hotel'
        ? 'Hotel'
        : 'Supermercado'
}

function haversineMeters(a, b) {
  const radius = 6_371_000
  const toRadians = (degrees) => (degrees * Math.PI) / 180
  const dLat = toRadians(b.lat - a.lat)
  const dLon = toRadians(b.lon - a.lon)
  const lat1 = toRadians(a.lat)
  const lat2 = toRadians(b.lat)
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * radius * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
}
