<script setup>
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useLocalStorage } from '@vueuse/core'
import { useSessionStore, SessionStatus } from './store/session'
import { useTripStore } from './store/trip'
import { usePlacesStore } from './store/places'
import { useGeminiLive } from './composables/useGeminiLive'
import { useTrip } from './composables/useTrip'
import { useInitialLocation } from './composables/useInitialLocation'
import { useLocation } from './composables/useLocation'
import { useProactiveNotifier } from './composables/useProactiveNotifier'
import { useRouteMonitor } from './composables/useRouteMonitor'
import { useScreenWakeLock } from './composables/useScreenWakeLock'
import ApiKeyModal from './components/ApiKeyModal.vue'
import FloatingAssistant from './components/FloatingAssistant.vue'
import { hasApiProxy } from './services/runtime'
import { getCurrentWeather } from './services/weather'
import { alwaysOnVoice } from './services/alwaysOnVoice'
import { ttsService } from './services/tts'
import { reverseGeocode } from './services/geocoding'
import { DEFAULT_VEHICLE_ICON, safeVehicleIcon } from './services/vehicleIcon'
import { DEFAULT_POI_FILTERS, POI_CATEGORIES, sanitizePoiFilters } from './services/mapPois'
import { listSavedMapMarkers, saveMapMarker } from './services/savedMapMarkers'
import SavedMarkerEditor from './components/SavedMarkerEditor.vue'
import {
  DEFAULT_COUNTRY,
  EL_SALVADOR_DEPARTMENTS,
  SEARCH_COUNTRIES,
  countryBounds,
  findCountry,
  findDepartment,
} from './config/searchScopes'
const TripMap = defineAsyncComponent(() => import('./components/TripMap.vue'))
const TripDebugPanel = defineAsyncComponent(() => import('./components/TripDebugPanel.vue'))
const FrequentPlaces = defineAsyncComponent(() => import('./components/FrequentPlaces.vue'))
const TripStatus = defineAsyncComponent(() => import('./components/TripStatus.vue'))
const DestinationConfirmModal = defineAsyncComponent(() => import('./components/DestinationConfirmModal.vue'))
const DestinationSearch = defineAsyncComponent(() => import('./components/DestinationSearch.vue'))
const CancelRouteConfirmModal = defineAsyncComponent(() => import('./components/CancelRouteConfirmModal.vue'))

const store = useSessionStore()
const trip = useTripStore()
const places = usePlacesStore()
const {
  status,
  volume,
  transcript,
  bitacora,
  errorMessage,
} = storeToRefs(store)
const { active: tripActive, destination, distanceKm, finalEtaMin, trafficDelaySeconds, routeProvider, trafficIncidentCount, alternatives, isOffRoute } = storeToRefs(trip)

const { connect, disconnect } = useGeminiLive()
const tripTools = useTrip()
const { errorMessage: geoError, requestInitialPosition } = useInitialLocation()
const { startLocationTracking: startContinuousTracking } = useLocation()
const proactiveNotifier = useProactiveNotifier()
const routeMonitor = useRouteMonitor()
const wakeLock = useScreenWakeLock()

// Cleanup del listener de always-on (wake word detection nativo iOS).
let cleanupAlwaysOnWake = null

// Exponer el notifier globalmente para que useGeminiLive pueda delegarle
// las consultas del wake word "asistente ..." sin tener que pasarlo por
// props (los dos composables viven en módulos distintos).
if (typeof window !== 'undefined') {
  window.__coderzayFuelNotifier = proactiveNotifier
}

const serverGeminiReady = ref(false)
const settingsOpen = ref(false)
const assistantName = useLocalStorage('coderzay:assistant-name', 'CoderZay')
const handsFreeEnabled = useLocalStorage('coderzay:hands-free-enabled', false)
const handsFreeReady = useLocalStorage('coderzay:hands-free-ready', false)
const vehicleIcon = useLocalStorage('coderzay:vehicle-icon', DEFAULT_VEHICLE_ICON)
vehicleIcon.value = safeVehicleIcon(vehicleIcon.value)
const poiFilters = useLocalStorage('coderzay:map-poi-filters', { ...DEFAULT_POI_FILTERS })
poiFilters.value = sanitizePoiFilters(poiFilters.value)
const poiFiltersOpen = ref(false)
// Panel de debug de navegación, solo si la URL trae ?debug=1.
const debugMode = ref(
  typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('debug') === '1',
)

// Modal de confirmación de destino (lo abre TripMap al hacer click).
const pendingDestination = ref(null) // { name, lat, lon, distanceMeters, durationSeconds }
const savedMarkers = ref([])
const markerEditor = ref(null)
const routeCardCollapsed = ref(false)
const destinationSearchOpen = ref(false)
const topRoutesOpen = ref(false)
const cancelRouteConfirmationOpen = ref(false)
const drivingMode = ref(false)
const routeStripMinimized = useLocalStorage('coderzay:route-strip-minimized', false)
const searchScopeMode = useLocalStorage('coderzay:search-scope-mode', 'auto')
const selectedDepartmentName = useLocalStorage('coderzay:search-scope-department', '')
const selectedCountryCode = useLocalStorage('coderzay:search-scope-country', DEFAULT_COUNTRY.code)
const now = ref(Date.now())
const weather = ref(null)
const weatherLoading = ref(false)
const scopeSelectorOpen = ref(false)
const routeStripRef = ref(null)
const tripMapRef = ref(null)
const assistantHeight = ref(110)
const detectedRegion = ref({
  department: '',
  country: DEFAULT_COUNTRY.name,
  countryCode: DEFAULT_COUNTRY.code,
  bbox: null,
})
const routeStripPosition = useLocalStorage('coderzay:route-strip-position', null, {
  serializer: {
    read: (value) => {
      if (!value) return null
      try {
        return JSON.parse(value)
      } catch {
        return null
      }
    },
    write: (value) => JSON.stringify(value),
  },
})
let clockTimer = null
let weatherAbortController = null
let regionAbortController = null
let routeStripDragging = false
let routeStripDragOffset = { x: 0, y: 0 }
let routeStripClampFrame = null
let routeStripClampTimer = null

