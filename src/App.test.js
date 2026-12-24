import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import App from './App.vue'
import { useTripStore } from './store/trip'

const startTrip = vi.fn(async () => ({ ok: true }))
const cancelTrip = vi.fn(() => ({ ok: true }))
const { connectAssistant, disconnectAssistant } = vi.hoisted(() => ({
  connectAssistant: vi.fn(async () => true),
  disconnectAssistant: vi.fn(),
}))

vi.mock('./composables/useTrip', () => ({
  useTrip: () => ({
    startTrip,
    changeDestination: vi.fn(),
    cancelTrip,
    getStatus: vi.fn(),
    getTrafficStatus: vi.fn(),
  }),
}))

vi.mock('./composables/useGeminiLive', () => ({
  useGeminiLive: () => ({
    connect: connectAssistant,
    disconnect: disconnectAssistant,
  }),
}))

vi.mock('./composables/useInitialLocation', () => ({
  useInitialLocation: () => ({ errorMessage: '' }),
}))

vi.mock('./services/runtime', () => ({
  hasApiProxy: vi.fn(async () => true),
}))

vi.mock('./services/weather', () => ({
  getCurrentWeather: vi.fn(async () => ({ temperature: 25, condition: 'Nublado' })),
}))

vi.mock('./services/geocoding', () => ({
  reverseGeocode: vi.fn(async () => ({
    department: 'Departamento de Usulután',
    country: 'El Salvador',
    countryCode: 'sv',
  })),
}))

vi.mock('./components/TripMap.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: {
    template: '<div class="trip-map-stub" />',
  },
}))

vi.mock('./components/TripStatus.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: { props: ['minimized'], template: '<div class="trip-status-stub" />' },
}))

vi.mock('./components/FloatingAssistant.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: { template: '<div class="assistant-stub" />' },
}))

vi.mock('./components/ApiKeyModal.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: { template: '<div />' },
}))

vi.mock('./components/DestinationSearch.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: {
    props: ['searchScope'],
    template: '<div class="destination-search-stub" :data-mode="searchScope?.mode" :data-department="searchScope?.department" :data-country="searchScope?.country" />',
  },
}))

vi.mock('./components/DestinationConfirmModal.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: { template: '<div />' },
}))

vi.mock('./components/CancelRouteConfirmModal.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: {
    props: ['destinationName'],
    emits: ['close', 'confirm'],
    template: '<div class="cancel-route-modal-stub" :data-destination="destinationName"><button class="confirm-cancel-stub" @click="$emit(\'confirm\')">Confirmar</button></div>',
  },
}))

vi.mock('./components/TripDebugPanel.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: { template: '<div />' },
}))

vi.mock('./components/FrequentPlaces.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  default: { template: '<div />' },
}))

const route = {
  distance: 42600,
  durationSeconds: 2400,
  geometry: { type: 'LineString', coordinates: [[-88.45, 13.35], [-89.2, 13.7]] },
  provider: 'osrm',
}

