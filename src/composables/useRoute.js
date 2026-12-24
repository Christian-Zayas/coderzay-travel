import { useTripStore } from '../store/trip'
import { searchPlace, reverseGeocode as nominatimReverse, _internal } from '../services/geocoding'
import { getRoute as osrmGetRoute } from '../services/routing'

/**
 * Composable que orquesta el flujo: texto/coord → Nominatim → OSRM → ruta.
 *
 * Antes usaba TomTom Orbis (search + routing). Ahora usa:
 *   - Nominatim (OpenStreetMap) para search + reverse geocoding
 *   - OSRM (OpenStreetMap) para routing
 *
 * Cero claves, ambos gratis.
 */
export function useRoute() {
  const trip = useTripStore()

  /**
   * Resuelve un nombre a coordenadas.
   * Devuelve { id, name, address, lat, lon, type } o null.
   */
  async function resolvePlace(query, { biasLat, biasLon } = {}) {
    const results = await searchPlace(query, { biasLat, biasLon })
    return results[0] ?? null
  }

  /**
   * Resuelve un free text u objeto {name, lat, lon} a coordenadas.
   * Acepta:
   *  - coordenadas explícitas: "19.4326, -99.1332"
   *  - nombre de lugar
   *  - objeto directo con { name, lat, lon } (GPS actual)
   */
  async function resolveOrigin(input) {
    if (input && typeof input === 'object' && typeof input.lat === 'number') {
      return {
        name: input.name || 'Origen actual',
        lat: input.lat,
        lon: input.lon,
      }
    }
    if (typeof input === 'string') {
      const coords = _internal.parseCoords(input)
      if (coords) return { name: 'Origen actual', lat: coords.lat, lon: coords.lon }
    }
    return resolvePlace(input)
  }

  /**
   * Planifica una ruta. Acepta texto libre o coords en from/to.
   * Origen puede ser null/undefined → fallback a CDMX para no romper tests.
   */
  async function planRoute({ from, to, waypoints = [] } = {}) {
    if (!to) throw new Error('Falta el destino (to).')

    // Resolver origen
    let origin = null
    if (from) {
      origin = await resolveOrigin(from)
      if (!origin) {
        throw new Error(`No pude encontrar el origen "${from}".`)
      }
    } else {
      // Sin origen: fallback CDMX hasta que llegue la FASE 5 (GPS).
      origin = { name: 'Ciudad de México (origen por defecto)', lat: 19.4326, lon: -99.1332 }
    }

    // Resolver destino
    const destination = await resolveOrigin(to)
    if (!destination) {
      throw new Error(`No pude encontrar el destino "${to}".`)
    }

    // Calcular ruta con OSRM
    const route = await osrmGetRoute({
      origin: { lat: origin.lat, lon: origin.lon },
      destination: { lat: destination.lat, lon: destination.lon },
      waypoints,
    })

    trip.setRoute({
      origin,
      destination,
      waypoints,
      route,
      alternatives: route.alternatives || [],
    })
    return { origin, destination, route }
  }

  /**
   * Reverse geocoding: coords → texto. Útil para FASE 7 (paradas).
   */
  async function reverseGeocodeCoords({ lat, lon }) {
    return nominatimReverse({ lat, lon })
  }

  return {
    resolvePlace,
    resolveOrigin,
    planRoute,
    reverseGeocodeCoords,
  }
}
