<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch, nextTick } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { useTripMap } from '../composables/useTripMap'
import { useTripStore } from '../store/trip'
import { reverseGeocode as nominatimReverse } from '../services/geocoding'
import { getRoute as osrmGetRoute } from '../services/routing'
import { getContextualPosition, locationPermissionMessage } from '../composables/locationPermission'
import {
  enabledPoiCategories,
  fetchMapPois,
  nearestPoisByCategory,
  sanitizePoiFilters,
} from '../services/mapPois'

/**
 * Componente de render del mapa.
 *
 * Migrado a Leaflet + OpenStreetMap. Sin keys, sin providers pagos.
 * Comportamiento:
 *  - Click en el mapa → reverse-geocoding + cálculo de ruta previa.
 *  - Emite `destination-preview` con { name, lat, lon, distanceMeters,
 *    durationSeconds } para que App.vue muestre el modal de confirmación.
 *  - Si el usuario confirma, App.vue llama a `useTrip.startTrip({ to })`,
 *    que setea la ruta oficial y dispara el watch de `trip.route` que
 *    dibuja la polyline definitiva.
 */
const props = defineProps({
  vehicleIcon: { type: String, default: '/car-icon.svg' },
  poiFilters: { type: Object, default: () => ({}) },
  savedMarkers: { type: Array, default: () => [] },
})
const emit = defineEmits(['open-settings', 'destination-preview', 'toggle-driving-mode', 'saved-marker-selected'])

const trip = useTripStore()
const {
  map,
  isLoading,
  error,
  createMap,
  flyTo,
  resize,
  drawRoute,
  clearRouteLayer,
  updateCarPosition,
  setVehicleIcon,
  clearCarMarker,
  centerOn,
  centerOnCar,
  focusNavigationView,
  showRouteOverview,
  setPreview,
  clearPreview,
  renderPois,
  clearPois,
  renderSavedMarkers,
  onMapClick,
  onCarDrag,
} = useTripMap()

watch(
  () => props.vehicleIcon,
  (icon) => setVehicleIcon(icon),
  { immediate: true },
)

const isFullscreen = ref(false)
const mapContainer = ref(null)
const mapNotice = ref('')
const isCompactViewport = ref(false)
const controlsPosition = useLocalStorage('coderzay:map-controls-position', null, {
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
let noticeTimer = null
let followMode = 'guide'
let controlsDragging = false
let controlsDragOffset = { x: 0, y: 0 }
let poiAbortController = null
let poiRefreshTimer = null
let poiRequestToken = 0
let mapPoiMoveHandler = null
let lastPoiGpsBucket = ''
let controlsObstacleObserver = null
let controlsLayoutFrame = null
const poiCache = new Map()
const POI_CACHE_TTL_MS = 60_000
const POI_FALLBACK_RADIUS_METERS = 30_000
const CONTROL_CLEARANCE = 12
const CONTROL_OBSTACLE_SELECTOR = [
  '.nav-topbar .brand',
  '.nav-topbar .nav-actions',
  '.nav-instruments',
  '.route-card',
  '.guidance-card',
  '.floating-banner',
].join(',')

const controlsStyle = computed(() => {
  if (isCompactViewport.value) return {}
  const p = controlsPosition.value
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return {}
  return {
    left: `${p.x}px`,
    top: `${p.y}px`,
    right: 'auto',
    bottom: 'auto',
    transform: 'none',
  }
})

const controlsOrientation = computed(() => {
  if (isCompactViewport.value) return 'horizontal'
  const p = controlsPosition.value
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return 'vertical'
  const sideZone = Math.max(160, window.innerWidth * 0.3)
  const centerX = p.x + 29
  const nearLeft = centerX <= sideZone
  const nearRight = centerX >= window.innerWidth - sideZone
  return nearLeft || nearRight ? 'vertical' : 'horizontal'
})

function updateViewportLayout() {
  // Coincide con el breakpoint donde App.vue convierte la tarjeta de ruta en
  // un panel de ancho completo. En ese rango no existe un lateral seguro.
  isCompactViewport.value = typeof window !== 'undefined' && window.innerWidth <= 860
}

function toggleFullscreen() {
  isFullscreen.value = !isFullscreen.value
  emit('toggle-driving-mode', isFullscreen.value)
  setTimeout(() => resize(), 50)
}

function toggleDrivingMode() {
  toggleFullscreen()
}

function exitFullscreen() {
  if (isFullscreen.value) {
    isFullscreen.value = false
    emit('toggle-driving-mode', false)
    setTimeout(() => resize(), 50)
  }
}

function zoomIn() {
  map.value?.zoomIn()
}

function zoomOut() {
  map.value?.zoomOut()
}

function clampControlsPosition(next) {
  const margin = 10
  const el = document.querySelector('.map-controls')
  const width = el?.offsetWidth || 58
  const height = el?.offsetHeight || 266
  const maxX = Math.max(margin, window.innerWidth - width - margin)
  const maxY = Math.max(margin, window.innerHeight - height - margin)
  const clampX = (value) => Math.min(Math.max(margin, value), maxX)
  const clampY = (value) => Math.min(Math.max(margin, value), maxY)
  const preferred = { x: clampX(next.x), y: clampY(next.y) }
  const obstacles = [...document.querySelectorAll(CONTROL_OBSTACLE_SELECTOR)]
    .map((obstacle) => obstacle.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => ({
      left: rect.left - CONTROL_CLEARANCE,
      right: rect.right + CONTROL_CLEARANCE,
      top: rect.top - CONTROL_CLEARANCE,
      bottom: rect.bottom + CONTROL_CLEARANCE,
    }))

  const overlapsObstacle = ({ x, y }) => obstacles.some((obstacle) => (
    x < obstacle.right
    && x + width > obstacle.left
    && y < obstacle.bottom
    && y + height > obstacle.top
  ))
  if (!overlapsObstacle(preferred)) return preferred

  const xCandidates = new Set([preferred.x, margin, maxX])
  const yCandidates = new Set([preferred.y, margin, maxY])
  for (const obstacle of obstacles) {
    xCandidates.add(clampX(obstacle.left - width))
    xCandidates.add(clampX(obstacle.right))
    yCandidates.add(clampY(obstacle.top - height))
    yCandidates.add(clampY(obstacle.bottom))
  }

  const candidates = []
  for (const x of xCandidates) {
    for (const y of yCandidates) {
      const candidate = { x, y }
      if (!overlapsObstacle(candidate)) candidates.push(candidate)
    }
  }
  candidates.sort((a, b) => (
    ((a.x - preferred.x) ** 2 + (a.y - preferred.y) ** 2)
    - ((b.x - preferred.x) ** 2 + (b.y - preferred.y) ** 2)
  ))
  return candidates[0] || preferred
}

function startControlsDrag(event) {
  if (isCompactViewport.value) return
  if (event.button != null && event.button !== 0) return
  const shell = event.currentTarget.closest('.map-controls')
  const rect = shell.getBoundingClientRect()
  controlsDragging = true
  controlsDragOffset = {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  }
  shell.setPointerCapture?.(event.pointerId)
  document.body.classList.add('widget-dragging')
  event.preventDefault()
}

function onControlsPointerMove(event) {
  if (!controlsDragging) return
  controlsPosition.value = clampControlsPosition({
    x: event.clientX - controlsDragOffset.x,
    y: event.clientY - controlsDragOffset.y,
  })
}

function stopControlsDrag() {
  if (!controlsDragging) return
  controlsDragging = false
  document.body.classList.remove('widget-dragging')
  requestAnimationFrame(keepControlsInViewport)
}

function keepControlsInViewport() {
  if (isCompactViewport.value || !controlsPosition.value) return
  controlsPosition.value = clampControlsPosition(controlsPosition.value)
}

function scheduleControlsLayoutCheck() {
  if (controlsLayoutFrame) cancelAnimationFrame(controlsLayoutFrame)
  controlsLayoutFrame = requestAnimationFrame(() => {
    controlsLayoutFrame = null
    keepControlsInViewport()
  })
}

function observeControlObstacles() {
  controlsObstacleObserver?.disconnect()
  if (typeof ResizeObserver === 'undefined') {
    scheduleControlsLayoutCheck()
    return
  }
  controlsObstacleObserver = new ResizeObserver(scheduleControlsLayoutCheck)
  document.querySelectorAll(CONTROL_OBSTACLE_SELECTOR).forEach((element) => {
    controlsObstacleObserver.observe(element)
  })
  const controls = document.querySelector('.map-controls')
  if (controls) controlsObstacleObserver.observe(controls)
  scheduleControlsLayoutCheck()
}

function showMapNotice(message) {
  mapNotice.value = message
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    mapNotice.value = ''
  }, 3200)
}

