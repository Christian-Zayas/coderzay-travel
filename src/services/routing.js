import { env } from '../config/env'
import { calculateNavigationRoute } from './navigation'

// Servicio de routing usando OSRM (OpenStreetMap).
//
// OSRM es el motor de ruteo open source mantenido por FOSSGIS.
// Endpoint público demo: router.project-osrm.org (rate-limited, solo para dev).
// Para producción conviene levantar un servidor propio o usar un provider
// comercial (Mapbox Directions, GraphHopper, etc.).
//
// Documentación: http://project-osrm.org/docs/v5.24.0/api/#route-service

const BASE_URL = env.osrmBaseUrl

/**
 * Calcula una ruta entre origen y destino.
 *
 * Devuelve:
 *   {
 *     distance: metros,
 *     durationSeconds: segundos (sin tráfico; OSRM no da tráfico en vivo),
 *     geometry: GeoJSON LineString { type, coordinates: [[lon, lat], ...] }
 *               (compatible con lo que ya consume useTripMap / drawRoute),
 *     legs: []
 *   }
 */
export async function getRoute({ origin, destination, waypoints = [], signal } = {}) {
  if (!origin || !destination) {
    throw new Error('Faltan origen o destino.')
  }

  const navigationResult = await calculateNavigationRoute({ origin, destination, waypoints, signal })
  if (navigationResult?.route) {
    return {
      ...navigationResult.route,
      alternatives: navigationResult.alternatives || [],
      decision: navigationResult.decision || null,
      provider: navigationResult.provider || navigationResult.route.provider,
      note: navigationResult.note || '',
    }
  }

  const allCoords = [origin, ...waypoints, destination]
  // OSRM espera "lon,lat;lon,lat;..."
  const coordsParam = allCoords.map((p) => `${p.lon},${p.lat}`).join(';')

  const params = new URLSearchParams({
    overview: 'full', // queremos la geometría completa
    geometries: 'geojson',
    steps: 'false',
  })

  const res = await fetch(`${BASE_URL}/route/v1/driving/${coordsParam}?${params}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!res.ok) {
    throw new Error(`Cálculo de ruta (HTTP ${res.status})`)
  }
  const data = await res.json()
  if (data?.code !== 'Ok' || !data?.routes?.[0]) {
    throw new Error(`OSRM no devolvió ruta: ${data?.code || 'sin código'}`)
  }

  const route = data.routes[0]
  return {
    distance: route.distance ?? 0, // metros
    durationSeconds: route.duration ?? 0, // segundos
    trafficDelaySeconds: 0,
    geometry: route.geometry ?? null, // GeoJSON LineString
    legs: route.legs ?? [],
    provider: 'osrm',
    incidents: [],
    alternatives: [],
  }
}
