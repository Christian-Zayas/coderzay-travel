import { onBeforeUnmount, ref } from 'vue'
import { useTripStore } from '../store/trip'
import { haversineMeters, pointToSegmentMeters } from '../utils/geo'
import { Geolocation } from '@capacitor/geolocation'
import {
  locationPermissionMessage,
  requestLocationPermission,
  usesNativeGeolocation,
} from './locationPermission'

/**
 * Composable de geolocalización.
 *
 * Reglas:
 *  - El tracking arranca al montar la app (no requiere viaje activo) para
 *    mantener el marker en tiempo real aunque no haya ruta en curso.
 *  - En iOS nativo se usa distanceFilter=3 (metros) y maximumAge=2000 (ms):
 *    el callback se dispara cuando el usuario se movió 3m o pasaron 2s, lo
 *    que pase primero. Modo 'fluido' — gasta más batería pero el marker se
 *    siente en tiempo real.
 *  - En cada update, además de guardar la posición, evalúa si está fuera
 *    de la polyline de la ruta (para que la FASE 6 dispare el recálculo).
 *  - Al llegar al destino, conserva la última posición (preservePosition)
 *    para que el marker siga al usuario después de completar el viaje.
 *
 * Detección de desvío: para mantenerlo barato, usamos la distancia mínima
 * del punto a la polyline. Si supera DEV_THRESHOLD_METERS, se marca offRoute.
 * NO recalcula acá: eso es responsabilidad de la FASE 6.
 */
const DEV_THRESHOLD_METERS = 75
const ARRIVAL_THRESHOLD_METERS = 70
const TRACKING_DISTANCE_FILTER_METERS = 3
const TRACKING_MAXIMUM_AGE_MS = 2000

export function useLocation() {
  const trip = useTripStore()

  const error = ref('')
  const isWatching = ref(false)
  let watchId = null

  async function startLocationTracking() {
    if (isWatching.value) return
    isWatching.value = true
    trip.setTracking(true)
    error.value = ''
    try {
      await requestLocationPermission()
      if (usesNativeGeolocation()) {
        watchId = await Geolocation.watchPosition(
          {
            enableHighAccuracy: true,
            maximumAge: TRACKING_MAXIMUM_AGE_MS,
            timeout: 30000,
            distanceFilter: TRACKING_DISTANCE_FILTER_METERS,
          },
          (pos, err) => handleWatchResult(pos, err),
        )
      } else {
        if (typeof navigator === 'undefined' || !navigator.geolocation) throw new Error('Tu navegador no soporta geolocalización.')
        watchId = navigator.geolocation.watchPosition(
          (pos) => handlePosition(pos),
          (err) => handleWatchResult(null, err),
          {
            enableHighAccuracy: true,
            maximumAge: TRACKING_MAXIMUM_AGE_MS,
            timeout: 30000,
          },
        )
      }
    } catch (err) {
      handleWatchResult(null, err)
    }
  }

  function stopLocationTracking() {
    if (watchId !== null) {
      if (usesNativeGeolocation()) Geolocation.clearWatch({ id: watchId })
      else if (typeof navigator !== 'undefined' && navigator.geolocation) navigator.geolocation.clearWatch(watchId)
    }
    watchId = null
    isWatching.value = false
    trip.setTracking(false)
    // No limpiamos lastPosition: el último punto conocido puede ser útil
    // para que CoderZay diga "estabas en X" al usuario.
  }

  function handleWatchResult(pos, err) {
    if (pos) {
      handlePosition(pos)
      return
    }
    error.value = locationPermissionMessage(err)
    isWatching.value = false
    trip.setTracking(false)
  }

  function handlePosition(pos) {
    // Si el usuario arrastró manualmente el marker, ignoramos las updates
    // de GPS hasta que libere la posición manual (botón "volver a mi GPS").
    if (trip.isPositionManual) return
    const { latitude, longitude, accuracy, speed, heading } = pos.coords
    const point = {
      lat: latitude,
      lon: longitude,
      accuracy,
      speed: speed ?? null,
      heading: heading ?? null,
      timestamp: pos.timestamp,
    }
    trip.setPosition(point)

    if (hasArrived(point)) {
      // Conservamos la última posición para que el marker siga al usuario
      // después de completar el viaje (no quede pegado en el destino).
      trip.clear({ preservePosition: true })
      return
    }

    if (!trip.route?.geometry) return
    const off = isOffRoute(point, trip.route.geometry)
    trip.setOffRoute(off)
  }

  function hasArrived(point) {
    if (!trip.active || !trip.destination) return false
    const destination = trip.destination
    if (typeof destination.lat !== 'number' || typeof destination.lon !== 'number') return false
    return haversineMeters(point.lat, point.lon, destination.lat, destination.lon) <= ARRIVAL_THRESHOLD_METERS
  }

  /**
   * Distancia mínima (en metros) entre un punto y una polyline [lon, lat][].
   * Aproximación equirectangular local contra segmentos: suficiente para
   * detección de desvío sin depender de librerías de geometría.
   */
  function isOffRoute(point, geometry) {
    const coords = geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) return false
    let minMeters = Infinity
    for (let i = 0; i < coords.length - 1; i += 1) {
      const [lon1, lat1] = coords[i]
      const [lon2, lat2] = coords[i + 1]
      const d = pointToSegmentMeters(point, { lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 })
      if (d < minMeters) minMeters = d
    }
    return minMeters > DEV_THRESHOLD_METERS
  }

  onBeforeUnmount(() => {
    stopLocationTracking()
  })

  return {
    error,
    isWatching,
    startLocationTracking,
    stopLocationTracking,
  }
}

export const _internal = {
  ARRIVAL_THRESHOLD_METERS,
}