function poiSearchOrigin() {
  if (Number.isFinite(trip.lastPosition?.lat) && Number.isFinite(trip.lastPosition?.lon)) {
    return { lat: trip.lastPosition.lat, lon: trip.lastPosition.lon }
  }
  const center = map.value?.getCenter()
  return center ? { lat: center.lat, lon: center.lng } : null
}

function poiCacheKey(bounds, categories, fallback = false) {
  if (fallback) return `${categories.join(',')}|near|${bounds.getCenter().lat.toFixed(2)}|${bounds.getCenter().lng.toFixed(2)}|${POI_FALLBACK_RADIUS_METERS}`
  return `${categories.join(',')}|${bounds.getSouth().toFixed(3)}|${bounds.getWest().toFixed(3)}|${bounds.getNorth().toFixed(3)}|${bounds.getEast().toFixed(3)}`
}

function schedulePoiRefresh() {
  if (poiRefreshTimer) clearTimeout(poiRefreshTimer)
  poiRefreshTimer = setTimeout(refreshVisiblePois, 240)
}

async function refreshVisiblePois() {
  const origin = poiSearchOrigin()
  const bounds = map.value?.getBounds?.()
  const categories = enabledPoiCategories(sanitizePoiFilters(props.poiFilters))
  if (!origin || !bounds || !categories.length) {
    poiAbortController?.abort()
    clearPois()
    return
  }

  // A broad viewport must still show useful places. The server protects its
  // wide-area limit, so gracefully fall back to POIs around the map center.
  const broadView = Math.abs(bounds.getNorth() - bounds.getSouth()) > 0.18 || Math.abs(bounds.getEast() - bounds.getWest()) > 0.18
  const cacheKey = poiCacheKey(bounds, categories, broadView)
  const cached = poiCache.get(cacheKey)
  if (cached && Date.now() - cached.createdAt < POI_CACHE_TTL_MS) {
    const featuredIds = nearestPoisByCategory(cached.pois, origin).map((poi) => poi.id)
    renderPois(cached.pois, handlePoiSelection, { featuredIds })
    return
  }

  poiRequestToken += 1
  const token = poiRequestToken
  poiAbortController?.abort()
  poiAbortController = new AbortController()
  showMapNotice('Buscando lugares en el mapa…')
  try {
    const pois = await fetchMapPois({
      ...(broadView
        ? { center: { lat: bounds.getCenter().lat, lon: bounds.getCenter().lng }, radiusMeters: POI_FALLBACK_RADIUS_METERS }
        : { bounds: { south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast() } }),
      categories,
      signal: poiAbortController.signal,
    })
    if (token !== poiRequestToken) return
    poiCache.set(cacheKey, { createdAt: Date.now(), pois })
    if (poiCache.size > 40) poiCache.delete(poiCache.keys().next().value)
    const featuredIds = nearestPoisByCategory(pois, origin).map((poi) => poi.id)
    renderPois(pois, handlePoiSelection, { featuredIds })
    if (broadView) showMapNotice('Mostrando lugares destacados cerca del centro. Acercá el mapa para explorar más.')
  } catch (err) {
    if (err?.name !== 'AbortError' && token === poiRequestToken) {
      clearPois()
      showMapNotice('No pude cargar los lugares cercanos. Revisa la conexión e inténtalo nuevamente.')
    }
  }
}

