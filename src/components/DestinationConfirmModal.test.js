import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import DestinationConfirmModal from './DestinationConfirmModal.vue'

vi.mock('../composables/usePlaceInfo', () => ({
  usePlaceInfo: () => ({ fetchPlaceInfo: vi.fn() }),
}))

describe('DestinationConfirmModal', () => {
  it('muestra estimacion no disponible cuando OSRM fallo', () => {
    const wrapper = mount(DestinationConfirmModal, {
      global: { plugins: [createPinia()] },
      props: {
        destination: {
          name: 'Destino',
          lat: 13.7,
          lon: -89.2,
          distanceMeters: 0,
          durationSeconds: 0,
          routeAvailable: false,
        },
      },
    })

    expect(wrapper.text()).toContain('Sin estimación')
  })
})
