import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import QuickPlaces from './QuickPlaces.vue'

vi.mock('../services/savedMapMarkers', () => ({
  QUICK_PLACE_SLOTS: [
    { id: 'home', category: 'home', name: 'Casa', icon: '⌂' },
    { id: 'work', category: 'work', name: 'Trabajo', icon: '✎' },
    { id: 'tourist_1', category: 'tourist_1', name: 'Turístico 1', icon: '⛺' },
  ],
  saveMapMarker: vi.fn(),
  deleteSavedMapMarker: vi.fn(),
  listSavedMapMarkers: vi.fn(() => []),
}))

import { deleteSavedMapMarker } from '../services/savedMapMarkers'

describe('QuickPlaces', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  it('renderiza una tarjeta por cada slot predefinido', () => {
    const wrapper = mount(QuickPlaces, {
      props: { savedMarkers: [], lastPosition: null },
    })
    const cards = wrapper.findAll('.quick-place-card')
    expect(cards).toHaveLength(3)
    expect(cards[0].text()).toContain('Casa')
    expect(cards[1].text()).toContain('Trabajo')
    expect(cards[2].text()).toContain('Turístico 1')
  })

  it('marca una tarjeta como "filled" cuando hay un marker guardado con esa categoría', () => {
    const wrapper = mount(QuickPlaces, {
      props: {
        savedMarkers: [
          { id: 'm1', name: 'Casa de Cristian', category: 'home', address: 'Calle 123', lat: 13.7, lon: -89.2, icon: '⌂' },
        ],
        lastPosition: { lat: 13.7, lon: -89.2 },
      },
    })
    const homeCard = wrapper.findAll('.quick-place-card')[0]
    expect(homeCard.classes()).toContain('filled')
    expect(homeCard.text()).toContain('Casa de Cristian')
    expect(homeCard.text()).toContain('Calle 123')
  })

  it('emite "create" con la posición actual cuando se hace click en "Guardar aquí"', async () => {
    const wrapper = mount(QuickPlaces, {
      props: {
        savedMarkers: [],
        lastPosition: { lat: 13.7, lon: -89.2 },
      },
    })
    const createBtn = wrapper.findAll('button').find((b) => b.text() === 'Guardar aquí')
    expect(createBtn).toBeTruthy()
    await createBtn.trigger('click')
    const events = wrapper.emitted('create')
    expect(events).toHaveLength(1)
    expect(events[0][0]).toMatchObject({
      slot: { id: 'home', category: 'home' },
      position: { lat: 13.7, lon: -89.2 },
    })
  })

  it('emite "navigate" con el marker cuando se hace click en "Ir"', async () => {
    const wrapper = mount(QuickPlaces, {
      props: {
        savedMarkers: [
          { id: 'm1', name: 'Casa', category: 'home', address: '', lat: 13.7, lon: -89.2, icon: '⌂' },
        ],
        lastPosition: { lat: 13.7, lon: -89.2 },
      },
    })
    const goBtn = wrapper.findAll('button').find((b) => b.text() === 'Ir')
    expect(goBtn).toBeTruthy()
    await goBtn.trigger('click')
    const events = wrapper.emitted('navigate')
    expect(events).toHaveLength(1)
    expect(events[0][0]).toMatchObject({ id: 'm1', category: 'home' })
  })

  it('borra el marker y emite "delete" cuando se hace click en "Borrar"', async () => {
    const wrapper = mount(QuickPlaces, {
      props: {
        savedMarkers: [
          { id: 'm1', name: 'Casa', category: 'home', address: '', lat: 13.7, lon: -89.2, icon: '⌂' },
        ],
        lastPosition: null,
      },
    })
    const delBtn = wrapper.findAll('button').find((b) => b.text() === 'Borrar')
    expect(delBtn).toBeTruthy()
    await delBtn.trigger('click')
    expect(deleteSavedMapMarker).toHaveBeenCalledWith('m1')
    const events = wrapper.emitted('delete')
    expect(events).toHaveLength(1)
  })

  it('muestra un warning si no hay GPS disponible', () => {
    const wrapper = mount(QuickPlaces, {
      props: { savedMarkers: [], lastPosition: null },
    })
    expect(wrapper.find('.quick-places-warning').exists()).toBe(true)
  })
})