function browserPosition() {
  return getContextualPosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 })
}

async function focusCurrentLocation() {
  followMode = 'guide'
  try {
    const pos = await browserPosition()
    const next = {
      lat: pos.coords.latitude,
      lon: pos.coords.longitude,
      accuracy: pos.coords.accuracy,
      speed: pos.coords.speed,
      heading: pos.coords.heading,
      timestamp: Date.now(),
    }
    trip.setPosition(next)
    updateCarPosition(next)
    centerOn(next.lat, next.lon, 17)
  } catch (err) {
    const p = trip.lastPosition
    if (p) {
      centerOn(p.lat, p.lon, 17)
    } else {
      centerOnCar(17)
    }
    showMapNotice(
      locationPermissionMessage(err),
    )
  }
}

function focusGuidance() {
  followMode = 'guide'
  if (trip.lastPosition) {
    panToGps(true)
    return
  }
  if (trip.active && trip.route) {
    focusNavigationView({ origin: trip.origin, route: trip.route })
    return
  }
  focusCurrentLocation()
}

function viewFullRoute() {
  if (!trip.route) return
  followMode = 'overview'
  showRouteOverview({
    origin: trip.origin || trip.lastPosition,
    destination: trip.destination,
    waypoints: trip.waypoints,
    route: trip.route,
  })
}

function onKeydown(e) {
  if (e.key === 'f' || e.key === 'F') {
    if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA') {
      e.preventDefault()
      toggleFullscreen()
    }
  } else if (e.key === 'Escape') {
    exitFullscreen()
  }
}

watch(
  () => mapContainer.value,
  (container) => {
    if (container && !map.value) {
      const instance = createMap(container)
      instance?.on('dragstart zoomstart', () => {
        followMode = 'manual'
      })
      mapPoiMoveHandler = () => schedulePoiRefresh()
      instance?.on('moveend', mapPoiMoveHandler)
      instance?.on('zoomend', mapPoiMoveHandler)
      // Si al crear el mapa ya hay una posición del usuario (porque
      // useInitialLocation corrió antes), centramos ahí en lugar del
      // default CDMX.
      if (trip.lastPosition) {
        centerOn(trip.lastPosition.lat, trip.lastPosition.lon, 14)
      }
      if (trip.active && trip.route) {
        drawRoute({
          origin: trip.origin,
          destination: trip.destination,
          waypoints: trip.waypoints,
          route: trip.route,
        })
        if (trip.lastPosition) updateCarPosition(trip.lastPosition)
        // startFollow centra la cámara en el GPS actual. No animamos primero
        // hacia el origen de la ruta, que puede estar detrás del vehículo.
        startFollow()
      }
      // Habilita el handler de click para fijar destino.
      onMapClick(handleMapClick)
      // Habilita el handler de drag del car marker para mover manualmente
      // la posición. Pausa el tracking GPS y actualiza lastPosition.
      onCarDrag(handleCarDrag)
      schedulePoiRefresh()
    }
  },
  { immediate: true },
)

// === Click en el mapa → destino temporal + cálculo de ruta previa ===
let previewCalcToken = 0
let previewAbortController = null

/**
 * Maneja los eventos de drag del car marker.
 *   - 'start' → el usuario comenzó a arrastrar. Pausamos el tracking GPS
 *     y marcamos la posición como manual para que las updates de GPS
 *     no la pisen.
 *   - 'end' con { lat, lon } → soltó el marker. Actualizamos lastPosition
 *     con la nueva ubicación (sin tocar la ruta activa).
 */