const routeStripStyle = computed(() => {
  const p = routeStripPosition.value
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return {}
  return {
    left: `${p.x}px`,
    top: `${p.y}px`,
    right: 'auto',
    bottom: 'auto',
    transform: 'none',
  }
})
function onDestinationPreview(destination) {
  pendingDestination.value = destination
}
function openMarkerEditor(destination) {
  markerEditor.value = {
    name: destination.name || 'Punto guardado',
    lat: destination.lat,
    lon: destination.lon,
    address: destination.fullAddress || destination.address || '',
    category: destination.category || 'custom',
    icon: destination.icon || '★',
  }
}
function saveMarker(marker) {
  try {
    savedMarkers.value = saveMapMarker(marker)
    markerEditor.value = null
    pendingDestination.value = null
    tripMapRef.value?.clearPreview?.()
  } catch (error) {
    window.alert(error.message)
  }
}
function selectSavedMarker(marker) { pendingDestination.value = { ...marker, fullAddress: marker.address } }
function closeDestinationModal() {
  pendingDestination.value = null
  // Sin esto, el pin naranja de "preview" queda en el mapa y, al ser
  // draggable, puede interceptar el siguiente click del usuario
  // antes de llegar al handler de mapClick. Eso hacía que el modal
  // apareciera la primera vez pero no en clicks subsiguientes.
  tripMapRef.value?.clearPreview?.()
}
function openDestinationSearch() {
  pendingDestination.value = null
  destinationSearchOpen.value = true
}
function closeDestinationSearch() {
  destinationSearchOpen.value = false
}
function updateAssistantName(name) {
  assistantName.value = name
}

async function updateHandsFree(enabled) {
  handsFreeEnabled.value = !!enabled
  if (!enabled) {
    handsFreeReady.value = false
    if (tripActive.value && isActive.value) disconnect()
    return
  }

  // El clic en Guardar conserva el gesto que iOS necesita para solicitar el micrófono.
  if (isActive.value) disconnect()
  const connected = await connect({ assistantName: assistantName.value, requireWakeWord: true })
  handsFreeReady.value = !!connected
  if (connected && !tripActive.value) disconnect()
  if (!connected) handsFreeEnabled.value = false
}

function updateVehicleIcon(icon) {
  vehicleIcon.value = safeVehicleIcon(icon)
}

function updatePoiFilters(filters) {
  poiFilters.value = sanitizePoiFilters(filters)
}
function togglePoiFilter(category) { poiFilters.value = { ...poiFilters.value, [category]: !poiFilters.value[category] } }
function setAllPoiFilters(enabled) { poiFilters.value = Object.fromEntries(POI_CATEGORIES.map(({ id }) => [id, enabled])) }
function applyVoicePoiFilters({ mode, categories = [] } = {}) {
  const valid = new Set(POI_CATEGORIES.map(({ id }) => id)); const selected = categories.filter((item) => valid.has(item))
  if (mode === 'all') return setAllPoiFilters(true)
  if (mode === 'none') return setAllPoiFilters(false)
  if (mode === 'only') return (poiFilters.value = Object.fromEntries(POI_CATEGORIES.map(({ id }) => [id, selected.includes(id)])))
  poiFilters.value = { ...poiFilters.value, ...Object.fromEntries(selected.map((id) => [id, mode !== 'hide'])) }
}

function updateAssistantLayout({ height } = {}) {
  if (Number.isFinite(height) && height > 0) assistantHeight.value = height
}

async function startTopRoute(place) {
  if (!place?.name) return
  topRoutesOpen.value = false
  const to = place.coords
    ? { name: place.name, lat: place.coords.lat, lon: place.coords.lon }
    : place.name
  await tripTools.startTrip({ to })
}

function removeTopRoute(place) {
  if (!place?.id) return
  places.remove(place.id)
}

function requestRouteCancellation() {
  if (!tripActive.value) return
  cancelRouteConfirmationOpen.value = true
}

function closeRouteCancellation() {
  cancelRouteConfirmationOpen.value = false
}

function confirmRouteCancellation() {
  tripTools.cancelTrip()
  closeRouteCancellation()
  // Volvemos a la vista normal y al GPS actual para ofrecer una nueva ruta.
  if (drivingMode.value && tripMapRef.value?.toggleDrivingMode) {
    tripMapRef.value.toggleDrivingMode()
  } else {
    drivingMode.value = false
  }
  nextTick(() => tripMapRef.value?.focusCurrentLocation?.())
}

function setDrivingMode(active) {
  drivingMode.value = !!active
}

function toggleDrivingMode() {
  if (tripMapRef.value?.toggleDrivingMode) {
    tripMapRef.value.toggleDrivingMode()
    return
  }
  // Respaldo mientras el mapa termina de cargar.
  drivingMode.value = !drivingMode.value
}

function setSearchScope(mode) {
  searchScopeMode.value = mode
  if (mode === 'country') selectedCountryCode.value = DEFAULT_COUNTRY.code
  scopeSelectorOpen.value = false
}

function clampRouteStripPosition(next) {
  const margin = 12
  const viewportWidth = window.visualViewport?.width || window.innerWidth
  const viewportHeight = window.visualViewport?.height || window.innerHeight
  const rect = routeStripRef.value?.getBoundingClientRect?.()
  const width = Math.min(
    rect?.width || routeStripRef.value?.offsetWidth || Math.min(640, viewportWidth - margin * 2),
    viewportWidth - margin * 2,
  )
  const height = Math.min(
    rect?.height || routeStripRef.value?.offsetHeight || 190,
    viewportHeight - margin * 2,
  )
  const maxX = Math.max(margin, viewportWidth - width - margin)
  const maxY = Math.max(margin, viewportHeight - height - margin)
  return {
    x: Math.min(Math.max(margin, next.x), maxX),
    y: Math.min(Math.max(margin, next.y), maxY),
  }
}

function startRouteStripDrag(event) {
  if (event.button != null && event.button !== 0) return
  const shell = event.currentTarget.closest('.bottom-route-strip')
  const rect = shell.getBoundingClientRect()
  routeStripDragging = true
  routeStripDragOffset = {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  }
  shell.setPointerCapture?.(event.pointerId)
  document.body.classList.add('widget-dragging')
  event.preventDefault()
}

function onRouteStripPointerMove(event) {
  if (!routeStripDragging) return
  routeStripPosition.value = clampRouteStripPosition({
    x: event.clientX - routeStripDragOffset.x,
    y: event.clientY - routeStripDragOffset.y,
  })
}

function stopRouteStripDrag() {
  if (!routeStripDragging) return
  routeStripDragging = false
  document.body.classList.remove('widget-dragging')
}

function keepRouteStripInViewport() {
  if (routeStripPosition.value) {
    routeStripPosition.value = clampRouteStripPosition(routeStripPosition.value)
  }
}

function scheduleRouteStripClamp() {
  if (!routeStripPosition.value) return
  if (routeStripClampFrame) cancelAnimationFrame(routeStripClampFrame)
  if (routeStripClampTimer) clearTimeout(routeStripClampTimer)
  nextTick(() => {
    routeStripClampFrame = requestAnimationFrame(() => {
      keepRouteStripInViewport()
      routeStripClampFrame = null
    })
    routeStripClampTimer = setTimeout(() => {
      keepRouteStripInViewport()
      routeStripClampTimer = null
    }, 80)
  })
}

