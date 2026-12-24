import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useLocation, _internal } from './useLocation'
import { useTripStore } from '../store/trip'
import { _internal as tripInternal } from '../store/trip'

describe('useLocation', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('cancela el viaje automaticamente cuando llega al destino y conserva la posición', async () => {
    let positionCallback = null
    vi.stubGlobal('navigator', {
      geolocation: {
        watchPosition: vi.fn((success) => {
          positionCallback = success
          return 7
        }),
        clearWatch: vi.fn(),
      },
    })

    const trip = useTripStore()
    trip.setRoute({
      origin: { name: 'Origen', lat: 13, lon: -89 },
      destination: { name: 'Destino', lat: 13.0001, lon: -89.0001 },
      route: {
        distance: 100,
        durationSeconds: 60,
        geometry: { type: 'LineString', coordinates: [[-89, 13], [-89.0001, 13.0001]] },
      },
    })

    expect(localStorage.getItem(tripInternal.ACTIVE_TRIP_STORAGE_KEY)).toBeTruthy()

    const location = useLocation()
    await location.startLocationTracking()
    positionCallback({
      coords: {
        latitude: 13.0001,
        longitude: -89.0001,
        accuracy: 10,
        speed: 0,
        heading: 0,
      },
      timestamp: Date.now(),
    })

    expect(_internal.ARRIVAL_THRESHOLD_METERS).toBe(70)
    expect(trip.active).toBe(false)
    // El viaje se cierra, pero la última posición queda persistida para que
    // el marker siga al usuario en lugar de quedarse pegado en el destino.
    expect(trip.lastPosition).toEqual(
      expect.objectContaining({ lat: 13.0001, lon: -89.0001 }),
    )
    const persisted = JSON.parse(localStorage.getItem(tripInternal.ACTIVE_TRIP_STORAGE_KEY))
    expect(persisted?.lastPosition).toEqual(
      expect.objectContaining({ lat: 13.0001, lon: -89.0001 }),
    )
    expect(persisted?.active).toBe(false)
  })

  it('explica cómo reactivar la ubicación si iOS la deniega', async () => {
    let errorCallback = null
    vi.stubGlobal('navigator', {
      geolocation: {
        watchPosition: vi.fn((_success, failure) => {
          errorCallback = failure
          return 9
        }),
        clearWatch: vi.fn(),
      },
    })
    const trip = useTripStore()
    trip.setRoute({
      origin: { name: 'Origen', lat: 13, lon: -89 },
      destination: { name: 'Destino', lat: 13.1, lon: -89.1 },
      route: { distance: 100, durationSeconds: 60, geometry: { coordinates: [[-89, 13], [-89.1, 13.1]] } },
    })
    const location = useLocation()

    await location.startLocationTracking()
    errorCallback({ code: 1, message: 'Permission denied' })

    expect(location.isWatching.value).toBe(false)
    expect(location.error.value).toContain('Ajustes')
  })
})