function handleCarDrag(event, payload) {
  if (event === 'start') {
    trip.setPositionManual(true)
    return
  }
  if (event !== 'end' || !payload) return
  const { lat, lon } = payload
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return
  const point = {
    lat,
    lon,
    accuracy: null,
    speed: null,
    heading: null,
    timestamp: Date.now(),
  }
  trip.setPosition(point)
  // Marcamos como manual para que el watcher de lastPosition no fuerce
  // un re-centrado violento. La posición manual gana hasta que el usuario
  // toque "volver a mi GPS".
  trip.setPositionManual(true)
}
async function handleMapClick({ lat, lon, name: poiName = '', address: poiAddress = '' }) {
  // Un toque en el mapa siempre abre el modal de destino, incluso cuando no
  // hay un POI con nombre. Desde ahí el usuario elige: iniciar viaje, agregar
  // como parada o guardar el punto. Saltarse este paso para "ahorrar" el
  // reverse geocoding le quitaba al usuario la opción de iniciar viaje desde
  // un punto arbitrario del mapa.
  // Cancela cualquier preview pendiente (el último click gana).
  previewCalcToken += 1
  const myToken = previewCalcToken
  previewAbortController?.abort()
  previewAbortController = new AbortController()
  const { signal } = previewAbortController

  // Reverse geocoding para tener un nombre corto del lugar.
  // Nominatim devuelve:
  //   - shortName: nombre del POI/negocio (ej: "Maxi Despensa")
  //   - fullAddress: dirección completa (ej: "Maxi Despensa, Carretera del Litoral, ...")
  // Para la UI mostramos el nombre corto; para la IA mandamos el corto + dirección
  // completa + municipio, para que pueda buscar info del negocio específico.
  let name = poiName || 'Destino seleccionado'
  let fullAddress = poiAddress
  let municipality = ''
  if (!poiName) {
    try {
      const place = await nominatimReverse({ lat, lon, signal })
      if (myToken !== previewCalcToken) return
      if (place?.shortName) name = place.shortName
      else if (place?.fullAddress) name = place.fullAddress.split(',')[0]
      fullAddress = place?.fullAddress || ''
      municipality = place?.municipality || ''
    } catch {
      /* sin red / sin match: dejamos el nombre genérico */
    }
  }

  setPreview({
    lat,
    lon,
    label: name,
    onDrag: ({ lat: newLat, lon: newLon }) => {
      // El usuario arrastró el pin a otra posición. Re-evaluamos el destino
      // como si fuera un click nuevo, pero sin disparar otro `mapClick`
      // (eso evitaría un loop).
      handleMapClick({ lat: newLat, lon: newLon })
    },
  })

  // Cálculo de ruta previa para mostrar distancia + ETA en el modal.
  let distanceMeters = 0
  let durationSeconds = 0
  let routeAvailable = false
  const origin = trip.lastPosition || trip.origin
  if (origin) {
    try {
      const route = await osrmGetRoute({
        origin: { lat: origin.lat, lon: origin.lon },
        destination: { lat, lon },
        waypoints: [],
        signal,
      })
      if (myToken !== previewCalcToken) return
      distanceMeters = route?.distance ?? 0
      durationSeconds = route?.durationSeconds ?? 0
      routeAvailable = !!route
    } catch {
      /* si OSRM falla, el modal muestra estimación no disponible */
    }
  }

  if (myToken !== previewCalcToken) return
  emit('destination-preview', {
    name, // nombre corto (para mostrar en el modal)
    fullAddress, // dirección completa (para contexto)
    municipality, // para restringir la búsqueda de la IA
    lat,
    lon,
    distanceMeters,
    durationSeconds,
    routeAvailable,
  })
}

function handlePoiSelection(poi) {
  map.value?.closePopup()
  handleMapClick({
    lat: poi.lat,
    lon: poi.lon,
    name: poi.name,
    address: poi.address,
  })
}

function handleSavedMarkerSelection(marker) { emit('saved-marker-selected', marker) }

/**
 * El usuario tocó "Volver a mi GPS". Salimos del modo manual: la próxima
 * update de GPS va a sobrescribir lastPosition y recentra el mapa.
 * Forzamos una única lectura inmediata de GPS para no esperar al próximo
 * ciclo (que puede ser hasta 3m si el usuario está parado).
 */
function recenterOnGps() {
  trip.setPositionManual(false)
  // Pedimos un fix puntual de alta precisión; al éxito, updateCarPosition
  // y setPosition en el watcher pintan el marker en la posición real.
  getContextualPosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 0 })
    .then((pos) => {
      if (!pos?.coords) return
      const point = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        accuracy: pos.coords.accuracy ?? null,
        speed: pos.coords.speed ?? null,
        heading: pos.coords.heading ?? null,
        timestamp: pos.timestamp || Date.now(),
      }
      trip.setPosition(point)
      updateCarPosition(point)
      centerOn(point.lat, point.lon, 17)
    })
    .catch((err) => {
      showMapNotice(locationPermissionMessage(err))
    })
}

// Cuando el viaje arranca o se cancela, limpiamos el pin de preview.
watch(
  () => trip.active,
  (isActive) => {
    if (isActive) clearPreview()
    nextTick(observeControlObstacles)
  },
)

watch(isFullscreen, () => nextTick(observeControlObstacles))

watch(
  () => props.poiFilters,
  () => schedulePoiRefresh(),
  { deep: true },
)

watch(() => props.savedMarkers, (markers) => renderSavedMarkers(markers, handleSavedMarkerSelection), { deep: true })

// Cuando el viaje activo cambia, dibujamos/limpiamos la ruta.
watch(
  () => trip.route,
  (r) => {
    if (!map.value) return
    if (r) {
      drawRoute({
        origin: trip.origin,
        destination: trip.destination,
        waypoints: trip.waypoints,
        route: r,
      })
    } else {
      clearRouteLayer()
    }
  },
  { immediate: true },
)

watch(
  () => trip.active,
  (isActive) => {
    if (!isActive && map.value) {
      clearRouteLayer()
      // Al cancelar conservamos la última ubicación como punto de partida
      // para una nueva navegación; solo quitamos el auto si no hay GPS.
      if (!trip.lastPosition) clearCarMarker()
      stopFollow()
    } else if (isActive) {
      startFollow()
    }
  },
)

