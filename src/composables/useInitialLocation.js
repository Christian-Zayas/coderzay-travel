import { ref } from 'vue'
import { useTripStore } from '../store/trip'
import { getContextualPosition, locationPermissionMessage } from './locationPermission'

/**
 * Composable de geolocalización puntual, solicitada por una acción explícita.
 *
 * A diferencia de `useLocation.js` (que solo corre durante un viaje activo
 * para respetar la privacidad), este composable obtiene la posición UNA vez,
 * sin watchPosition, cuando el usuario pulsa un control de ubicación. Sirve para:
 *   - Centrar el mapa en la ubicación real del usuario al abrir la app.
 *   - Crear el marker del carro en su posición real desde el inicio.
 *   - Si el permiso es denegado, no romper nada: el mapa queda en CDMX
 *     y el carro no aparece (el usuario puede iniciar un viaje simulado
 *     desde el header).
 *
 * No escribe en `trip.setTracking` (no estamos en modo viaje), pero sí
 * llama a `trip.setPosition` con `accuracy` y `heading` si están.
 */
export function useInitialLocation() {
  const trip = useTripStore()
  const status = ref('idle') // 'idle' | 'requesting' | 'ok' | 'denied' | 'unavailable'
  const errorMessage = ref('')

  function requestInitialPosition() {
    status.value = 'requesting'
    errorMessage.value = ''

    return getContextualPosition({ enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 })
      .then((pos) => {
        const { latitude, longitude, accuracy, heading } = pos.coords
        trip.setPosition({
          lat: latitude,
          lon: longitude,
          accuracy: accuracy ?? null,
          speed: null,
          heading: heading ?? null,
          timestamp: pos.timestamp,
        })
        status.value = 'ok'
      })
      .catch((err) => {
        status.value = err.code === 1 ? 'denied' : 'unavailable'
        errorMessage.value = locationPermissionMessage(err)
      })
  }

  return {
    status,
    errorMessage,
    requestInitialPosition,
  }
}