const isActive = computed(() =>
  [SessionStatus.CONNECTING, SessionStatus.LISTENING, SessionStatus.THINKING, SessionStatus.SPEAKING].includes(
    status.value,
  ),
)

const currentTime = computed(() =>
  new Date(now.value).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }),
)
const currentTemperature = computed(() => {
  if (!weather.value) return '—°'
  return `${Math.round(weather.value.temperature)}°`
})
const currentCondition = computed(() => weather.value?.condition || (weatherLoading.value ? 'Actualizando' : 'Clima pendiente'))
const navigationAlert = computed(() =>
  isOffRoute.value ? 'Te desviaste de la ruta; estoy preparando un nuevo trayecto.' : '',
)
const selectedCountry = computed(() => findCountry(selectedCountryCode.value) || DEFAULT_COUNTRY)
const selectedDepartment = computed(() => findDepartment(selectedDepartmentName.value))
const detectedDepartment = computed(() => findDepartment(detectedRegion.value.department))
const searchScope = computed(() => {
  if (searchScopeMode.value === 'global') return { mode: 'global' }
  if (searchScopeMode.value === 'department') {
    const department = selectedDepartment.value || detectedDepartment.value
    return {
      mode: 'department',
      department: department?.name || detectedRegion.value.department || 'Usulután',
      country: DEFAULT_COUNTRY.name,
      countryCode: DEFAULT_COUNTRY.code,
      bbox: department?.bbox || detectedRegion.value.bbox || null,
    }
  }
  if (searchScopeMode.value === 'country' || searchScopeMode.value === 'other-country') {
    return {
      mode: searchScopeMode.value,
      country: selectedCountry.value.name,
      countryCode: selectedCountry.value.code,
      bbox: countryBounds(selectedCountry.value.code),
    }
  }
  if (detectedDepartment.value) {
    return {
      mode: 'department',
      department: detectedDepartment.value.name,
      country: DEFAULT_COUNTRY.name,
      countryCode: DEFAULT_COUNTRY.code,
      bbox: detectedDepartment.value.bbox,
    }
  }
  return {
    mode: 'country',
    country: detectedRegion.value.country || DEFAULT_COUNTRY.name,
    countryCode: detectedRegion.value.countryCode || DEFAULT_COUNTRY.code,
  }
})
const searchScopeLabel = computed(() => {
  if (searchScope.value.mode === 'global') return 'Global'
  if (searchScope.value.mode === 'department') return searchScope.value.department || 'Mi departamento'
  return searchScope.value.country || DEFAULT_COUNTRY.name
})
const guidanceArrivalTime = computed(() =>
  new Date(now.value + finalEtaMin.value * 60_000).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }),
)
const topPlaces = computed(() =>
  [...places.places]
    .filter((place) => place?.name)
    .sort((a, b) => {
      const visits = (b.visitCount || 0) - (a.visitCount || 0)
      if (visits) return visits
      const timeSpent = (b.totalTimeSpent || 0) - (a.totalTimeSpent || 0)
      if (timeSpent) return timeSpent
      return new Date(b.lastVisitedAt || 0).getTime() - new Date(a.lastVisitedAt || 0).getTime()
    })
    .slice(0, 5),
)

async function toggleTalk() {
  if (isActive.value) {
    disconnect()
  } else {
    // connect() solicita el micrófono como primera operación, conservando el
    // gesto del botón que iOS necesita para presentar su diálogo nativo.
    connect({
      assistantName: assistantName.value,
      requireWakeWord: handsFreeEnabled.value,
    })
  }
}

/**
 * Saluda al usuario por wake word (estilo "Hola, soy CoderZay. Hoy en [tu
 * ciudad] hay [clima]. ¿A dónde vamos?"). Se dispara cuando el
 * SFSpeechRecognizer detecta "coderzay" o "asistente" al inicio del
 * transcript, antes de que Gemini procese la query del usuario.
 */
async function greetOnWake() {
  const position = trip.lastPosition
  let locationLabel = 'tu zona'
  let weather = null
  if (position && Number.isFinite(position.lat) && Number.isFinite(position.lon)) {
    try {
      const [geo, wx] = await Promise.all([
        reverseGeocode({ lat: position.lat, lon: position.lon }).catch(() => null),
        getCurrentWeather({ lat: position.lat, lon: position.lon }).catch(() => null),
      ])
      if (geo) {
        const city = geo.city || geo.town || geo.village || geo.county
        const country = geo.country
        locationLabel = [city, country].filter(Boolean).join(', ') || locationLabel
      }
      weather = wx
    } catch {
      // Si falla, seguimos sin clima; el saludo sigue funcionando.
    }
  }
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches'
  let phrase = `${greeting}. Soy CoderZay.`
  if (locationLabel !== 'tu zona') phrase += ` Estás en ${locationLabel}.`
  if (weather?.summary) phrase += ` Hoy ${weather.summary}.`
  phrase += ' ¿A dónde vamos?'
  // Mandamos la frase como turno del "sistema" para que Gemini la
  // reconozca y la diga con su voz. Inyectamos via sendRealtimeInput con
  // un texto es la forma más portable: el modelo lo lee y lo transforma
  // a audio.
  const live = window.__coderzayLive
  if (live?.injectContext) {
    live.injectContext(`[Sistema] Saludo obligatorio: "${phrase}"`)
  } else {
    // Fallback: TTS directo con la voz del sistema.
    await ttsService.speak(phrase)
  }
}

