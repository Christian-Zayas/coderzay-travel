import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../services/savedMapMarkers', () => ({
  SAVED_MARKER_CATEGORIES: ['home', 'work', 'school', 'child_home', 'tourist_1', 'tourist_2', 'custom'],
  SAVED_MARKER_ICONS: ['★', '⌂', '●', '✦', '♥', '⚑', '✎', '⛺'],
}))

const reverseGeocode = vi.fn()
const searchPlace = vi.fn()
vi.mock('../services/geocoding', () => ({
  reverseGeocode: (...args) => reverseGeocode(...args),
  searchPlace: (...args) => searchPlace(...args),
}))

import SavedMarkerEditor from './SavedMarkerEditor.vue'

describe('SavedMarkerEditor', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    reverseGeocode.mockReset()
    searchPlace.mockReset()
  })

  it('hace reverse geocoding al montar cuando hay lat/lon pero no dirección', async () => {
    reverseGeocode.mockResolvedValue({
      shortName: 'Maxi Despensa',
      fullAddress: 'Maxi Despensa, Carretera del Litoral, San Miguel',
      municipality: 'San Miguel',
    })
    mount(SavedMarkerEditor, {
      props: {
        marker: { name: '', lat: 13.7, lon: -89.2, address: '', category: 'home', icon: '⌂' },
      },
    })
    await flushPromises()
    expect(reverseGeocode).toHaveBeenCalledWith(
      expect.objectContaining({ lat: 13.7, lon: -89.2 }),
    )
  })

  it('no hace reverse geocoding si la dirección ya viene cargada', async () => {
    mount(SavedMarkerEditor, {
      props: {
        marker: { name: 'Casa', lat: 13.7, lon: -89.2, address: 'Calle 123', category: 'home', icon: '⌂' },
      },
    })
    await flushPromises()
    expect(reverseGeocode).not.toHaveBeenCalled()
  })

  it('rellena dirección y nombre sugeridos cuando el reverse geocoding responde', async () => {
    reverseGeocode.mockResolvedValue({
      shortName: 'Maxi Despensa',
      fullAddress: 'Maxi Despensa, Carretera del Litoral, San Miguel',
    })
    const wrapper = mount(SavedMarkerEditor, {
      props: { marker: { name: '', lat: 13.7, lon: -89.2, address: '', category: 'home', icon: '⌂' } },
    })
    await flushPromises()
    const inputs = wrapper.findAll('input')
    const addressInput = inputs.find((i) => i.attributes('placeholder')?.includes('Calle Principal'))
    expect(addressInput.element.value).toBe('Maxi Despensa, Carretera del Litoral, San Miguel')
    const nameInput = inputs.find((i) => i.attributes('placeholder') === 'Mi casa')
    expect(nameInput.element.value).toBe('Maxi Despensa')
  })

  it('emite "save" con el draft cuando se hace submit', async () => {
    const wrapper = mount(SavedMarkerEditor, {
      props: { marker: { name: 'Casa', lat: 13.7, lon: -89.2, address: 'Calle 123', category: 'home', icon: '⌂' } },
    })
    await flushPromises()
    const form = wrapper.find('form')
    await form.trigger('submit.prevent')
    const events = wrapper.emitted('save')
    expect(events).toHaveLength(1)
    expect(events[0][0]).toMatchObject({ name: 'Casa', lat: 13.7, lon: -89.2, category: 'home' })
  })

  it('no emite "save" si no hay coordenadas', async () => {
    const wrapper = mount(SavedMarkerEditor, {
      props: { marker: { name: 'Casa', lat: null, lon: null, address: '', category: 'home', icon: '⌂' } },
    })
    await flushPromises()
    const form = wrapper.find('form')
    await form.trigger('submit.prevent')
    const events = wrapper.emitted('save')
    expect(events).toBeUndefined()
  })

  it('emite "close" cuando se hace click en el botón de cerrar', async () => {
    const wrapper = mount(SavedMarkerEditor, {
      props: { marker: { name: 'Casa', lat: 13.7, lon: -89.2, address: 'x', category: 'home', icon: '⌂' } },
    })
    const closeBtn = wrapper.find('button.close-btn')
    await closeBtn.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
