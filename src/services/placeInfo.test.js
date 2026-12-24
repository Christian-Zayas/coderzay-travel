import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./runtime', () => ({ hasApiProxy: vi.fn() }))

import { hasApiProxy } from './runtime'
import { fetchBackendPlaceInfo } from './placeInfo'

describe('fetchBackendPlaceInfo', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('does not call a provider when the private backend is unavailable', async () => {
    hasApiProxy.mockResolvedValue(false)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    await expect(
      fetchBackendPlaceInfo({ provider: 'foursquare', place: { name: 'Museo', lat: 1, lon: 2 } }),
    ).resolves.toBeNull()

    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('uses only the internal endpoint and does not send credentials', async () => {
    hasApiProxy.mockResolvedValue(true)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, data: { phone: null } }), { status: 200 }),
    )

    await fetchBackendPlaceInfo({ provider: 'foursquare', place: { name: 'Museo', lat: 1, lon: 2 } })

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/place-info',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    expect(fetchSpy.mock.calls[0][1].headers.Authorization).toBeUndefined()
  })
})