// === Posición del usuario → marker del carro ===
//
// Estrategia: cuando el mapa está listo, sincronizamos con la última posición
// conocida. Después, cada actualización de `lastPosition` también sincroniza.
//
// Hay un orden de inicialización tricky:
//   1. App.vue monta useInitialLocation (pide GPS al navegador).
//   2. TripMap.vue monta, crea el mapa (map.value pasa de null a instance).
//   3. La respuesta de GPS llega y setea trip.lastPosition.
// Si el paso 3 ocurre antes que el 2, el primer watcher (lastPosition) corre
// pero el mapa aún no existe → updateCarPosition no hace nada. El segundo
// watcher (map.value) lo rescata cuando el mapa se materializa. Pero si ambos
// watchers fallan en reaccionar (por timing muy ajustado), el carro nunca
// aparece. Por eso añadimos un fallback con nextTick + setTimeout.
function syncCarToPosition() {
  const p = trip.lastPosition
  if (!p || !map.value) return
  updateCarPosition({
    lat: p.lat,
    lon: p.lon,
    heading: p.heading,
  })
}

// Watcher 1: cuando se crea el mapa, sincronizamos con la posición que tengamos.
watch(
  () => map.value,
  (m) => {
    if (m) {
      // nextTick para asegurar que el DOM del marker se monte correctamente.
      nextTick(() => syncCarToPosition())
    }
  },
  { immediate: true },
)

// Watcher 2: cada cambio en `lastPosition` (live GPS, simulador).
watch(
  () => trip.lastPosition,
  (position) => {
    if (map.value) {
      nextTick(() => syncCarToPosition())
      const gpsBucket = Number.isFinite(position?.lat) && Number.isFinite(position?.lon)
        ? `${position.lat.toFixed(2)}:${position.lon.toFixed(2)}`
        : ''
      if (gpsBucket && gpsBucket !== lastPoiGpsBucket) {
        lastPoiGpsBucket = gpsBucket
        schedulePoiRefresh()
      }
      if (!hasCenteredOnInitialPosition && position?.lat && position?.lon) {
        hasCenteredOnInitialPosition = true
        centerOn(position.lat, position.lon, 15)
      }
      if (trip.active) panToGps(false)
    }
  },
  { deep: true },
)

// === Follow mode: el mapa persigue al GPS ===
//
// Cuando hay viaje activo, cada actualización de `lastPosition` mueve el mapa
// (con throttle) para mantener el marker visible. Sin esto, mover el GPS
// salta a otra parte del mundo (Chiapas) y el usuario pierde el contexto.
let followTimer = null
const FOLLOW_THROTTLE_MS = 800
let hasCenteredOnInitialPosition = false

function startFollow() {
  stopFollow()
  // Primer paneo inmediato: iniciar una ruta debe mirar al GPS actual, no al
  // origen calculado de la ruta.
  panToGps(true)
}

function stopFollow() {
  if (followTimer) {
    clearTimeout(followTimer)
    followTimer = null
  }
}

function panToGps(immediate) {
  if (followMode !== 'guide') return
  const m = map.value
  if (!m) return
  const p = trip.lastPosition
  if (!p) return
  // El umbral anterior era ~5 km: el marker avanzaba, pero el mapa no. Cada
  // muestra GPS mantiene el vehículo visible. Se limita a una cámara cada
  // 800 ms y se corta la animación previa para que no se acumule retraso.
  if (followTimer) return
  const moveCamera = () => {
    followTimer = null
    const current = trip.lastPosition
    if (followMode !== 'guide' || !map.value || !current) return
    map.value.stop()
    map.value.panTo([current.lat, current.lon], {
      animate: !immediate,
      duration: immediate ? 0 : 0.55,
      noMoveStart: true,
    })
  }
  if (immediate) moveCamera()
  else followTimer = setTimeout(moveCamera, FOLLOW_THROTTLE_MS)
}

onMounted(() => {
  updateViewportLayout()
  renderSavedMarkers(props.savedMarkers, handleSavedMarkerSelection)
  if (typeof ResizeObserver !== 'undefined' && mapContainer.value) {
    const ro = new ResizeObserver(() => resize())
    ro.observe(mapContainer.value)
  }
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('pointermove', onControlsPointerMove)
  window.addEventListener('pointerup', stopControlsDrag)
  window.addEventListener('resize', updateViewportLayout)
  window.addEventListener('resize', keepControlsInViewport)
  nextTick(observeControlObstacles)
  // Fallback final: 1s después de montar, intentamos sincronizar el carro
  // una vez más. Cubre el caso en que la geolocalización aún no responde
  // cuando ambos watchers ya dispararon.
  setTimeout(() => syncCarToPosition(), 1000)
  // Segundo intento a 3s por si la geolocalización tarda (HTTPS / permisos).
  setTimeout(() => syncCarToPosition(), 3000)
})

onBeforeUnmount(() => {
  stopFollow()
  stopControlsDrag()
  previewAbortController?.abort()
  poiAbortController?.abort()
  if (poiRefreshTimer) clearTimeout(poiRefreshTimer)
  if (mapPoiMoveHandler && map.value) {
    map.value.off('moveend', mapPoiMoveHandler)
    map.value.off('zoomend', mapPoiMoveHandler)
  }
  if (noticeTimer) clearTimeout(noticeTimer)
  controlsObstacleObserver?.disconnect()
  controlsObstacleObserver = null
  if (controlsLayoutFrame) cancelAnimationFrame(controlsLayoutFrame)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pointermove', onControlsPointerMove)
  window.removeEventListener('pointerup', stopControlsDrag)
  window.removeEventListener('resize', updateViewportLayout)
  window.removeEventListener('resize', keepControlsInViewport)
})

defineExpose({ flyTo, centerOn, centerOnCar, focusCurrentLocation, focusGuidance, viewFullRoute, toggleDrivingMode, clearPreview, setPreview })
</script>