onMounted(async () => {
  places.refresh()
  savedMarkers.value = listSavedMapMarkers()
  window.addEventListener('coderzay:set-map-poi-filters', (event) => applyVoicePoiFilters(event.detail))
  clockTimer = setInterval(() => {
    now.value = Date.now()
  }, 30 * 1000)
  window.addEventListener('pointermove', onRouteStripPointerMove)
  window.addEventListener('pointerup', stopRouteStripDrag)
  window.addEventListener('resize', keepRouteStripInViewport)
  scheduleRouteStripClamp()
  // Sustituye el centro de respaldo del mapa con el GPS ya autorizado.
  requestInitialPosition?.()
  // Arranca el tracking continuo (5s o 5m) para que el marker se mueva en
  // tiempo real aunque no haya viaje activo.
  startContinuousTracking?.()
  // Notificaciones proactivas (gasolineras cercanas, etc.) — solo dispara
  // cuando hay viaje activo gracias al flag interno del composable.
  proactiveNotifier?.start?.()
  serverGeminiReady.value = await hasApiProxy('geminiLiveProxy')
  if (serverGeminiReady.value) settingsOpen.value = false

  // Always-on voice: si el dispositivo lo soporta (iOS nativo), pedimos
  // permiso y arrancamos el listener en background. No falla en web.
  if (alwaysOnVoice.isSupported()) {
    const perm = await alwaysOnVoice.requestPermission()
    if (perm?.authorized) {
      await alwaysOnVoice.setWakeWords([
        assistantName.value.toLowerCase(),
        store.fuelWakeWord.toLowerCase(),
      ])
      await alwaysOnVoice.start()
      // Cuando el user dice "coderzay ..." abrimos Gemini Live, saludamos
      // y procesamos la query. Si dice "asistente ..." delegamos al
      // notifier de gasolineras (que ya tiene answerFuelQuestion).
      cleanupAlwaysOnWake = alwaysOnVoice.addListener('wakeDetected', async (event) => {
        const wake = String(event?.wake || '').toLowerCase()
        const query = String(event?.query || '').trim()
        if (wake === assistantName.value.toLowerCase()) {
          // Asistente de viaje: abrir sesión Gemini si no está abierta,
          // luego saludar y procesar la query del user.
          if (!isActive.value) {
            const ok = await connect({
              assistantName: assistantName.value,
              requireWakeWord: false, // ya validamos el wake word nativo
            })
            if (!ok) return
          }
          // Saludo + clima + pregunta destino (en paralelo a inyectar la
          // query del user para que el modelo la procese después).
          greetOnWake().catch((err) => console.warn('[App] greetOnWake failed', err))
          if (query) {
            // Inyectamos la query del user como turno del sistema para
            // que Gemini la procese. Si no hay query, sólo saludamos.
            const live = window.__coderzayLive
            live?.injectContext?.(`[Usuario, después del wake word]: ${query}`)
          }
        } else if (wake === store.fuelWakeWord.toLowerCase()) {
          // Asistente de gasolineras: delegar al notifier.
          proactiveNotifier?.answerFuelQuestion?.(query)
        }
      })
    }
  }
})

watch([tripActive, routeStripMinimized], () => scheduleRouteStripClamp(), { flush: 'post' })

// Monitor de ruta Waze-like: cada 90s chequea con TomTom si hay una
// alternativa más rápida, y la aplica si es >=2 min mejor.
watch(
  tripActive,
  (active) => {
    if (active) {
      routeMonitor.start()
      // Mantener la pantalla encendida mientras hay navegación activa.
      // Si la API no está disponible (iOS < 16.4, web sin soporte) o
      // falla, lo silenciamos: la pantalla vuelve a apagarse normal.
      wakeLock.request().then((ok) => {
        if (!ok) console.log('[App] screen wake lock no disponible')
      })
    } else {
      routeMonitor.stop()
      wakeLock.release()
    }
  },
  { immediate: true },
)

watch(
  [tripActive, handsFreeEnabled, handsFreeReady, serverGeminiReady],
  async ([active, enabled, ready, serverReady]) => {
    if (active && enabled && ready && serverReady && !isActive.value) {
      await connect({ assistantName: assistantName.value, requireWakeWord: true })
    } else if (!active && enabled && isActive.value) {
      disconnect()
    }
  },
  { flush: 'post' },
)

watch(
  () => trip.lastPosition,
  async (position) => {
    if (!position?.lat || !position?.lon) return
    weatherAbortController?.abort()
    const controller = new AbortController()
    weatherAbortController = controller
    weatherLoading.value = true
    try {
      weather.value = await getCurrentWeather({
        lat: position.lat,
        lon: position.lon,
        signal: controller.signal,
      })
    } catch (err) {
      if (err?.name !== 'AbortError') weather.value = null
    } finally {
      if (weatherAbortController === controller) weatherLoading.value = false
    }
  },
  { deep: true },
)

watch(
  () => trip.lastPosition,
  async (position) => {
    if (!position?.lat || !position?.lon) return
    regionAbortController?.abort()
    const controller = new AbortController()
    regionAbortController = controller
    try {
      const info = await reverseGeocode({
        lat: position.lat,
        lon: position.lon,
        signal: controller.signal,
      })
      const department = findDepartment(info.department || info.municipality)
      const country = findCountry(info.countryCode || info.country) || DEFAULT_COUNTRY
      detectedRegion.value = {
        department: department?.name || info.department || '',
        country: country.name,
        countryCode: country.code,
        bbox: department?.bbox || null,
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        detectedRegion.value = {
          department: '',
          country: DEFAULT_COUNTRY.name,
          countryCode: DEFAULT_COUNTRY.code,
          bbox: null,
        }
      }
    }
  },
  { deep: true, immediate: true },
)

onBeforeUnmount(() => {
  disconnect()
  proactiveNotifier?.stop?.()
  routeMonitor?.stop?.()
  wakeLock?.release?.()
  // Detener el listener always-on y limpiar el handler.
  cleanupAlwaysOnWake?.()
  alwaysOnVoice.stop().catch(() => {})
  stopRouteStripDrag()
  if (clockTimer) clearInterval(clockTimer)
  if (routeStripClampFrame) cancelAnimationFrame(routeStripClampFrame)
  if (routeStripClampTimer) clearTimeout(routeStripClampTimer)
  weatherAbortController?.abort()
  regionAbortController?.abort()
  window.removeEventListener('pointermove', onRouteStripPointerMove)
  window.removeEventListener('pointerup', stopRouteStripDrag)
  window.removeEventListener('resize', keepRouteStripInViewport)
})
</script>

