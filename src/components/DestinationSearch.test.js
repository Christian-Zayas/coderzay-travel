import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import DestinationSearch from './DestinationSearch.vue'
import { searchPlace } from '../services/geocoding'
import { useTrip } from '../composables/useTrip'

vi.mock('../services/geocoding', () => ({
  searchPlace: vi.fn(async () => [
    {
      id: 'superselectos-usulutan',
      name: 'Super Selectos',
      address: 'Usulután, El Salvador',
      lat: 13.35,
      lon: -88.45,
      type: 'supermarket',
    },
  ]),
}))

vi.mock('../composables/useTrip', () => ({
  useTrip: vi.fn(() => ({
    startTrip: vi.fn(async () => ({ ok: true })),
    changeDestination: vi.fn(async () => ({ ok: true })),
  })),
}))

describe('DestinationSearch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('busca sugerencias desde lenguaje natural con alcance e inicia ruta al seleccionar', async () => {
    const tripTools = {
      startTrip: vi.fn(async () => ({ ok: true })),
      changeDestination: vi.fn(async () => ({ ok: true })),
    }
    useTrip.mockReturnValue(tripTools)

    const wrapper = mount(DestinationSearch, {
      props: {
        open: true,
        searchScope: {
          mode: 'department',
          department: 'Usulután',
          country: 'El Salvador',
          countryCode: 'sv',
        },
      },
      global: { plugins: [createPinia()] },
    })

    await wrapper.find('input').setValue('voy para Superselecto')
    await new Promise((resolve) => setTimeout(resolve, 320))
    await wrapper.vm.$nextTick()

    expect(searchPlace).toHaveBeenCalledWith(
      'Superselecto',
      expect.objectContaining({
        limit: 7,
        matchMode: 'smart',
        scope: expect.objectContaining({ department: 'Usulután' }),
      }),
    )
    expect(wrapper.text()).toContain('Super Selectos')

    await wrapper.find('.suggestion-row').trigger('mousedown')

    expect(tripTools.startTrip).toHaveBeenCalledWith({
      to: expect.objectContaining({
        name: 'Super Selectos',
        lat: 13.35,
        lon: -88.45,
      }),
    })
    expect(wrapper.emitted('started')).toHaveLength(1)
  })

  it('ofrece buscar globalmente si el alcance actual no devuelve resultados', async () => {
    searchPlace
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'decameron-salinitas',
          name: 'Royal Decameron Salinitas',
          address: 'Sonsonate, El Salvador',
          lat: 13.53,
          lon: -89.81,
          type: 'hotel',
        },
      ])

    const wrapper = mount(DestinationSearch, {
      props: {
        open: true,
        searchScope: { mode: 'department', department: 'Usulután', country: 'El Salvador', countryCode: 'sv' },
      },
      global: { plugins: [createPinia()] },
    })

    await wrapper.find('input').setValue('Royal decamero')
    await new Promise((resolve) => setTimeout(resolve, 320))
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('Buscar globalmente')

    await wrapper.find('.search-error button').trigger('click')
    await wrapper.vm.$nextTick()

    expect(searchPlace).toHaveBeenLastCalledWith(
      'Royal decamero',
      expect.objectContaining({
        matchMode: 'smart',
        scope: { mode: 'global' },
      }),
    )
    expect(wrapper.text()).toContain('Royal Decameron Salinitas')
  })
})
