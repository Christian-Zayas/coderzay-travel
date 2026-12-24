import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTrip } from './useTrip'
import { useTripStore } from '../store/trip'

const getRoute = vi.fn()

vi.mock('../services/routing', () => ({
  getRoute: (...args) => getRoute(...args),
}))

vi.mock('../services/geocoding', () => ({
  searchPlace: vi.fn(async (query) => [
    { name: query, lat: 13.7, lon: -89.2 },
  ]),
  reverseGeocode: vi.fn(),
  _internal: { parseCoords: vi.fn(() => null) },
}))

describe('useTrip', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    getRoute.mockReset()
    getRoute.mockResolvedValue({
      distance: 1000,
      durationSeconds: 600,
      geometry: { type: 'LineString', coordinates: [[-89.2, 13.7], [-89.3, 13.8]] },
      legs: [],
    })
  })

  it('cambia destino usando el origen con coordenadas existentes', async () => {
    const tripStore = useTripStore()
    tripStore.setRoute({
      origin: { name: 'Tu ubicación actual', lat: 13.7, lon: -89.2 },
      destination: { name: 'Destino A', lat: 13.8, lon: -89.3 },
      route: { distance: 1000, durationSeconds: 600, geometry: { coordinates: [[-89.2, 13.7], [-89.3, 13.8]] } },
    })

    const result = await useTrip().changeDestination({ to: 'Destino B' })

    expect(result.ok).toBe(true)
    expect(getRoute).toHaveBeenLastCalledWith({
      origin: { lat: 13.7, lon: -89.2 },
      destination: { lat: 13.7, lon: -89.2 },
      waypoints: [],
    })
  })
})