describe('App top routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    connectAssistant.mockClear()
    disconnectAssistant.mockClear()
    setActivePinia(createPinia())
    localStorage.setItem(
      'coderzay:places',
      JSON.stringify([
        { id: '1', name: 'Lugar 1', coords: { lat: 13.1, lon: -88.1 }, visitCount: 1, totalTimeSpent: 0, lastVisitedAt: '2026-09-02T01:00:00Z' },
        { id: '2', name: 'Lugar 2', coords: { lat: 13.2, lon: -88.2 }, visitCount: 8, totalTimeSpent: 0, lastVisitedAt: '2026-09-02T02:00:00Z' },
        { id: '3', name: 'Lugar 3', coords: { lat: 13.3, lon: -88.3 }, visitCount: 7, totalTimeSpent: 0, lastVisitedAt: '2026-09-02T03:00:00Z' },
        { id: '4', name: 'Lugar 4', coords: { lat: 13.4, lon: -88.4 }, visitCount: 6, totalTimeSpent: 0, lastVisitedAt: '2026-09-02T04:00:00Z' },
        { id: '5', name: 'Lugar 5', coords: { lat: 13.5, lon: -88.5 }, visitCount: 5, totalTimeSpent: 0, lastVisitedAt: '2026-09-02T05:00:00Z' },
        { id: '6', name: 'Lugar 6', coords: { lat: 13.6, lon: -88.6 }, visitCount: 4, totalTimeSpent: 0, lastVisitedAt: '2026-09-02T06:00:00Z' },
      ]),
    )
  })

  it('muestra hasta cinco destinos top e inicia ruta al elegir uno', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const trip = useTripStore()
    trip.setRoute({
      origin: { name: 'Origen', lat: 13, lon: -89 },
      destination: { name: 'Destino', lat: 13.7, lon: -89.2 },
      route,
    })

    const wrapper = mount(App, {
      global: { plugins: [pinia] },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    await wrapper.find('.top-routes-trigger').trigger('click')

    const options = wrapper.findAll('.top-route-option')
    expect(options).toHaveLength(5)
    expect(options[0].find('.top-route-name').text()).toBe('Lugar 2')
    expect(wrapper.text()).not.toContain('8 visitas')

    await options[0].find('.top-route-name').trigger('click')

    expect(startTrip).toHaveBeenCalledWith({
      to: { name: 'Lugar 2', lat: 13.2, lon: -88.2 },
    })
  })

  it('elimina un destino top sin iniciar una ruta', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const wrapper = mount(App, { global: { plugins: [pinia] } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.find('.top-routes-trigger').trigger('click')

    await wrapper.findAll('.remove-top-route')[0].trigger('click')
    await wrapper.vm.$nextTick()

    expect(startTrip).not.toHaveBeenCalled()
    expect(wrapper.findAll('.top-route-name').map((option) => option.text())).not.toContain('Lugar 2')
    expect(JSON.parse(localStorage.getItem('coderzay:places')).some((place) => place.name === 'Lugar 2')).toBe(false)
  })

  it('pide confirmación antes de cancelar la ruta activa', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const trip = useTripStore()
    trip.setRoute({
      origin: { name: 'Origen', lat: 13, lon: -89 },
      destination: { name: 'Destino', lat: 13.7, lon: -89.2 },
      route,
    })
    const wrapper = mount(App, { global: { plugins: [pinia] } })
    await new Promise((resolve) => setTimeout(resolve, 0))

    await wrapper.find('.cancel-route-button').trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()
    expect(cancelTrip).not.toHaveBeenCalled()
    expect(wrapper.find('.cancel-route-modal-stub').attributes('data-destination')).toBe('Destino')

    await wrapper.find('.confirm-cancel-stub').trigger('click')
    expect(cancelTrip).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.cancel-route-modal-stub').exists()).toBe(false)
  })

  it('activa el modo conducción sin ocultar la guía ni el asistente', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const trip = useTripStore()
    trip.setRoute({
      origin: { name: 'Origen', lat: 13, lon: -89 },
      destination: { name: 'Destino', lat: 13.7, lon: -89.2 },
      route,
    })
    const wrapper = mount(App, { global: { plugins: [pinia] } })
    await new Promise((resolve) => setTimeout(resolve, 0))

    await wrapper.find('.driving-mode-trigger').trigger('click')

    expect(wrapper.classes()).toContain('driving-mode')
    expect(wrapper.find('.guidance-card').exists()).toBe(true)
    expect(wrapper.find('.assistant-stub').exists()).toBe(true)
  })

  it('inicia el asistente manos libres con un viaje activo y la palabra configurada', async () => {
    localStorage.setItem('coderzay:hands-free-enabled', 'true')
    localStorage.setItem('coderzay:hands-free-ready', 'true')
    localStorage.setItem('coderzay:assistant-name', 'NaveZay')
    const pinia = createPinia()
    setActivePinia(pinia)
    useTripStore().setRoute({
      origin: { name: 'Origen', lat: 13, lon: -89 },
      destination: { name: 'Destino', lat: 13.7, lon: -89.2 },
      route,
    })

    mount(App, { global: { plugins: [pinia] } })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(connectAssistant).toHaveBeenCalledWith({
      assistantName: 'NaveZay',
      requireWakeWord: true,
    })
  })

  it('actualiza el alcance que recibe el buscador al cambiar zona', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const trip = useTripStore()
    trip.setRoute({
      origin: { name: 'Origen', lat: 13, lon: -89 },
      destination: { name: 'Destino', lat: 13.7, lon: -89.2 },
      route,
    })
    trip.setPosition({ lat: 13.35, lon: -88.45 })

    const wrapper = mount(App, {
      global: { plugins: [pinia] },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.destination-search-stub').attributes('data-mode')).toBe('department')

    await wrapper.find('.search-scope-trigger').trigger('click')
    await wrapper.findAll('.search-scope-menu button').at(-1).trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.destination-search-stub').attributes('data-mode')).toBe('global')
  })

  it('reubica el resumen de tracking si la posicion guardada queda fuera de pantalla', async () => {
    localStorage.setItem('coderzay:route-strip-position', JSON.stringify({ x: 9999, y: 9999 }))
    const pinia = createPinia()
    setActivePinia(pinia)
    const trip = useTripStore()
    trip.setRoute({
      origin: { name: 'Origen', lat: 13, lon: -89 },
      destination: { name: 'Royal Decameron Salinitas', lat: 13.53, lon: -89.81 },
      route,
    })

    const wrapper = mount(App, {
      global: { plugins: [pinia] },
    })
    await new Promise((resolve) => setTimeout(resolve, 120))
    await wrapper.vm.$nextTick()

    const strip = wrapper.find('.bottom-route-strip')
    expect(parseFloat(strip.element.style.left)).toBeLessThanOrEqual(window.innerWidth - 12)
    expect(parseFloat(strip.element.style.top)).toBeLessThanOrEqual(window.innerHeight - 12)
  })
})
