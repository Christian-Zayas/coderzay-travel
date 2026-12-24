import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useInitialLocation } from './useInitialLocation'

describe('useInitialLocation', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => vi.unstubAllGlobals())

  it('no solicita ubicación al crear el composable', () => {
    const getCurrentPosition = vi.fn()
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } })

    useInitialLocation()

    expect(getCurrentPosition).not.toHaveBeenCalled()
  })

  it('muestra una indicación para Ajustes si la solicitud contextual se deniega', async () => {
    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: vi.fn((_success, failure) => failure({ code: 1, message: 'denied' })),
      },
    })
    const location = useInitialLocation()

    await location.requestInitialPosition()

    expect(location.status.value).toBe('denied')
    expect(location.errorMessage.value).toContain('Ajustes')
  })
})
