import { env } from '../config/env'
import { searchDestination } from './navigation'
import { countryBounds, DEFAULT_COUNTRY, findCountry } from '../config/searchScopes'

// Servicio de geocoding usando Nominatim (OpenStreetMap).
//
// Nominatim es el servicio oficial de OSM para search + reverse geocoding.
// Es gratis y no requiere key, pero tiene una política de uso:
//   - User-Agent o Referer obligatorio (sino nos bloquea con 403).
//   - Rate limit: máximo 1 request/segundo.
//
// Documentación: https://nominatim.org/release-docs/develop/api/Search/

const BASE_URL = env.nominatimBaseUrl
const MIN_REQUEST_INTERVAL_MS = 1000
let lastRequestAt = 0
let requestQueue = Promise.resolve()

const KNOWN_QUERY_REWRITES = [
  { pattern: /\bdecamero\b/gi, replacement: 'Decameron' },
  { pattern: /\bde\s+camer[oó]n\b/gi, replacement: 'Decameron' },
  { pattern: /\bdecam\b/gi, replacement: 'Decameron' },
  { pattern: /\bsuper\s*selecto?s?\b/gi, replacement: 'Super Selectos' },
]

/** Headers requeridos por Nominatim. */
function defaultHeaders() {
  // En dev, referer es localhost; en prod, el dominio del deploy.
  return {
    Accept: 'application/json',
  }
}

function parseCoords(input) {
  if (typeof input !== 'string') return null
  const m = input.trim().match(/^(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)$/)
  if (!m) return null
  const lat = parseFloat(m[1])
  const lon = parseFloat(m[3])
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return { lat, lon }
}

/**
 * Búsqueda fuzzy de un lugar.
 * Devuelve un array de resultados normalizados:
 *   { id, name, address, lat, lon, type, raw }
 */
export async function searchPlace(query, { limit = 5, biasLat, biasLon, scope = null, matchMode = 'smart', signal } = {}) {
  if (!query?.trim()) return []
  const normalizedScope = normalizeScope(scope)

  // Si ya nos pasan coordenadas, las devolvemos como un único resultado.
  const coords = parseCoords(query)
  if (coords) {
    const result = {
      id: 'coords',
      name: `${coords.lat.toFixed(4)}, ${coords.lon.toFixed(4)}`,
      address: 'Coordenadas explícitas',
      lat: coords.lat,
      lon: coords.lon,
      type: 'coords',
    }
    return matchesScope(result, normalizedScope) ? [result] : []
  }

  try {
    const navigationResults = await searchDestination(query, { limit, biasLat, biasLon, scope: normalizedScope, signal })
    if (navigationResults?.length) return rankAndFilterResults(navigationResults, query, normalizedScope, limit, matchMode)
  } catch {
    // Si el proxy privado o TomTom fallan, seguimos con Nominatim para no dejar
    // sin sugerencias al buscador central.
  }

  const queryVariants = buildSearchQueries(query, normalizedScope)
  const searchModes = buildSearchModes({ biasLat, biasLon, scope: normalizedScope })

  for (const mode of searchModes) {
    const collected = []
    for (const q of queryVariants) {
      const results = await nominatimSearch(q, { limit, signal, ...mode })
      collected.push(...results)
      const ranked = rankAndFilterResults(collected, query, normalizedScope, limit, matchMode)
      if (ranked.length) return ranked
    }
  }

  return []
}

async function nominatimSearch(query, { limit = 5, biasLat, biasLon, bbox, bounded = false, countryCode, signal } = {}) {
  const params = new URLSearchParams({
    q: query.trim(),
    format: 'json',
    addressdetails: '1',
    limit: String(limit),
  })
  if (countryCode) params.set('countrycodes', countryCode)
  if (Array.isArray(bbox) && bbox.length === 4) {
    params.set('viewbox', bbox.join(','))
    params.set('bounded', bounded ? '1' : '0')
  } else if (bounded && Number.isFinite(biasLat) && Number.isFinite(biasLon)) {
    // viewbox = "left,top,right,bottom" en lon,lat
    params.set('viewbox', `${biasLon - 0.5},${biasLat + 0.5},${biasLon + 0.5},${biasLat - 0.5}`)
    params.set('bounded', '1')
  }

  const res = await scheduleNominatimRequest(
    () =>
      fetch(`${BASE_URL}/search?${params}`, {
        method: 'GET',
        headers: defaultHeaders(),
        signal,
      }),
    signal,
  )
  if (!res.ok) {
    throw new Error(`Búsqueda de "${query}" (HTTP ${res.status})`)
  }
  const data = await res.json()
  return (data || []).map(normalizeSearchResult)
}

