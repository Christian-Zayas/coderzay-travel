import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTripStore, _internal } from './trip'

const savedTrip = {
  active: true,
  origin: { name: 'Tu ubicación actual', lat: 13.35, lon: -88.45 },
  destination: { name: 'Hospital de Especialidades', lat: 13.7, lon: -89.2 },
  waypoints: [],
  route: {
    distance: 42600,
    durationSeconds: 2400,
    trafficDelaySeconds: 0,
    geometry: { type: 'LineString', coordinates: [[-88.45, 13.35], [-89.2, 13.7]] },
    legs: [],
    provider: 'osrm',
  },
  alternatives: [],
  startedAt: '2026-09-02T12:00:00.000Z',
  lastPosition: { lat: 13.35, lon: -88.45, timestamp: 1 },
  stops: [],
  accumulatedStopTime: 0,
  pendingStop: null,
  lastRecalculationAt: '2026-09-02T12:01:00.000Z',
}

describe('trip store persistence', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('restaura un viaje activo desde localStorage', () => {
    localStorage.setItem(_internal.ACTIVE_TRIP_STORAGE_KEY, JSON.stringify(savedTrip))
    setActivePinia(createPinia())

    const trip = useTripStore()

    expect(trip.active).toBe(true)
    expect(trip.destination.name).toBe('Hospital de Especialidades')
    expect(trip.route.distance).toBe(42600)
    expect(trip.lastPosition.lat).toBe(13.35)
    expect(trip.isCalculating).toBe(false)
    expect(trip.isTracking).toBe(false)
    expect(trip.isOffRoute).toBe(false)
  })

  it('clear elimina el viaje persistido', () => {
    const trip = useTripStore()
    trip.setRoute({
      origin: savedTrip.origin,
      destination: savedTrip.destination,
      route: savedTrip.route,
    })

    expect(localStorage.getItem(_internal.ACTIVE_TRIP_STORAGE_KEY)).toBeTruthy()

    trip.clear()

    expect(trip.active).toBe(false)
    expect(localStorage.getItem(_internal.ACTIVE_TRIP_STORAGE_KEY)).toBeNull()
  })

  it('conserva la última ubicación al cancelar una ruta y la persiste', () => {
    const trip = useTripStore()
    trip.setPosition(savedTrip.lastPosition)
    trip.setRoute({
      origin: savedTrip.origin,
      destination: savedTrip.destination,
      route: savedTrip.route,
    })

    trip.clear({ preservePosition: true })

    expect(trip.active).toBe(false)
    expect(trip.lastPosition).toEqual(savedTrip.lastPosition)
    // La posición persistida se guarda en localStorage aunque no haya viaje
    // activo, para que un reload de la app mantenga al marker en su lugar.
    const persisted = JSON.parse(localStorage.getItem(_internal.ACTIVE_TRIP_STORAGE_KEY))
    expect(persisted?.lastPosition).toEqual(savedTrip.lastPosition)
    expect(persisted?.active).toBe(false)
  })
})