<template>
  <div :class="['map-wrap', { fullscreen: isFullscreen }]">
    <div ref="mapContainer" class="map" />

    <button
      class="fullscreen-btn"
      :title="isFullscreen ? 'Salir del modo conducción (Esc)' : 'Modo conducción (F)'"
      :aria-label="isFullscreen ? 'Salir del modo conducción' : 'Activar modo conducción'"
      :aria-pressed="isFullscreen"
      @click="toggleFullscreen"
    >
      {{ isFullscreen ? '⤡' : '⤢' }}
    </button>

    <div
      class="map-controls"
      :class="{ moved: controlsPosition && !isCompactViewport, horizontal: controlsOrientation === 'horizontal' }"
      :style="controlsStyle"
      aria-label="Controles de mapa"
    >
      <button
        type="button"
        class="map-controls-drag"
        title="Mover controles"
        aria-label="Mover controles"
        @pointerdown="startControlsDrag"
      >
        <span />
        <span />
        <span />
      </button>
      <button
        type="button"
        class="map-controls-location"
        title="Centrar mi ubicación"
        aria-label="Centrar mi ubicación"
        @click="focusCurrentLocation"
      >
        ⌖
      </button>
      <button type="button" title="Vista de guía" aria-label="Vista de guía" @click="focusGuidance">
        ➤
      </button>
      <button
        type="button"
        title="Ver ruta completa"
        aria-label="Ver ruta completa"
        :disabled="!trip.route"
        @click="viewFullRoute"
      >
        ⌁
      </button>
      <span class="control-divider" aria-hidden="true"></span>
      <button type="button" title="Acercar" aria-label="Acercar" @click="zoomIn">+</button>
      <button type="button" title="Alejar" aria-label="Alejar" @click="zoomOut">−</button>
    </div>

    <div v-if="isFullscreen" class="fs-hint">Modo conducción · F / Esc</div>
    <div v-if="mapNotice" class="map-notice" role="status">{{ mapNotice }}</div>

    <button
      v-if="trip.isPositionManual"
      type="button"
      class="recenter-fab"
      aria-label="Volver a mi GPS"
      @click="recenterOnGps"
    >
      ◎
      <span class="recenter-fab-label">Volver a mi GPS</span>
    </button>

    <div v-if="isLoading" class="status">Cargando mapa…</div>
    <div v-if="error" class="status error">{{ error }}</div>
  </div>
</template>

<style scoped>
.map-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 320px;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  transition: all 0.2s ease;
}

.map-wrap.nav-map {
  position: fixed;
  inset: 0;
  z-index: 0;
  width: 100vw;
  height: 100svh;
  min-height: 100svh;
  border: 0;
  border-radius: 0;
}

.map-wrap.fullscreen {
  position: fixed;
  inset: 0;
  z-index: 200;
  border-radius: 0;
  height: 100vh;
  min-height: 100vh;
}

.map {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.recenter-fab {
  position: absolute;
  left: 50%;
  bottom: calc(124px + var(--assistant-clearance, 134px) + var(--safe-area-bottom, env(safe-area-inset-bottom, 0px)));
  transform: translateX(-50%);
  z-index: 920;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px 0 12px;
  min-height: 40px;
  border-radius: 999px;
  border: 1px solid var(--accent-2);
  background: rgba(53, 213, 255, 0.18);
  color: var(--text);
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
  backdrop-filter: blur(6px);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
  animation: cz-recenter-pulse 1.8s ease-in-out infinite;
}
.recenter-fab:hover {
  background: rgba(53, 213, 255, 0.32);
}
.recenter-fab-label {
  white-space: nowrap;
}
@keyframes cz-recenter-pulse {
  0%, 100% { box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35), 0 0 0 0 rgba(53, 213, 255, 0.4); }
  50% { box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35), 0 0 0 8px rgba(53, 213, 255, 0); }
}

.fullscreen-btn {
  position: absolute;
  top: calc(14px + var(--safe-area-top, env(safe-area-inset-top, 0px)));
  right: 10px;
  z-index: 900;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-elevated) 95%, transparent);
  color: var(--text);
  cursor: pointer;
  font-size: 1.1rem;
  display: grid;
  place-items: center;
  backdrop-filter: blur(6px);
}

.fullscreen-btn:hover {
  background: var(--bg-elevated);
}

.map-wrap:not(.fullscreen) .fullscreen-btn {
  /* El acceso principal se encuentra junto al engranaje en la barra superior. */
  display: none;
}

.map-controls {
  position: absolute;
  right: 16px;
  top: calc(138px + var(--safe-area-top, env(safe-area-inset-top, 0px)));
  z-index: 900;
  display: grid;
  gap: 7px;
  padding: 7px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 14px;
  background:
    linear-gradient(180deg, rgba(18, 22, 32, 0.92), rgba(7, 10, 16, 0.94)),
    var(--bg-elevated);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(12px);
  pointer-events: auto;
}

.map-controls.horizontal {
  display: flex;
  align-items: center;
}

.map-controls button {
  flex: 0 0 auto;
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.08);
  color: var(--text);
  cursor: pointer;
  font: inherit;
  font-size: 1.2rem;
  font-weight: 900;
  line-height: 1;
  transition:
    transform 0.12s ease,
    border-color 0.12s ease,
    background 0.12s ease;
}

.map-controls-drag {
  display: grid !important;
  grid-template-columns: repeat(3, 4px);
  grid-template-rows: repeat(2, 4px);
  gap: 3px;
  place-content: center;
  cursor: grab !important;
  color: var(--text-muted);
  touch-action: none;
}

.map-controls-drag span,
.map-controls-drag::before,
.map-controls-drag::after {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
}

.map-controls-drag:active {
  cursor: grabbing !important;
}