function buildSearchQueries(query, scope = null) {
  const base = stripSearchIntent(query)
  const normalized = normalizeCommonPlaceQuery(base)
  const compact = normalizeSearchText(normalized)
  const tokens = compact.split(' ').filter((token) => token.length >= 3)
  const variants = [normalized, base, compact]
  const normalizedScope = normalizeScope(scope)
  const isBoundedScope = !!scope && normalizedScope.mode !== 'global'
  const hasCountryInQuery = /\b(el salvador|salvador|panam[aá])\b/i.test(normalized)

  if (/\bdecameron\b/i.test(normalized) && !hasCountryInQuery) {
    variants.push(`${normalized} ${isBoundedScope ? normalizedScope.country : 'El Salvador'}`)
  }
  variants.push(normalized)
  if (/\bdecameron\b/i.test(normalized) && !hasCountryInQuery && !isBoundedScope) {
    variants.push(`${normalized} Panamá`)
  }
  if (tokens.length > 1) variants.push(tokens.join(' '))
  for (let i = tokens.length; i >= 1; i -= 1) {
    variants.push(tokens.slice(0, i).join(' '))
  }
  if (tokens.length === 1 && tokens[0].length >= 4) variants.push(tokens[0])

  return [...new Set(variants.filter(Boolean))]
}

function normalizeCommonPlaceQuery(query) {
  return applyKnownQueryRewrites(stripSearchIntent(query))
}

function applyKnownQueryRewrites(query) {
  return KNOWN_QUERY_REWRITES.reduce(
    (value, rewrite) => value.replace(rewrite.pattern, rewrite.replacement),
    String(query || ''),
  )
    .replace(/\s+/g, ' ')
    .trim()
}
function stripSearchIntent(query) {
  return String(query || '')
    .trim()
    .replace(
      /^(?:coderzay[, ]+)?(?:voy para|vamos para|ir[eé] para|quiero ir|quisiera ir|ll[eé]vame|llevanos|maneja(?:me)?(?: hacia)?|ruta(?: a| para)?|buscar(?: en)?|busca(?:r)?|voy|vamos|para|a)\s+/i,
      '',
    )
    .replace(/^(?:a|al|la|el|los|las)\s+/i, '')
    .replace(/\b(?:hotel|hoteles|casa|casas|restaurante|restaurantes|super|supermercado|tienda|tiendas)\s+de\s+/gi, '')
    .trim()
}

function normalizeSearchText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildSearchModes({ biasLat, biasLon, scope }) {
  const normalizedScope = normalizeScope(scope)
  if (normalizedScope.mode === 'global') return [{ bounded: false }]
  if (normalizedScope.mode === 'department' && normalizedScope.bbox) {
    return [
      { bbox: normalizedScope.bbox, bounded: true, countryCode: normalizedScope.countryCode },
      { countryCode: normalizedScope.countryCode, bounded: false },
    ]
  }
  if (normalizedScope.mode === 'country' || normalizedScope.mode === 'other-country') {
    const countryMode = { countryCode: normalizedScope.countryCode, bounded: false }
    return normalizedScope.bbox
      ? [{ bbox: normalizedScope.bbox, bounded: true, countryCode: normalizedScope.countryCode }, countryMode]
      : [countryMode]
  }
  if (Number.isFinite(biasLat) && Number.isFinite(biasLon)) {
    return [
      { biasLat, biasLon, bounded: true },
      { countryCode: DEFAULT_COUNTRY.code, bounded: false },
    ]
  }
  return [{ countryCode: DEFAULT_COUNTRY.code, bounded: false }]
}

function normalizeScope(scope) {
  if (!scope || typeof scope !== 'object') return { mode: 'auto', country: DEFAULT_COUNTRY.name, countryCode: DEFAULT_COUNTRY.code }
  const country = findCountry(scope.countryCode || scope.country) || DEFAULT_COUNTRY
  return {
    ...scope,
    mode: scope.mode || 'auto',
    country: scope.country || country.name,
    countryCode: scope.countryCode || country.code,
  }
}

function rankAndFilterResults(results, query, scope, limit, matchMode) {
  const unique = uniqueResults(results).filter((result) => matchesScope(result, scope))
  if (matchMode !== 'smart') return unique.slice(0, limit)
  return unique
    .map((result, index) => ({
      result,
      score: scoreResult(result, query, scope) - index * 0.01,
    }))
    .filter((item) => item.score > -80)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.result)
}

function matchesScope(result, scope) {
  const normalizedScope = normalizeScope(scope)
  if (normalizedScope.mode === 'global') return true

  if (normalizedScope.bbox && !isInsideBounds(result, normalizedScope.bbox)) return false
  if (!normalizedScope.countryCode) return true

  const resultCountryCode = String(
    result.raw?.address?.country_code || result.raw?.address?.countryCode || result.raw?.countryCode || '',
  ).toLowerCase()
  if (resultCountryCode) return resultCountryCode === normalizedScope.countryCode.toLowerCase()

  const countryName = normalizeSearchText(normalizedScope.country)
  const countryText = normalizeSearchText([result.address, result.raw?.address?.country].filter(Boolean).join(' '))
  if (countryName && countryText.includes(countryName)) return true

  const bounds = countryBounds(normalizedScope.countryCode)
  return bounds ? isInsideBounds(result, bounds) : false
}

function isInsideBounds(result, bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return true
  const [left, top, right, bottom] = bbox
  return Number.isFinite(result.lat) && Number.isFinite(result.lon)
    && result.lon >= left && result.lon <= right
    && result.lat <= top && result.lat >= bottom
}

