import { beforeEach, describe, expect, it, vi } from 'vitest'

const { hasApiProxy } = vi.hoisted(() => ({ hasApiProxy: vi.fn(async () => true) }))

vi.mock('./runtime', () => ({ hasApiProxy }))
vi.mock('./api', () => ({ apiUrl: (path) => path }))

import { findNearbyFuel } from './fuel'

describe('findNearbyFuel', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    hasApiProxy.mockResolvedValue(true)
  })

  it('envía la ubicación actual al endpoint privado', async () => {
    const stations = [{ id: 'uno-1', name: 'UNO', lat: 13.7, lon: -89.2 }]
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: vi.fn(async () => ({ ok: true, stations, preferredBrandsFound: true, radiusKm: 10 })),
    })
    const result = await findNearbyFuel({ lat: 13.7, lon: -89.2 })
    expect(fetch).toHaveBeenCalledWith('/api/navigation/fuel?lat=13.7&lon=-89.2', { signal: undefined })
    expect(result.stations).toEqual(stations)
  })

  it('requiere una posición válida', async () => {
    await expect(findNearbyFuel({ lat: null, lon: -89.2 })).rejects.toThrow('ubicación actual')
  })
})