<template>
  <div
    :class="['page', { 'navigation-active': tripActive, 'driving-mode': drivingMode }]"
    :style="{ '--assistant-clearance': `${assistantHeight + 24}px` }"
  >
      <TripMap
        ref="tripMapRef"
        class="nav-map"
        :vehicle-icon="vehicleIcon"
        :poi-filters="poiFilters"
        :saved-markers="savedMarkers"
      @open-settings="settingsOpen = true"
      @center-location="tripMapRef?.focusCurrentLocation?.()"
      @destination-preview="onDestinationPreview"
      @saved-marker-selected="selectSavedMarker"
      @toggle-driving-mode="setDrivingMode"
    />

    <header class="nav-topbar">
      <div class="brand">
        <span class="logo">✈️</span>
        <div>
          <h1>{{ assistantName }}</h1>
          <p>{{ tripActive ? 'Navegación activa' : 'Copiloto de navegación IA' }}</p>
        </div>
      </div>
      <div class="nav-actions">
        <button
          class="driving-mode-trigger"
          type="button"
          title="Ocultar paneles: modo conducción"
          aria-label="Ocultar paneles: modo conducción"
          @click="toggleDrivingMode"
        >
          ⤢
        </button>
        <button class="settings-btn" @click="settingsOpen = true" aria-label="Configuración">⚙️</button>
      </div>
    </header>

    <section class="nav-instruments" aria-label="Hora y clima actual">
      <div class="instrument">
        <span>Hora</span>
        <strong>{{ currentTime }}</strong>
      </div>
      <div class="instrument weather">
        <span>{{ currentCondition }}</span>
        <strong>{{ currentTemperature }}</strong>
      </div>
    </section>

    <p v-if="errorMessage" class="error-banner floating-banner">{{ errorMessage }}</p>
    <p v-if="geoError" class="geo-banner floating-banner">{{ geoError }}</p>

    <DestinationSearch
      :open="destinationSearchOpen && !settingsOpen && !pendingDestination"
      :search-scope="searchScope"
      @close="closeDestinationSearch"
      @started="closeDestinationSearch"
    />

    <main class="navigation-shell">
      <section v-if="tripActive" class="guidance-card" aria-label="Próxima indicación">
        <span class="guidance-icon">↱</span>
        <div class="guidance-copy">
          <strong>{{ distanceKm }} km</strong>
          <small>hacia {{ destination?.name }}</small>
        </div>
        <div class="guidance-eta">
          <span>{{ guidanceArrivalTime }}</span>
          <small>{{ finalEtaMin }} min</small>
          <button type="button" class="cancel-route-button" @click="requestRouteCancellation">
            Cancelar destino
          </button>
        </div>
      </section>

      <section :class="['route-card', { collapsed: routeCardCollapsed }]">
        <div class="route-card-head">
          <button
            type="button"
            class="menu-btn"
            :title="routeCardCollapsed ? 'Mostrar ruta' : 'Ocultar detalles'"
            @click="routeCardCollapsed = !routeCardCollapsed"
          >
            {{ routeCardCollapsed ? '›' : '☰' }}
          </button>
          <div>
            <h2>{{ tripActive ? 'Ruta en curso' : 'Indícale un destino' }}</h2>
            <p>{{ tripActive ? destination?.name : 'Toca Buscar destino o selecciona un punto del mapa.' }}</p>
          </div>
        </div>

        <div v-if="!routeCardCollapsed" class="route-details">
          <button type="button" class="destination-search-trigger" @click="openDestinationSearch">
            {{ tripActive ? 'Cambiar destino' : 'Buscar destino' }}
          </button>

          <div class="search-scope">
            <button type="button" class="search-scope-trigger" @click="scopeSelectorOpen = !scopeSelectorOpen">
              <span>Buscar en</span>
              <strong>{{ searchScopeLabel }}</strong>
            </button>
            <div v-if="scopeSelectorOpen" class="search-scope-menu">
              <button type="button" :class="{ active: searchScopeMode === 'auto' }" @click="setSearchScope('auto')">
                Mi departamento
              </button>
              <button type="button" :class="{ active: searchScopeMode === 'country' }" @click="setSearchScope('country')">
                El Salvador
              </button>
              <label>
                <span>Otro departamento</span>
                <select v-model="selectedDepartmentName" @change="setSearchScope('department')">
                  <option value="">Detectado</option>
                  <option v-for="department in EL_SALVADOR_DEPARTMENTS" :key="department.name" :value="department.name">
                    {{ department.name }}
                  </option>
                </select>
              </label>
              <label>
                <span>Otro país</span>
                <select v-model="selectedCountryCode" @change="setSearchScope('other-country')">
                  <option v-for="country in SEARCH_COUNTRIES" :key="country.code" :value="country.code">
                    {{ country.name }}
                  </option>
                </select>
              </label>
              <button type="button" :class="{ active: searchScopeMode === 'global' }" @click="setSearchScope('global')">
                Global
              </button>
            </div>
          </div>

          <section class="poi-filter-panel" aria-label="Lugares en el mapa">
            <button type="button" class="top-routes-trigger" @click="poiFiltersOpen = !poiFiltersOpen"><span>Lugares en el mapa</span><strong>{{ poiFiltersOpen ? '−' : '+' }}</strong></button>
            <div v-if="poiFiltersOpen" class="poi-filter-chips">
              <button v-for="category in POI_CATEGORIES" :key="category.id" type="button" :class="{ active: poiFilters[category.id] }" @click="togglePoiFilter(category.id)">{{ category.glyph }} {{ category.label }}</button>
              <button type="button" @click="setAllPoiFilters(true)">Todos</button><button type="button" @click="setAllPoiFilters(false)">Ninguno</button>
            </div>
          </section>

          <div v-if="topPlaces.length" class="top-routes">
            <button type="button" class="top-routes-trigger" @click="topRoutesOpen = !topRoutesOpen">
              <span>Top destinos</span>
              <strong>{{ topRoutesOpen ? '−' : '+' }}</strong>
            </button>
            <div v-if="topRoutesOpen" class="top-routes-list">
              <div v-for="place in topPlaces" :key="place.id" class="top-route-option">
                <button type="button" class="top-route-name" @click="startTopRoute(place)">
                  {{ place.userLabel || place.name }}
                </button>
                <button
                  type="button"
                  class="remove-top-route"
                  :aria-label="`Eliminar ${place.userLabel || place.name} de Top destinos`"
                  :title="`Eliminar ${place.userLabel || place.name}`"
                  @click.stop="removeTopRoute(place)"
                >
                  ×
                </button>
              </div>
            </div>
          </div>

          <div class="route-inputs">
            <div class="route-line origin">
              <span />
              <strong>{{ trip.lastPosition ? 'Tu ubicación actual' : 'Origen pendiente' }}</strong>
            </div>
            <div class="route-line destination">
              <span />
              <strong>{{ tripActive ? destination?.name : 'Selecciona destino' }}</strong>
            </div>
          </div>

          <div class="route-stats">
            <div>
              <span>{{ tripActive ? distanceKm : '—' }}</span>
              <small>km</small>
            </div>
            <div>
              <span>{{ tripActive ? finalEtaMin : '—' }}</span>
              <small>min ETA</small>
            </div>
            <div>
              <span>{{ Math.round(trafficDelaySeconds / 60) }}</span>
              <small>min tráfico</small>
            </div>
          </div>

          <div class="route-badges">
            <span>{{ routeProvider || 'OSM' }}</span>
            <span>{{ alternatives.length }} alternativas</span>
            <span>{{ trafficIncidentCount }} incidentes</span>
          </div>

          <p class="route-note">
            {{ routeProvider === 'tomtom'
              ? 'CoderZay está usando tráfico TomTom para decidir la mejor ruta.'
              : 'Sin TomTom activo: se usa ruta base sin tráfico en vivo.' }}
          </p>
        </div>
      </section>

      <section
        v-if="tripActive"
        ref="routeStripRef"
        class="bottom-route-strip"
        :class="{ moved: routeStripPosition, minimized: routeStripMinimized }"
        :style="routeStripStyle"
      >
        <button
          type="button"
          class="route-strip-drag"
          title="Mover resumen de ruta"
          aria-label="Mover resumen de ruta"
          @pointerdown="startRouteStripDrag"
        >
          <span />
          <span />
          <span />
        </button>
        <button
          type="button"
          class="route-strip-toggle"
          :title="routeStripMinimized ? 'Mostrar resumen de ruta' : 'Minimizar resumen de ruta'"
          :aria-label="routeStripMinimized ? 'Mostrar resumen de ruta' : 'Minimizar resumen de ruta'"
          @click="routeStripMinimized = !routeStripMinimized"
        >
          {{ routeStripMinimized ? '+' : '−' }}
        </button>
        <TripStatus :minimized="routeStripMinimized" />
      </section>

      <TripDebugPanel v-if="debugMode" />
      <FrequentPlaces v-if="debugMode" />
    </main>

    <FloatingAssistant
      :status="status"
      :volume="volume"
      :transcript="transcript"
      :bitacora="bitacora"
      :active="isActive"
      :assistant-name="assistantName"
      :alert-message="navigationAlert"
      @toggle-talk="toggleTalk"
      @open-settings="settingsOpen = true"
      @layout-change="updateAssistantLayout"
    />

    <ApiKeyModal
      :open="settingsOpen"
      :assistant-name="assistantName"
      :vehicle-icon="vehicleIcon"
      :hands-free-enabled="handsFreeEnabled"
      :poi-filters="poiFilters"
      :bitacora="bitacora"
      :saved-markers="savedMarkers"
      @close="settingsOpen = false"
      @update:assistant-name="updateAssistantName"
      @update:vehicle-icon="updateVehicleIcon"
      @update:hands-free-enabled="updateHandsFree"
      @update:poi-filters="updatePoiFilters"
      @edit-saved-marker="openMarkerEditor"
      @saved-markers-changed="(markers) => (savedMarkers = markers)"
    />

    <DestinationConfirmModal
      v-if="pendingDestination"
      :destination="pendingDestination"
      @close="closeDestinationModal"
      @started="closeDestinationModal"
      @save="openMarkerEditor"
    />

    <SavedMarkerEditor v-if="markerEditor" :marker="markerEditor" @close="markerEditor = null" @save="saveMarker" />

    <CancelRouteConfirmModal
      v-if="cancelRouteConfirmationOpen"
      :destination-name="destination?.name"
      @close="closeRouteCancellation"
      @confirm="confirmRouteCancellation"
    />
  </div>