function uniqueResults(results) {
  const seen = new Set()
  return (results || [])
    .filter((place) => Number.isFinite(place.lat) && Number.isFinite(place.lon))
    .filter((place) => {
      const key = `${normalizeSearchText(place.name)}|${normalizeSearchText(place.address)}|${place.lat.toFixed(4)}|${place.lon.toFixed(4)}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

function scoreResult(result, query, scope) {
  const normalizedQuery = normalizeSearchText(normalizeCommonPlaceQuery(query))
  const tokens = normalizedQuery.split(' ').filter((token) => token.length >= 2)
  const haystack = normalizeSearchText([
    result.name,
    result.address,
    result.type,
    result.raw?.address?.city,
    result.raw?.address?.town,
    result.raw?.address?.municipality,
    result.raw?.address?.state,
    result.raw?.address?.country,
  ].filter(Boolean).join(' '))
  let score = 0
  if (haystack === normalizedQuery) score += 120
  if (haystack.startsWith(normalizedQuery)) score += 95
  if (haystack.includes(normalizedQuery)) score += 70
  for (const token of tokens) {
    if (haystack.includes(token)) score += token.length >= 4 ? 18 : 8
  }
  const normalizedScope = normalizeScope(scope)
  if (normalizedScope.department && haystack.includes(normalizeSearchText(normalizedScope.department))) score += 25
  if (normalizedScope.country && haystack.includes(normalizeSearchText(normalizedScope.country))) score += 18
  if (!score && tokens.length) score = -100
  return score
}

function normalizeSearchResult(r) {
  const lat = parseFloat(r.lat)
  const lon = parseFloat(r.lon)
  return {
    id: String(r.osm_id ?? r.place_id ?? `${lat},${lon}`),
    name: r.name || (r.display_name?.split(',')[0] ?? 'Sin nombre'),
    address: r.display_name || '',
    lat,
    lon,
    type: r.type ?? r.category ?? 'place',
    raw: r,
  }
}

/**
 * Reverse geocoding: coords → texto.
 */
export async function reverseGeocode({ lat, lon, signal } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error('Coordenadas inválidas para reverse geocoding.')
  }
  const params = new URLSearchParams({
    lat: String(lat),
    lon: String(lon),
    format: 'json',
    addressdetails: '1',
    // zoom 18 = a nivel de edificio/POI. Así Nominatim devuelve un
    // `name` específico (ej: "Maxi Despensa") en vez de solo la calle.
    zoom: '18',
  })
  const res = await scheduleNominatimRequest(
    () =>
      fetch(`${BASE_URL}/reverse?${params}`, {
        method: 'GET',
        headers: defaultHeaders(),
        signal,
      }),
    signal,
  )
  if (!res.ok) {
    throw new Error(`Reverse geocoding (HTTP ${res.status})`)
  }
  const data = await res.json()
  // Tres niveles de "nombre" que devuelve Nominatim:
  //   - name: el POI / negocio concreto (ej: "Maxi Despensa")
  //   - display_name: la dirección completa concatenada
  //   - category / type: qué tipo de cosa es
  const poiName = data?.name || data?.address?.attraction || data?.address?.amenity || ''
  return {
    // Nombre comercial corto (lo que el usuario ve en el mapa)
    shortName: poiName,
    // Dirección completa formateada
    fullAddress: data?.display_name || '',
    // Componentes individuales para búsquedas restringidas
    neighborhood: data?.address?.neighbourhood || data?.address?.suburb || '',
    municipality:
      data?.address?.municipality || data?.address?.city || data?.address?.town || '',
    department:
      data?.address?.state ||
      data?.address?.county ||
      data?.address?.region ||
      data?.address?.province ||
      '',
    country: data?.address?.country || '',
    countryCode: data?.address?.country_code || '',
    category: data?.category || '',
    type: data?.type || '',
    // Mantener compatibilidad con código viejo
    name: poiName || data?.display_name || '',
  }
}

export const _internal = {
  parseCoords,
  buildSearchQueries,
  normalizeCommonPlaceQuery,
  normalizeSearchText,
  stripSearchIntent,
  applyKnownQueryRewrites,
  matchesScope,
  rankAndFilterResults,
  scoreResult,
}

function scheduleNominatimRequest(fn, signal) {
  const run = async () => {
    if (signal?.aborted) throw abortError()
    const waitMs = Math.max(0, MIN_REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt))
    if (waitMs > 0) await delay(waitMs, signal)
    if (signal?.aborted) throw abortError()
    lastRequestAt = Date.now()
    return fn()
  }
  const next = requestQueue.then(run, run)
  requestQueue = next.catch(() => {})
  return next
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms)
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(id)
          reject(abortError())
        },
        { once: true },
      )
    }
  })
}

function abortError() {
  if (typeof DOMException !== 'undefined') return new DOMException('Request aborted', 'AbortError')
  const err = new Error('Request aborted')
  err.name = 'AbortError'
  return err
}