.map-controls button:hover:not(:disabled) {
  transform: translateY(-1px);
  border-color: rgba(53, 213, 255, 0.52);
  background: rgba(53, 213, 255, 0.14);
}

.map-controls button:active:not(:disabled) {
  transform: translateY(0) scale(0.96);
}

.map-controls button:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.map-controls-location {
  color: var(--accent-2) !important;
  font-size: 1.42rem !important;
}

.control-divider {
  height: 1px;
  margin: 2px 4px;
  background: rgba(255, 255, 255, 0.16);
}

.map-controls.horizontal .control-divider {
  width: 1px;
  height: 28px;
  margin: 4px 2px;
}

@media (max-width: 860px) {
  .map-controls-drag {
    display: none !important;
  }

  .map-controls:not(.moved) {
    left: 50%;
    right: auto;
    top: auto;
    /* Se adapta a la altura real del asistente, incluido su panel expandido. */
    bottom: calc(var(--assistant-clearance, 134px) + var(--safe-area-bottom, env(safe-area-inset-bottom, 0px)));
    display: flex;
    padding: 6px;
    gap: 6px;
    transform: translateX(-50%);
  }

  .map-controls button {
    width: 42px;
    height: 42px;
    border-radius: 11px;
    font-size: 1.08rem;
  }

  .map-controls.moved:not(.horizontal) {
    display: grid;
  }

  .map-controls:not(.moved) .control-divider,
  .map-controls.horizontal .control-divider {
    width: 1px;
    height: 28px;
    margin: 5px 2px;
  }
}

:global(body.widget-dragging) {
  cursor: grabbing;
  user-select: none;
}

.fs-hint {
  position: absolute;
  top: calc(14px + var(--safe-area-top, env(safe-area-inset-top, 0px)));
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  background: color-mix(in srgb, var(--bg-elevated) 80%, transparent);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 0.75rem;
  color: var(--text-muted);
  backdrop-filter: blur(6px);
  pointer-events: none;
}

.map-notice {
  position: absolute;
  left: 50%;
  /* Arriba, debajo del nav-topbar, para no tapar el FAB de centrar ni la barra
     de navegación inferior. safe-area-top respeta la Dynamic Island en iPhone. */
  top: calc(96px + var(--safe-area-top, env(safe-area-inset-top, 0px)));
  z-index: 910;
  max-width: min(420px, calc(100vw - 28px));
  padding: 10px 14px;
  transform: translateX(-50%);
  border: 1px solid rgba(255, 138, 61, 0.46);
  border-radius: 12px;
  background: rgba(46, 22, 9, 0.9);
  color: #ffe2cf;
  box-shadow: var(--nav-shadow);
  backdrop-filter: blur(14px);
  font-size: 0.82rem;
  pointer-events: none;
}

@media (max-width: 720px) {
  /* Leaflet crea su atribución fuera del flujo del componente. Al desplazarla
     evitamos que el indicador Home la cubra en Capacitor/iPhone. */
  .map-wrap :deep(.leaflet-bottom) {
    bottom: var(--safe-area-bottom, env(safe-area-inset-bottom, 0px));
  }

  .map-notice {
    top: calc(88px + var(--safe-area-top, env(safe-area-inset-top, 0px)));
    font-size: 0.76rem;
  }
}

.status {
  position: absolute;
  bottom: calc(12px + var(--safe-area-bottom, env(safe-area-inset-bottom, 0px)));
  left: 12px;
  background: color-mix(in srgb, var(--bg-elevated) 90%, transparent);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 0.8rem;
  color: var(--text-muted);
  z-index: 910;
}