</template>

<style scoped>
.page {
  --safe-area-top: env(safe-area-inset-top, 0px);
  --safe-area-bottom: env(safe-area-inset-bottom, 0px);
  min-height: 100svh;
  color: var(--text);
  background: var(--bg);
  overflow: hidden;
}

.nav-map {
  position: fixed;
  inset: 0;
  z-index: 0;
  height: 100svh;
  min-height: 100svh;
  border: 0;
  border-radius: 0;
}

.page :deep(.nav-map) {
  height: 100svh;
  min-height: 100svh;
  border: 0;
  border-radius: 0;
}

.nav-topbar {
  position: fixed;
  top: calc(14px + var(--safe-area-top));
  left: 14px;
  right: 14px;
  z-index: 300;
  display: flex;
  align-items: center;
  justify-content: space-between;
  pointer-events: none;
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px 10px 10px;
  background: var(--nav-panel);
  border: 1px solid var(--nav-border);
  border-radius: 18px;
  box-shadow: var(--nav-shadow);
  backdrop-filter: blur(18px);
  pointer-events: auto;
}

.logo {
  font-size: 1.8rem;
  filter: drop-shadow(0 0 14px rgba(53, 213, 255, 0.35));
}

.brand h1 {
  margin: 0;
  font-size: 1.05rem;
  line-height: 1.1;
}

.brand p {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.85rem;
}

.settings-btn {
  border: 1px solid var(--nav-border);
  background: var(--nav-panel);
  color: var(--text);
  border-radius: 50%;
  width: 46px;
  height: 46px;
  cursor: pointer;
  font-size: 1.05rem;
  box-shadow: var(--nav-shadow);
  pointer-events: auto;
}

.nav-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: auto;
}

.driving-mode-trigger {
  width: 46px;
  height: 46px;
  border: 1px solid var(--nav-border);
  border-radius: 14px;
  background: var(--nav-panel);
  color: var(--text);
  box-shadow: var(--nav-shadow);
  cursor: pointer;
  font-size: 1.15rem;
  font-weight: 900;
}

.driving-mode-trigger:hover,
.driving-mode-trigger:focus-visible {
  border-color: rgba(53, 213, 255, 0.58);
  color: var(--accent-2);
  outline: none;
}

.settings-btn.active {
  border-color: var(--success);
  color: var(--success);
}

.poi-filter-panel { margin-top: 12px; }
.poi-filter-chips { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 9px; }
.poi-filter-chips button { min-height: 38px; border: 1px solid var(--nav-border); border-radius: 999px; padding: 0 11px; background: var(--nav-panel); color: var(--text-muted); font: inherit; font-size: .78rem; font-weight: 800; cursor: pointer; }
.poi-filter-chips button.active { color: var(--accent-2); border-color: var(--accent-2); background: rgba(53,213,255,.14); }

.nav-instruments {
  position: fixed;
  top: calc(16px + var(--safe-area-top));
  left: 50%;
  z-index: 310;
  display: flex;
  gap: 8px;
  transform: translateX(-50%);
  pointer-events: none;
}

.page.navigation-active .nav-instruments {
  top: calc(88px + var(--safe-area-top));
  right: 14px;
  left: auto;
  transform: none;
}

/* Modo conducción: el mapa, la guía y el asistente quedan libres de paneles. */
.page.driving-mode .nav-topbar,
.page.driving-mode .nav-instruments,
.page.driving-mode .floating-banner,
.page.driving-mode .route-card,
.page.driving-mode .bottom-route-strip {
  display: none;
}

.page.driving-mode .guidance-card {
  top: calc(14px + var(--safe-area-top));
  width: min(720px, calc(100vw - 124px));
}

/* El mapa entra en pantalla completa con su propio contexto de capas.
   Elevamos la guía para que km, ETA y cancelación sigan siendo utilizables. */
.page.driving-mode .navigation-shell {
  z-index: 300;
}

.instrument {
  min-width: 116px;
  padding: 8px 12px;
  border: 1px solid var(--nav-border);
  border-radius: 16px;
  background:
    linear-gradient(135deg, rgba(255, 255, 255, 0.08), transparent 42%),
    var(--nav-panel);
  box-shadow: var(--nav-shadow);
  backdrop-filter: blur(18px);
}

.instrument span {
  display: block;
  color: var(--text-muted);
  font-size: 0.66rem;
  font-weight: 800;
  line-height: 1.1;
  text-transform: uppercase;
}

