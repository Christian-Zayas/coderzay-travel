import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { useProactiveNotifier, _internal } from './useProactiveNotifier'
import { useTripStore } from '../store/trip'

// Mock the modules that talk to the network or to native plugins so the
// composable can be exercised deterministically.
vi.mock('../services/fuel', () => ({
  findNearbyFuel: vi.fn(),
}))
vi.mock('../services/tts', () => ({
  ttsService: {
    speak: vi.fn().mockResolvedValue({ success: true, provider: 'native' }),
    stop: vi.fn().mockResolvedValue(undefined),
    isSpeaking: vi.fn().mockResolvedValue(false),
  },
}))
vi.mock('../services/api', () => ({
  apiUrl: (path) => path,
}))
vi.mock('../services/runtime', () => ({
  hasApiProxy: vi.fn().mockResolvedValue(false),
}))

import { findNearbyFuel } from '../services/fuel'
import { ttsService } from '../services/tts'

describe('useProactiveNotifier', () => {
  let trip
  let notifier

  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    trip = useTripStore()
    findNearbyFuel.mockReset()
    ttsService.speak.mockClear()
    ttsService.stop.mockClear()
  })

  afterEach(() => {
    notifier?.stop?.()
    vi.useRealTimers()
  })

  it('no hace nada si no hay viaje activo', async () => {
    notifier = useProactiveNotifier()
    notifier.start()
    await vi.advanceTimersByTimeAsync(_internal.SEARCH_INTERVAL_MS * 2)
    expect(findNearbyFuel).not.toHaveBeenCalled()
  })

  it('busca gasolineras y anuncia las que están dentro de 10 km', async () => {
    findNearbyFuel.mockResolvedValue({
      stations: [
        { id: 's1', name: 'Puma San Miguel', lat: 13.7, lon: -89.2, brand: 'Puma Energy' },
        { id: 's2', name: 'Texaco Usulután', lat: 13.71, lon: -89.21, brand: 'Texaco' },
        { id: 's3', name: 'Lejana', lat: 14.5, lon: -88.0, brand: null },
      ],
    })
    trip.setPosition({ lat: 13.7, lon: -89.2, accuracy: 5, timestamp: Date.now() })
    trip.setRoute({
      origin: { name: 'Inicio', lat: 13.6, lon: -89.3 },
      destination: { name: 'Destino', lat: 13.9, lon: -89.0 },
      route: { distance: 1000, durationSeconds: 600, geometry: { type: 'LineString', coordinates: [[-89.3, 13.6], [-89.0, 13.9]] } },
    })

    notifier = useProactiveNotifier()
    notifier.start()
    await vi.advanceTimersByTimeAsync(0)
    // flushAnnouncements es async: esperamos a que termine
    await vi.advanceTimersByTimeAsync(_internal.SEARCH_INTERVAL_MS)
    await nextTick()

    expect(findNearbyFuel).toHaveBeenCalled()
    // La estación lejana (s3) NO debe ser anunciada porque está > 10 km.
    const called = ttsService.speak.mock.calls.map((c) => c[0]).join(' | ')
    expect(called).toMatch(/Puma San Miguel/)
    expect(called).toMatch(/Texaco Usulután/)
    expect(called).not.toMatch(/Lejana/)
  })

  it('no repite la misma gasolinera dentro del cooldown', async () => {
    findNearbyFuel.mockResolvedValue({
      stations: [
        { id: 's1', name: 'Puma Centro', lat: 13.7001, lon: -89.2001, brand: 'Puma Energy' },
      ],
    })
    trip.setPosition({ lat: 13.7, lon: -89.2, accuracy: 5, timestamp: Date.now() })
    trip.setRoute({
      origin: { name: 'Inicio', lat: 13.6, lon: -89.3 },
      destination: { name: 'Destino', lat: 13.9, lon: -89.0 },
      route: { distance: 1000, durationSeconds: 600, geometry: { type: 'LineString', coordinates: [[-89.3, 13.6], [-89.0, 13.9]] } },
    })

    notifier = useProactiveNotifier()
    notifier.start()
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    const firstCallCount = ttsService.speak.mock.calls.length
    expect(firstCallCount).toBeGreaterThan(0)

    // Simulamos que la posición se mueve muy poco y se vuelve a evaluar
    // antes de que termine el cooldown.
    vi.advanceTimersByTime(_internal.SEARCH_INTERVAL_MS + 1000)
    trip.setPosition({ lat: 13.7002, lon: -89.2002, accuracy: 5, timestamp: Date.now() })
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    // La misma gasolinera no debería volver a anunciarse.
    expect(ttsService.speak.mock.calls.length).toBe(firstCallCount)
  })
})
