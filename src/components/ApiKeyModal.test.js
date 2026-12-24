import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ApiKeyModal from './ApiKeyModal.vue'
import { DEFAULT_VEHICLE_ICON, VEHICLE_ICON_PRESETS } from '../services/vehicleIcon'

describe('ApiKeyModal vehicle icon', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('guarda el icono de vehículo seleccionado desde la galería', async () => {
    const wrapper = mount(ApiKeyModal, {
      props: { open: true, assistantName: 'CoderZay', vehicleIcon: DEFAULT_VEHICLE_ICON },
      global: { plugins: [createPinia()] },
    })

    await wrapper.findAll('.vehicle-icon-option')[1].trigger('click')
    await wrapper.find('.save').trigger('click')

    expect(wrapper.emitted('update:vehicleIcon')?.[0]).toEqual([VEHICLE_ICON_PRESETS[1].src])
  })

  it('guarda la preferencia de manos libres', async () => {
    const wrapper = mount(ApiKeyModal, {
      props: {
        open: true,
        assistantName: 'CoderZay',
        vehicleIcon: DEFAULT_VEHICLE_ICON,
        handsFreeEnabled: false,
      },
      global: { plugins: [createPinia()] },
    })
    const toggle = wrapper.find('section[aria-label="Asistente manos libres y multimedia"] input')
    await toggle.setValue(true)
    await wrapper.find('.save').trigger('click')
    expect(wrapper.emitted('update:handsFreeEnabled')?.[0]).toEqual([true])
  })
})