.instrument strong {
  display: block;
  color: var(--text);
  font-size: 1rem;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.instrument.weather strong {
  color: var(--accent-2);
}

.demo-btn,
.auto-demo-btn {
  display: none; /* eliminados: ahora el destino se elige con click en el mapa */
}

.error-banner {
  margin: 0;
  padding: 10px 14px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--danger) 22%, var(--nav-panel));
  border: 1px solid color-mix(in srgb, var(--danger) 55%, transparent);
  color: #ffd3d0;
  font-size: 0.88rem;
}

.geo-banner {
  margin: 0;
  padding: 8px 14px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent) 16%, var(--nav-panel));
  border: 1px solid color-mix(in srgb, var(--accent) 46%, transparent);
  color: #ffe2cf;
  font-size: 0.82rem;
}

.floating-banner {
  position: fixed;
  top: 78px;
  left: 18px;
  z-index: 360;
  max-width: min(440px, calc(100vw - 36px));
}

.navigation-shell {
  position: relative;
  z-index: 100;
  min-height: 100svh;
  pointer-events: none;
}

.route-card {
  position: fixed;
  top: 90px;
  left: 14px;
  z-index: 250;
  width: min(390px, calc(100vw - 28px));
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  background: var(--nav-panel);
  border: 1px solid var(--nav-border);
  border-radius: 20px;
  box-shadow: var(--nav-shadow);
  backdrop-filter: blur(20px);
  pointer-events: auto;
}

.guidance-card {
  position: fixed;
  top: calc(12px + var(--safe-area-top));
  left: 50%;
  z-index: 320;
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) auto;
  gap: 14px;
  align-items: center;
  width: min(720px, calc(100vw - 336px));
  min-height: 76px;
  padding: 12px 16px 12px 12px;
  transform: translateX(-50%);
  background:
    linear-gradient(135deg, rgba(139, 88, 255, 0.28), transparent 44%),
    linear-gradient(180deg, rgba(8, 9, 14, 0.98), rgba(2, 3, 7, 0.98));
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 22px;
  box-shadow:
    0 28px 76px -24px rgba(0, 0, 0, 0.92),
    0 0 34px rgba(107, 45, 241, 0.18);
  backdrop-filter: blur(18px);
  pointer-events: none;
}

.guidance-icon {
  display: grid;
  place-items: center;
  width: 58px;
  height: 58px;
  border-radius: 16px;
  background: #ffffff;
  color: #090a0f;
  font-size: 2.25rem;
  font-weight: 950;
  line-height: 1;
}

.guidance-copy strong,
.guidance-copy small,
.guidance-eta span,
.guidance-eta small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.guidance-copy strong {
  color: var(--text);
  font-size: 1.42rem;
  line-height: 1.1;
  font-weight: 950;
}

.guidance-copy small {
  color: #8ed8ff;
  font-size: 0.94rem;
  font-weight: 850;
}

.guidance-eta {
  min-width: 86px;
  text-align: right;
}

.guidance-eta span {
  color: var(--text);
  font-weight: 950;
}

.guidance-eta small {
  color: var(--text-muted);
  font-size: 0.74rem;
}

.cancel-route-button {
  min-height: 25px;
  margin-top: 5px;
  padding: 3px 7px;
  border: 1px solid rgba(255, 93, 82, 0.55);
  border-radius: 7px;
  background: rgba(255, 93, 82, 0.1);
  color: #ff9189;
  cursor: pointer;
  font: inherit;
  font-size: 0.67rem;
  font-weight: 850;
  pointer-events: auto;
}

.cancel-route-button:hover,
.cancel-route-button:focus-visible {
  background: rgba(255, 93, 82, 0.2);
  color: #fff;
  outline: none;
}

.route-card.collapsed {
  width: min(300px, calc(100vw - 28px));
}

.route-card-head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.menu-btn {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid var(--nav-border);
  background: var(--nav-surface);
  color: var(--text);
  cursor: pointer;
  flex: 0 0 auto;
}

.route-card h2 {
  margin: 0;
  font-size: 1.18rem;
  line-height: 1.15;
}

.route-card p {
  margin: 3px 0 0;
  color: var(--text-muted);
  font-size: 0.88rem;
}

.route-details {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.destination-search-trigger {
  min-height: 44px;
  border: 1px solid rgba(53, 213, 255, 0.36);
  border-radius: 14px;
  background: rgba(53, 213, 255, 0.1);
  color: var(--accent-2);
  cursor: pointer;
  font-weight: 900;
}

.destination-search-trigger:hover {
  background: rgba(53, 213, 255, 0.16);
}

.search-scope {
  position: relative;
}

.search-scope-trigger {
  width: 100%;
  min-height: 42px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 12px;
  border: 1px solid var(--nav-border);
  border-radius: 12px;
  background: var(--nav-surface);
  color: var(--text);
  cursor: pointer;
  text-align: left;
}

.search-scope-trigger span,
.search-scope-menu label span {
  color: var(--text-muted);
  font-size: 0.7rem;
  font-weight: 850;
  text-transform: uppercase;
}

.search-scope-trigger strong {
  min-width: 0;
  overflow: hidden;
  color: var(--accent-2);
  font-size: 0.9rem;
  font-weight: 900;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-scope-menu {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  right: 0;
  z-index: 20;
  display: grid;
  gap: 8px;
  padding: 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 14px;
  background: rgba(7, 10, 15, 0.98);
  box-shadow: 0 22px 56px -24px rgba(0, 0, 0, 0.85);
}

.search-scope-menu button,
.search-scope-menu select {
  width: 100%;
  min-height: 36px;
  border: 1px solid var(--nav-border);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.055);
  color: var(--text);
  font: inherit;
}

.search-scope-menu button {
  cursor: pointer;
  font-weight: 850;
  text-align: center;
}

.search-scope-menu button.active,
.search-scope-menu button:hover,
.search-scope-menu select:focus {
  border-color: rgba(53, 213, 255, 0.48);
  outline: none;
  background: rgba(53, 213, 255, 0.12);
}

.search-scope-menu label {
  display: grid;
  gap: 5px;
}

.search-scope-menu select {
  padding: 0 9px;
  cursor: pointer;
}

.top-routes {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.top-routes-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--nav-border);
  border-radius: 12px;
  background: var(--nav-surface);
  color: var(--text);
  cursor: pointer;
  font-weight: 850;
}

.top-routes-trigger strong {
  display: grid;
  width: 26px;
  height: 26px;
  place-items: center;
  border-radius: 50%;
  background: rgba(53, 213, 255, 0.12);
  color: var(--accent-2);
  line-height: 1;
}

.top-routes-list {
  display: grid;
  gap: 7px;
}