.status.error {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 40%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
</style>

<style>
/* Markers custom (divIcon) — globales porque Leaflet los inyecta fuera del scope. */
.cz-marker {
  background: transparent !important;
  border: none !important;
}
.cz-marker-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 3px solid white;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4);
}
.cz-marker-origin {
  background: #3f9e6d;
}
.cz-marker-destination {
  background: #e0733a;
}
.cz-marker-waypoint {
  width: 14px !important;
  height: 14px !important;
  background: #6c63ff;
}
.cz-marker-preview {
  background: #ff6b35;
  animation: cz-marker-pulse 1.2s ease-in-out infinite;
}
.cz-marker-draggable {
  cursor: grab;
}
.cz-marker-draggable:active {
  cursor: grabbing;
}
.cz-incident-marker {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--incident-color, #d9483d);
  color: white;
  border: 3px solid white;
  font-weight: 900;
  font-size: 0.85rem;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
}
.cz-poi-marker-shell,
.cz-poi-cluster-shell {
  background: transparent !important;
  border: 0 !important;
}
.cz-poi-marker {
  position: relative;
  display: grid;
  width: 42px;
  height: 42px;
  place-items: center;
  overflow: hidden;
  border: 2px solid rgba(255, 255, 255, 0.94);
  border-radius: 14px 14px 14px 4px;
  background: #111827;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.42);
  transform: rotate(-45deg);
}
.cz-poi-marker > * {
  transform: rotate(45deg);
}
.cz-poi-icon {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: 10px;
  background: #fff;
}
.cz-poi-icon img {
  display: block;
  width: 30px;
  height: 30px;
  object-fit: contain;
}
.cz-poi-glyph {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 10px;
  color: #fff;
  font-family: ui-rounded, "SF Pro Rounded", system-ui, sans-serif;
  font-size: 1.1rem;
  font-weight: 900;
}
.cz-poi-glyph svg {
  width: 20px;
  height: 20px;
  fill: currentColor;
}
.cz-poi-fuel { background: #f28c28; }
.cz-poi-restaurant { background: #db5a47; }
.cz-poi-pharmacy { background: #bd5bcf; }
.cz-poi-hotel { background: #5866cc; }
.cz-poi-supermarket { background: #238a69; }
.cz-poi-marker-label {
  position: absolute;
  top: 44px;
  left: 50%;
  max-width: 116px;
  overflow: hidden;
  padding: 2px 5px;
  border: 1px solid rgba(255, 255, 255, 0.82);
  border-radius: 999px;
  background: rgba(8, 12, 19, 0.88);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
  color: #fff;
  font-family: ui-rounded, "SF Pro Rounded", system-ui, sans-serif;
  font-size: 9px;
  font-weight: 800;
  line-height: 1.15;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translateX(-50%);
}
.cz-poi-marker-featured .cz-poi-marker {
  border-color: #69e5ff;
  box-shadow:
    0 0 0 4px rgba(53, 213, 255, 0.2),
    0 7px 18px rgba(0, 0, 0, 0.5);
}
.cz-poi-marker-featured .cz-poi-marker-label {
  border-color: rgba(105, 229, 255, 0.76);
  background: rgba(4, 27, 40, 0.94);
  color: #91edff;
}
.cz-poi-cluster {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  border: 3px solid #fff;
  border-radius: 50%;
  background: #143148;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
  color: #d9f8ff;
  font-family: ui-rounded, "SF Pro Rounded", system-ui, sans-serif;
  font-size: 0.78rem;
  font-weight: 900;
}
.cz-poi-popup-shell .leaflet-popup-content-wrapper,
.cz-poi-popup-shell .leaflet-popup-tip {
  background: #101722;
  color: #f7fbff;
}
.cz-poi-popup-shell .leaflet-popup-content-wrapper {
  border: 1px solid rgba(111, 218, 255, 0.34);
  border-radius: 14px;
  box-shadow: 0 14px 30px rgba(0, 0, 0, 0.4);
}
.cz-poi-popup-shell .leaflet-popup-content {
  margin: 12px 14px;
}
.cz-poi-popup-shell .leaflet-popup-close-button {
  color: #b9c8d5 !important;
}
.cz-poi-popup {
  display: grid;
  gap: 5px;
  min-width: 176px;
  font-family: ui-rounded, "SF Pro Rounded", system-ui, sans-serif;
}
.cz-poi-popup-category {
  color: #61d9ff;
  font-size: 0.65rem;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.cz-poi-popup strong {
  color: #fff;
  font-size: 0.88rem;
  line-height: 1.2;
}
.cz-poi-popup p {
  margin: 0;
  color: #b9c8d5;
  font-size: 0.72rem;
  line-height: 1.35;
}
.cz-poi-popup small {
  color: #91edff;
  font-size: 0.68rem;
  font-weight: 800;
}
.cz-poi-popup button {
  min-height: 32px;
  margin-top: 4px;
  border: 1px solid rgba(83, 216, 255, 0.56);
  border-radius: 9px;
  background: rgba(53, 213, 255, 0.14);
  color: #73e4ff;
  cursor: pointer;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 900;
}
.cz-poi-popup button:hover,
.cz-poi-popup button:focus-visible {
  background: rgba(53, 213, 255, 0.24);
  outline: none;
}

.cz-route-halo {
  filter: drop-shadow(0 3px 7px rgba(0, 0, 0, 0.26));
}
.cz-route-line {
  filter: drop-shadow(0 0 7px rgba(109, 45, 241, 0.38));
  stroke-dasharray: 22 14;
  animation: cz-route-flow 1.18s linear infinite;
}
@keyframes cz-route-flow {
  to {
    stroke-dashoffset: -36;
  }
}
@keyframes cz-marker-pulse {
  0%, 100% { transform: scale(1); box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4), 0 0 0 0 rgba(255, 107, 53, 0.5); }
  50% { transform: scale(1.15); box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4), 0 0 0 8px rgba(255, 107, 53, 0); }
}

/* === Marker de navegación === */
.cz-car-marker {
  background: transparent !important;
  border: none !important;
  position: relative;
  width: 80px !important;
  height: 50px !important;
  pointer-events: none; /* no bloquear clicks del mapa */
  overflow: visible;
}
.cz-car-inner {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  transition: transform 0.6s cubic-bezier(0.22, 0.61, 0.36, 1);
  will-change: transform;
}
.cz-car-inner img {
  width: 80px;
  height: 50px;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
  filter:
    drop-shadow(0 2px 0 rgba(255, 255, 255, 0.45))
    drop-shadow(0 10px 14px rgba(0, 0, 0, 0.46));
}

/* Botón custom de geolocalización (encaja con los controles default de Leaflet). */
.cz-locate-wrapper {
  display: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}
.cz-locate-btn {
  width: 30px;
  height: 30px;
  background: #fff;
  border: 2px solid rgba(0, 0, 0, 0.2);
  border-radius: 4px;
  cursor: pointer;
  font-size: 18px;
  line-height: 1;
  color: #333;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.1s ease;
}
.cz-locate-btn:hover {
  background: #f4f4f4;
}
.cz-locate-btn:active {
  transform: scale(0.92);
}
.cz-locate-btn.loading {
  background: #e8f0ff;
  color: #2dd4ff;
  animation: cz-locate-pulse 1s ease-in-out infinite;
}
@keyframes cz-locate-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 0 rgba(45, 212, 255, 0.5);
  }
  50% {
    box-shadow: 0 0 0 6px rgba(45, 212, 255, 0);
  }
}
.cz-locate-label {
  background: var(--bg-elevated);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 0.72rem;
  max-width: 220px;
  text-align: right;
  box-shadow: var(--shadow);
  line-height: 1.3;
}
</style>
