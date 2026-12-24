import { env } from '../config/env'

/**
 * Composable para buscar info de un lugar usando OpenStreetMap (Overpass API).
 *
 * Overpass es la API de consulta de OSM. Totalmente gratis, sin keys, sin
 * rate limit estricto (recomiendan máximo ~2 requests/segundo).
 *
 * Devuelve: { phone, email, website, opening_hours, facebook, instagram,
 *             twitter, wikidata, category, description }
 *
 * Datos de OSM:
 *  - tel / contact:phone       → teléfono
 *  - contact:email / email     → email
 *  - website / contact:website → sitio web
 *  - opening_hours             → horarios
 *  - contact:facebook / facebook → Facebook
 *  - contact:instagram / instagram → Instagram
 *  - contact:twitter / twitter → Twitter
 *  - brand:wikidata / wikidata → ID Wikidata (para más info)
 *  - name                      → nombre oficial
 *  - addr:street, addr:city    → dirección desglosada
 *
 * Documentación: https://wiki.openstreetmap.org/wiki/Overpass_API
 */

const OVERPASS_ENDPOINTS = [
  env.overpassEndpoint,
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.openstreetmap.ru/api/interpreter',
].filter(Boolean)

/**
 * Construye la query Overpass para buscar un lugar por nombre en un radio.
 *
 * Dos estrategias combinadas (unión OR):
 *  1. Lugares con tag `name` similar al buscado (negocios con nombre propio).
 *  2. Si la primera falla, lugares con `addr:street` similar (calles).
 *
 * Sin recursividad ni `out skel` para mantener la query barata y evitar
 * el timeout del servidor público.
 */
function buildQuery({ name, lat, lon, radiusM = 5000, nearOnly = false }) {
  const safeName = name?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Si nearOnly, no filtramos por nombre — devolvemos cualquier POI cercano.
  const nameFilter = nearOnly || !safeName
    ? ''
    : `
  node["name"~"${safeName}", i](around:${radiusM},${lat},${lon});
  way["name"~"${safeName}", i](around:${radiusM},${lat},${lon});
  node["addr:street"~"${safeName}", i](around:${radiusM},${lat},${lon});
  way["addr:street"~"${safeName}", i](around:${radiusM},${lat},${lon});`
  // Cerca: cualquier nodo/way con nombre, dentro del radio chico.
  return `
[out:json][timeout:30];
(
${nameFilter || `
  node(around:${radiusM},${lat},${lon})["name"];
  way(around:${radiusM},${lat},${lon})["name"];
`}
);
out tags center;
`.trim()
}

/**
 * Convierte los tags de un elemento OSM al formato común de CoderZay.
 */
function mapOsmElement(el) {
  if (!el || !el.tags) return null
  const t = el.tags
  // Para "way" y "relation", el centro no viene en `lat`/`lon` directamente,
  // sino en `center` después del out center. Acá lo manejamos.
  const lat = el.lat ?? el.center?.lat
  const lon = el.lon ?? el.center?.lon
  if (!lat || !lon) return null

  // Categoría: del tag más específico.
  const category = t.amenity || t.shop || t.office || t.craft || t.tourism || t.leisure || null

  // Dirección.
  const addressParts = [
    t['addr:housenumber'],
    t['addr:street'],
    t['addr:suburb'],
    t['addr:city'] || t['addr:town'] || t['addr:village'],
  ].filter(Boolean)
  const address = addressParts.length ? addressParts.join(', ') : null

  return {
    phone: t.phone || t['contact:phone'] || null,
    email: t.email || t['contact:email'] || null,
    whatsapp: null, // OSM no suele tener este campo
    website: t.website || t['contact:website'] || null,
    instagram: t['contact:instagram'] || t.instagram || null,
    facebook: t['contact:facebook'] || t.facebook || null,
    twitter: t['contact:twitter'] || t.twitter || null,
    tiktok: t['contact:tiktok'] || t.tiktok || null,
    youtube: t['contact:youtube'] || t.youtube || null,
    hours: t.opening_hours || null,
    price_range: null, // OSM no tiene price estándar
    rating: null, // OSM no tiene ratings
    category,
    description: address, // usamos la dirección formateada como "descripción"
  }
}

export function useOverpass() {
  /**
   * @param {{ name: string, lat: number, lon: number }} place
   * @returns {Promise<{ ok: boolean, data?: object, error?: string, source?: string }>}
   */
  async function fetchPlaceInfo(place) {
    // Primer intento: buscar por nombre (y por calle como addr:street).
    let result = await runOverpassQuery({
      name: place.name,
      lat: place.lat,
      lon: place.lon,
      radiusM: 5000,
    })
    if (result.ok) return result

    // Segundo intento: el usuario clickeó en una calle, no en un POI.
    // Buscar el POI más cercano al punto en un radio chico.
    console.log('[Overpass] sin resultados por nombre, buscando POIs cercanos al punto...')
    const fallbackResult = await runOverpassQuery({
      name: null,
      lat: place.lat,
      lon: place.lon,
      radiusM: 100,
      nearOnly: true,
    })
    if (fallbackResult.ok) {
      return {
        ...fallbackResult,
        note: 'No se encontró el lugar exacto; se muestra el POI más cercano al punto.',
      }
    }
    return result
  }

  /**
   * Ejecuta una query Overpass. Si `nearOnly` es true, ignora el nombre
   * y devuelve los nodos/ways más cercanos al punto dentro del radio.
   */
  async function runOverpassQuery({ name, lat, lon, radiusM = 5000, nearOnly = false }) {
    const query = buildQuery({ name, lat, lon, radiusM, nearOnly })
    console.log('[overpass] iniciando', { name, lat, lon, radiusM, nearOnly })

    let lastError = null
    for (const endpoint of OVERPASS_ENDPOINTS) {
      const t0 = performance.now()
      try {
        console.log('[overpass] → POST', endpoint)
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query),
        })
        const elapsed = Math.round(performance.now() - t0)
        if (!res.ok) {
          console.log('[overpass] ←', res.status, `${elapsed}ms`)
          lastError = new Error(`Overpass ${endpoint} → HTTP ${res.status}`)
          continue
        }
        const data = await res.json()
        const elements = data?.elements || []
        console.log('[overpass] ←', res.status, `${elapsed}ms`, { elements: elements.length })
        if (!elements.length) continue
        const scored = elements
          .map(mapOsmElement)
          .filter(Boolean)
          .map((mapped, idx) => ({
            ...mapped,
            _score: Object.values(mapped).filter((v) => v != null && v !== '').length,
            _idx: idx,
          }))
          .sort((a, b) => b._score - a._score)
        if (!scored.length) continue
        const top = scored[0]
        delete top._score
        delete top._idx
        return { ok: true, data: top, source: 'overpass' }
      } catch (err) {
        const elapsed = Math.round(performance.now() - t0)
        console.log('[overpass] ✖', `${elapsed}ms`, err?.message || err)
        lastError = err
        continue
      }
    }
    return {
      ok: false,
      error: `Overpass no encontró resultados${name ? ` para "${name}"` : ''} en un radio de ${radiusM}m. Último error: ${lastError?.message || 'desconocido'}`,
      source: 'overpass',
    }
  }

  return { fetchPlaceInfo }
}