.top-route-option {
  display: flex;
  align-items: stretch;
  min-height: 38px;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.055);
}

.top-route-name {
  min-width: 0;
  flex: 1;
  padding: 8px 11px;
  border: 0;
  background: transparent;
  color: var(--text);
  cursor: pointer;
  font-weight: 800;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.remove-top-route {
  width: 38px;
  border: 0;
  border-left: 1px solid rgba(255, 255, 255, 0.12);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 1.3rem;
  line-height: 1;
}

.top-routes-trigger:hover,
.top-route-option:focus-within,
.top-route-option:hover {
  border-color: rgba(53, 213, 255, 0.4);
  background: rgba(53, 213, 255, 0.12);
}

.remove-top-route:hover,
.remove-top-route:focus-visible {
  background: rgba(255, 93, 82, 0.16);
  color: var(--danger);
  outline: none;
}

.route-inputs {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.route-line {
  display: grid;
  grid-template-columns: 16px 1fr;
  gap: 10px;
  align-items: center;
  min-height: 42px;
  padding: 9px 11px;
  background: var(--nav-surface);
  border: 1px solid var(--nav-border);
  border-radius: 12px;
}

.route-line span {
  width: 12px;
  height: 12px;
  border-radius: 50%;
}

.route-line.origin span {
  background: var(--accent-2);
  box-shadow: 0 0 14px rgba(53, 213, 255, 0.45);
}

.route-line.destination span {
  background: var(--danger);
  box-shadow: 0 0 14px rgba(255, 93, 82, 0.45);
}

.route-line strong {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 0.92rem;
}

.route-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.route-stats div {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 10px;
  border-radius: 12px;
  background: var(--nav-surface);
  border: 1px solid var(--nav-border);
}

.route-stats span {
  color: var(--text);
  font-weight: 900;
  font-size: 1.25rem;
  line-height: 1;
}

.route-stats small {
  color: var(--text-muted);
  font-size: 0.7rem;
  text-transform: uppercase;
}

.route-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.route-badges span {
  border-radius: 999px;
  background: var(--nav-surface);
  border: 1px solid var(--nav-border);
  padding: 4px 9px;
  font-size: 0.74rem;
  color: var(--text);
}

.route-note {
  font-size: 0.78rem !important;
  color: var(--text-muted) !important;
}

.bottom-route-strip {
  position: fixed;
  left: 50%;
  bottom: 14px;
  z-index: 920;
  box-sizing: border-box;
  width: min(640px, calc(100vw - 560px));
  max-width: calc(100vw - 24px);
  min-width: 420px;
  transform: translateX(-50%);
  pointer-events: auto;
}

.bottom-route-strip.moved {
  transform: none;
}

.bottom-route-strip.minimized {
  width: min(430px, calc(100vw - 28px));
  max-width: calc(100vw - 24px);
  min-width: 300px;
}

.route-strip-drag,
.route-strip-toggle {
  position: absolute;
  top: -14px;
  z-index: 921;
  display: grid;
  width: 34px;
  height: 30px;
  place-content: center;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 12px;
  background: rgba(9, 12, 18, 0.94);
  color: var(--text-muted);
  box-shadow: var(--nav-shadow);
  cursor: grab;
  touch-action: none;
}

.route-strip-drag {
  right: 56px;
  grid-template-columns: repeat(3, 4px);
  grid-template-rows: repeat(2, 4px);
  gap: 3px;
}

.route-strip-toggle {
  right: 16px;
  color: var(--text);
  cursor: pointer;
  font-size: 1.25rem;
  font-weight: 950;
  line-height: 1;
}

.route-strip-drag span,
.route-strip-drag::before,
.route-strip-drag::after {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
}

.route-strip-drag:active {
  cursor: grabbing;
}

.route-strip-toggle:hover {
  border-color: rgba(53, 213, 255, 0.46);
  color: var(--accent-2);
}

@media (max-width: 860px) {
  .page {
    /* Algunos WKWebView no entregan safe-area-inset hasta que la app se
       reinstala/sincroniza. Esta reserva mínima mantiene la UI fuera de la
       Dynamic Island y del gesto Home incluso en ese caso. */
    --safe-area-top: max(env(safe-area-inset-top, 0px), 58px);
    --safe-area-bottom: max(env(safe-area-inset-bottom, 0px), 30px);
  }

  .nav-topbar {
    top: calc(10px + var(--safe-area-top));
    left: 10px;
    right: 10px;
  }

  .nav-instruments {
    top: calc(70px + var(--safe-area-top));
    left: auto;
    right: 10px;
    transform: none;
    flex-direction: column;
  }

  .page.navigation-active .nav-instruments {
    display: none;
  }

  .instrument {
    min-width: 104px;
    padding: 7px 10px;
  }

  .instrument strong {
    font-size: 0.94rem;
  }

  .route-card {
    top: calc(176px + var(--safe-area-top));
    left: 10px;
    right: 10px;
    width: auto;
    max-height: calc(100svh - 314px - var(--safe-area-top) - var(--safe-area-bottom));
    overflow-y: auto;
    padding: 12px;
    gap: 10px;
  }

  .route-card.collapsed {
    width: auto;
  }

  .route-card h2 {
    font-size: 1rem;
  }

  .route-card p {
    font-size: 0.82rem;
  }

  .route-details {
    gap: 10px;
  }

  .destination-search-trigger {
    min-height: 40px;
  }

  .route-line {
    min-height: 38px;
    padding: 8px 10px;
  }

  .route-stats {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .route-stats div {
    padding: 9px;
  }

  .route-stats span {
    font-size: 1.06rem;
  }

  .bottom-route-strip {
    display: none;
  }

  .guidance-card {
    /* Deja libre la barra nativa y conserva separación táctil con el header. */
    top: calc(68px + var(--safe-area-top));
    left: 10px;
    right: 10px;
    width: auto;
    transform: none;
    grid-template-columns: 48px minmax(0, 1fr) auto;
    gap: 8px;
    min-height: 64px;
    padding: 8px 10px 8px 8px;
    border-radius: 18px;
  }

  .guidance-icon {
    width: 48px;
    height: 48px;
    font-size: 1.9rem;
  }

  .guidance-copy strong {
    font-size: 1.18rem;
  }

  .guidance-eta {
    display: block;
    min-width: 66px;
    font-variant-numeric: tabular-nums;
  }

  .guidance-eta span {
    font-size: 0.88rem;
  }

  .guidance-eta small {
    font-size: 0.66rem;
  }

  .cancel-route-button {
    min-height: 30px;
    margin-top: 3px;
    padding: 4px 6px;
    font-size: 0.62rem;
  }

  .page.driving-mode .guidance-card {
    top: calc(10px + var(--safe-area-top));
    width: auto;
  }
}
</style>
