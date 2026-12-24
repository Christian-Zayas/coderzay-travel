import { onBeforeUnmount, ref, shallowRef } from 'vue'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import { getContextualPosition, locationPermissionMessage } from './locationPermission'
import { DEFAULT_VEHICLE_ICON, safeVehicleIcon } from '../services/vehicleIcon'
import { POI_ICON_ASSETS, categoryGlyph, categoryLabel } from '../services/mapPois'

/**
 * Composable para inicializar un mapa Leaflet con tiles de OpenStreetMap.
 *
 * API pública (compatible con la versión anterior de MapLibre):
 *   createMap(container)  → instancia L.Map
 *   flyTo({ lat, lon, zoom })
 *   fitBounds(points, { padding, maxZoom })
 *   drawRoute({ origin, destination, route, waypoints })
 *   clearRouteLayer()
 *   resize()
 *
 * Cero claves, cero providers pagos. Solo OpenStreetMap + Leaflet.
 */
export function useTripMap() {
  const map = shallowRef(null)
  const isLoading = ref(false)
  const error = ref('')
  const mapClickHandler = ref(null)
  const previewPin = shallowRef(null)
  const vehicleIcon = ref(DEFAULT_VEHICLE_ICON)
  let poiClusterGroup = null
  let poiFeaturedLayer = null
  let savedMarkersLayer = null

  // Centrado por defecto: Ciudad de México.
  // Zoom 13 muestra el centro de CDMX con calles y nombres.
  // Antes era 11 que solo mostraba el valle entero (se veía "lejos").
  const DEFAULT_CENTER = [19.4326, -99.1332] // Leaflet usa [lat, lon]
  const DEFAULT_ZOOM = 13

  /** Crea el mapa dentro de un contenedor HTML. Idempotente. */
  function createMap(container) {
    if (map.value) return map.value
    error.value = ''
    isLoading.value = true

    try {
      const instance = L.map(container, {
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        zoomControl: false, // lo agregamos manualmente para que esté a la derecha
        attributionControl: true,
      })

      // Capa base: OpenStreetMap. Sin keys, sin tokens, sin CORS.
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© OpenStreetMap contributors',
      }).addTo(instance)

      // Geolocalización: botón custom con feedback visible.
      //
      // Truco clave: L.DomEvent.disableClickPropagation + disableScrollPropagation
      // en el botón. Sin esto, Leaflet intercepta el click como "arrastre del mapa"
      // y nunca llega al onclick. Es un footgun conocido de Leaflet.
      //
      // El marker del usuario se gestiona en otro lado (updateCarPosition),
      // usando la imagen del carro. Aquí solo centramos el mapa en la posición.
      const locateBtn = L.Control.extend({
        options: { position: 'topright' },
        onAdd() {
          const container = L.DomUtil.create('div', 'cz-locate-wrapper')
          const btn = L.DomUtil.create('button', 'cz-locate-btn')
          btn.type = 'button'
          btn.title = 'Centrar en mi ubicación'
          btn.setAttribute('aria-label', 'Centrar en mi ubicación')
          btn.innerHTML = '◎'
          // Texto del estado (oculto, para screen readers / tooltip)
          const label = L.DomUtil.create('span', 'cz-locate-label')
          label.setAttribute('role', 'status')
          label.setAttribute('aria-live', 'polite')
          label.textContent = ''

          // CRÍTICO: deshabilitar la propagación de Leaflet.
          // Sin esto, Leaflet absorbe el click como "drag start" del mapa.
          L.DomEvent.disableClickPropagation(container)
          L.DomEvent.disableScrollPropagation(container)
          L.DomEvent.on(btn, 'click', L.DomEvent.stop)
          L.DomEvent.on(btn, 'click', (ev) => {
            L.DomEvent.stop(ev)
            btn.classList.add('loading')
            label.textContent = 'Buscando tu ubicación…'
            getContextualPosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 })
              .then((pos) => {
                btn.classList.remove('loading')
                label.textContent = 'Ubicación encontrada.'
                const lat = pos.coords.latitude
                const lng = pos.coords.longitude
                // Centra el mapa en la posición. El marker del carro se crea
                // y actualiza en otro lado (updateCarPosition) para mantener
                // una única fuente de verdad visual.
                instance.flyTo([lat, lng], 15, { duration: 1.2 })
                setTimeout(() => {
                  label.textContent = ''
                }, 3000)
              })
              .catch((err) => {
                btn.classList.remove('loading')
                label.textContent = locationPermissionMessage(err)
              })
          })

          container.appendChild(btn)
          container.appendChild(label)
          return container
        },
      })
      new locateBtn().addTo(instance)

      // Click en el mapa → fija un destino temporal.
      // El callback lo setea TripMap.vue desde fuera (lo guarda en un
      // callbackHandle para poder limpiarlo en onBeforeUnmount).
      instance.on('click', (e) => {
        const { lat, lng } = e.latlng
        if (typeof mapClickHandler.value === 'function') {
          mapClickHandler.value({ lat, lon: lng })
        }
      })

      map.value = instance
      if (import.meta.env.DEV) window.__coderzayMap = instance
      isLoading.value = false
      return instance
    } catch (err) {
      error.value = err.message || 'No pude inicializar el mapa.'
      isLoading.value = false
      return null
    }
  }

  /** Centra el mapa en unas coordenadas concretas. */
  function flyTo({ lat, lon, zoom = 14 }) {
    if (!map.value) return
    map.value.flyTo([lat, lon], zoom, { duration: 1.2 })
  }

  /** Re-centra el mapa en un viewport que abarque todos los puntos. */
  function fitBounds(points, { padding = [60, 60], maxZoom = 14 } = {}) {
    if (!map.value || !points?.length) return
    const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lon]))
    map.value.fitBounds(bounds, { padding, maxZoom, animate: true, duration: 1.2 })
  }

  /** Resize manual (útil si el contenedor cambia de tamaño). */
  function resize() {
    // invalidateSize se llama en el próximo tick para evitar race con transitions
    setTimeout(() => map.value?.invalidateSize(), 50)
  }

  /**
   * Dibuja la ruta y los markers de origen/destino/waypoints.
   * Reusa la misma firma que la versión MapLibre para no romper TripMap.vue.
   */
  const routePolyline = shallowRef(null)
  const routeHaloPolyline = shallowRef(null)
  const alternativePolylines = []
  const incidentMarkers = []
  const routeMarkers = []

  function clearRouteLayer() {
    if (routeHaloPolyline.value) {
      routeHaloPolyline.value.remove()
      routeHaloPolyline.value = null
    }
    if (routePolyline.value) {
      routePolyline.value.remove()
      routePolyline.value = null
    }
    for (const line of alternativePolylines) line.remove()
    alternativePolylines.length = 0
    for (const marker of incidentMarkers) marker.remove()
    incidentMarkers.length = 0
    for (const m of routeMarkers) m.remove()
    routeMarkers.length = 0
  }

  function drawRoute({ origin, destination, route, waypoints = [] }) {
    const m = map.value
    if (!m) return
    clearRouteLayer()

    // OSRM devuelve GeoJSON LineString { type, coordinates: [[lon, lat], ...] }
    // Leaflet polyline espera [[lat, lon], ...] — invertimos.
    const alternatives = route?.alternatives || []
    alternatives.forEach((alt, index) => {
      const altCoords = alt?.geometry?.coordinates
      if (!Array.isArray(altCoords) || altCoords.length < 2) return
      const altLine = L.polyline(altCoords.map(([lon, lat]) => [lat, lon]), {
        color: index === 0 ? '#1d8cf8' : '#8c9aa8',
        weight: 4,
        opacity: 0.58,
        dashArray: '8 10',
        lineJoin: 'round',
        lineCap: 'round',
      }).addTo(m)
      altLine.bindTooltip(`Alternativa ${index + 1}`, { permanent: false, direction: 'top' })
      alternativePolylines.push(altLine)
    })

    const coords = route?.geometry?.coordinates
    let latLngs = []
    if (Array.isArray(coords) && coords.length >= 2) {
      latLngs = coords.map(([lon, lat]) => [lat, lon])
      routeHaloPolyline.value = L.polyline(latLngs, {
        color: '#ffffff',
        weight: 12,
        opacity: 0.78,
        lineJoin: 'round',
        lineCap: 'round',
        className: 'cz-route-halo',
      }).addTo(m)
      const polyline = L.polyline(latLngs, {
        color: routeColor(route),
        weight: 8,
        opacity: 0.96,
        lineJoin: 'round',
        lineCap: 'round',
        className: 'cz-route-line',
      }).addTo(m)
      routePolyline.value = polyline
    }

    for (const incident of route?.incidents || []) {
      const point = incidentPoint(incident)
      if (!point) continue
      const marker = L.marker([point.lat, point.lon], {
        icon: incidentMarkerEl(incident),
        title: incident.description || 'Incidente de tráfico',
        zIndexOffset: 900,
      }).addTo(m)
      marker.bindTooltip(incident.description || 'Incidente de tráfico', { permanent: false, direction: 'top' })
      incidentMarkers.push(marker)
    }

    // Markers de origen / destino / waypoints con íconos custom (divIcon).
    if (origin) {
      const el = originMarkerEl()
      el.title = origin.name || 'Origen'
      routeMarkers.push(L.marker([origin.lat, origin.lon], { icon: el, title: el.title }).addTo(m))
    }
    if (destination) {
      const el = destinationMarkerEl()
      el.title = destination.name || 'Destino'
      routeMarkers.push(L.marker([destination.lat, destination.lon], { icon: el, title: el.title }).addTo(m))
    }
    for (const wp of waypoints) {
      const el = waypointMarkerEl()
      el.title = wp.name || 'Parada'
      routeMarkers.push(L.marker([wp.lat, wp.lon], { icon: el, title: el.title }).addTo(m))
    }

    // Al dibujar no movemos la cámara. El origen de una ruta puede ser una
    // ubicación anterior; TripMap sigue la posición GPS actual para evitar
    // el salto inicial hacia atrás al iniciar la navegación.
  }

  function focusNavigationView({ origin, route } = {}) {
    const latLngs = routeLatLngs(route)
    focusNavigationStart({ origin, latLngs })
  }

  function showRouteOverview({ origin, destination, waypoints = [], route } = {}) {
    const points = routePoints(route)
    if (origin) points.push({ lat: origin.lat, lon: origin.lon })
    if (destination) points.push({ lat: destination.lat, lon: destination.lon })
    for (const waypoint of waypoints) points.push({ lat: waypoint.lat, lon: waypoint.lon })
    fitBounds(points.filter(isValidPoint), { padding: [120, 120], maxZoom: 14 })
  }

  function focusNavigationStart({ origin, latLngs = [] }) {
    const m = map.value
    if (!m) return
    const start = routeStartPoint(origin, latLngs)
    if (!start) return
    const next = routeNextPoint(start, latLngs)
    const heading = next ? bearingDegrees(start, next) : lastHeading
    const cameraTarget = routeLookAheadPoint(start, latLngs, 160) || start

    updateCarPosition({ lat: start.lat, lon: start.lon, heading })
    m.flyTo([cameraTarget.lat, cameraTarget.lon], Math.max(17, m.getZoom()), {
      animate: true,
      duration: 1.1,
    })
  }

  // === Marker del usuario: carrito con rotación por heading ===
  const carMarker = shallowRef(null)
  let lastHeading = null
  let onCarDragCallback = null

  function setCarHeading(heading) {
    if (heading == null || isNaN(heading)) return
    const m = carMarker.value
    if (!m) return
    const el = m.getElement()
    if (!el) return
    const inner = el.querySelector('.cz-car-inner')
    if (!inner) return
    inner.style.transform = `rotate(${heading - 90}deg)`
    lastHeading = heading
  }

  function updateCarPosition({ lat, lon, heading }) {
    const m = map.value
    if (!m) return
    if (!carMarker.value) {
      carMarker.value = L.marker([lat, lon], {
        icon: carMarkerEl(vehicleIcon.value),
        zIndexOffset: 1000, // siempre encima de la polyline
        keyboard: false,
        draggable: true,
        autoPan: true,
      }).addTo(m)
      carMarker.value.bindTooltip('Tu posición (arrastrá para mover)', { permanent: false, direction: 'top' })
      carMarker.value.on('dragstart', () => {
        if (typeof onCarDragCallback === 'function') onCarDragCallback('start')
      })
      carMarker.value.on('dragend', (event) => {
        const ll = event.target.getLatLng()
        if (typeof onCarDragCallback === 'function') {
          onCarDragCallback('end', { lat: ll.lat, lon: ll.lng })
        }
      })
    } else {
      carMarker.value.setLatLng([lat, lon])
    }
    if (heading != null) setCarHeading(heading)
  }

  /**
   * Suscribe un callback a los eventos del car marker:
   *   onCarDrag('start')                  → el usuario empezó a arrastrar
   *   onCarDrag('end', { lat, lon })      → soltó el marker en una nueva posición
   * El padre es responsable de pausar el tracking en 'start' y de decidir
   * qué hacer con la nueva posición (ej. setPositionManual + reverse geocoding).
   */
  function onCarDrag(callback) {
    onCarDragCallback = callback
  }

  function setVehicleIcon(icon) {
    vehicleIcon.value = safeVehicleIcon(icon)
    if (!carMarker.value) return
    carMarker.value.setIcon(carMarkerEl(vehicleIcon.value))
    if (lastHeading != null) setTimeout(() => setCarHeading(lastHeading), 0)
  }

  function clearCarMarker() {
    if (carMarker.value) {
      carMarker.value.remove()
      carMarker.value = null
    }
  }

  // Centra el mapa en una coordenada concreta. Útil para arrancar en la
  // ubicación del usuario al cargar la app (ver useInitialLocation en App.vue).
  function centerOn(lat, lon, zoom = 14) {
    const m = map.value
    if (!m) return
    m.setView([lat, lon], zoom, { animate: true, duration: 0.8 })
  }

  // Centra el mapa en la posición del carro si existe.
  function centerOnCar(zoom = 14) {
    const m = carMarker.value
    if (!m) return
    const ll = m.getLatLng()
    centerOn(ll.lat, ll.lng, zoom)
  }

  // === Pin de "preview" cuando el usuario hace click en el mapa ===
  //
  // - setPreview({ lat, lon, label, onDrag }): muestra un pin naranja en ese
  //   punto. El pin es arrastrable; cuando el usuario lo suelta, se llama
  //   onDrag({ lat, lon, label }) para que el padre haga reverse geocoding
  //   y actualice la dirección.
  // - clearPreview(): lo borra (al cancelar o al iniciar el viaje).
  // - onMapClick(callback): registra el handler que se llama con { lat, lon }
  //   cada vez que el usuario hace click en el mapa.
  function setPreview({ lat, lon, label, onDrag } = {}) {
    const m = map.value
    if (!m) return
    if (previewPin.value) previewPin.value.remove()
    const el = L.divIcon({
      className: 'cz-marker cz-marker-draggable',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      html: '<div class="cz-marker-dot cz-marker-preview"></div>',
    })
    previewPin.value = L.marker([lat, lon], {
      icon: el,
      title: label || 'Destino',
      draggable: true,
      autoPan: true,
    }).addTo(m)
    if (label) previewPin.value.bindTooltip(label, { permanent: false, direction: 'top' })
    if (typeof onDrag === 'function') {
      previewPin.value.on('dragend', (event) => {
        const ll = event.target.getLatLng()
        onDrag({ lat: ll.lat, lon: ll.lng, label: label || 'Destino' })
      })
    }
  }

  function clearPreview() {
    if (previewPin.value) {
      previewPin.value.remove()
      previewPin.value = null
    }
  }

  /** Dibuja POI agrupados. El callback solo se ejecuta al tocar “Ir aquí”. */
  function renderPois(pois = [], onSelect, { featuredIds = [] } = {}) {
    const m = map.value
    if (!m) return
    if (!poiClusterGroup) {
      poiClusterGroup = L.markerClusterGroup({
        chunkedLoading: true,
        maxClusterRadius: 58,
        removeOutsideVisibleBounds: true,
        showCoverageOnHover: false,
        iconCreateFunction(cluster) {
          return L.divIcon({
            className: 'cz-poi-cluster-shell',
            iconSize: [42, 42],
            iconAnchor: [21, 21],
            html: `<span class="cz-poi-cluster">${cluster.getChildCount()}</span>`,
          })
        },
      }).addTo(m)
    }
    if (!poiFeaturedLayer) poiFeaturedLayer = L.layerGroup().addTo(m)
    poiClusterGroup.clearLayers()
    poiFeaturedLayer.clearLayers()
    const featured = new Set(featuredIds)
    const markers = pois
      .filter((poi) => !featured.has(poi.id))
      .map((poi) => createPoiMarker(poi, onSelect))
    poiClusterGroup.addLayers(markers)
    pois
      .filter((poi) => featured.has(poi.id))
      .forEach((poi) => createPoiMarker(poi, onSelect, { featured: true }).addTo(poiFeaturedLayer))
  }

  function clearPois() {
    poiClusterGroup?.clearLayers()
    poiFeaturedLayer?.clearLayers()
  }

  /** Personal markers never share the public POI filter/layer. */
  function renderSavedMarkers(markers = [], onSelect) {
    const m = map.value
    if (!m) return
    if (!savedMarkersLayer) savedMarkersLayer = L.layerGroup().addTo(m)
    savedMarkersLayer.clearLayers()
    markers.forEach((marker) => {
      const icon = L.divIcon({ className: 'cz-saved-marker-shell', iconSize: [38, 38], iconAnchor: [19, 38], html: `<span class="cz-saved-marker">${escapeHtml(marker.icon || '★')}</span>` })
      const leaf = L.marker([marker.lat, marker.lon], { icon, title: marker.name }).addTo(savedMarkersLayer)
      leaf.on('click', () => onSelect?.(marker))
    })
  }

  function clearSavedMarkers() { savedMarkersLayer?.clearLayers() }

  function onMapClick(callback) {
    mapClickHandler.value = callback
  }

  onBeforeUnmount(() => {
    clearRouteLayer()
    clearPois()
    poiClusterGroup?.remove()
    poiClusterGroup = null
    poiFeaturedLayer?.remove()
    poiFeaturedLayer = null
    savedMarkersLayer?.remove()
    savedMarkersLayer = null
    clearCarMarker()
    clearPreview()
    mapClickHandler.value = null
    map.value?.remove()
    map.value = null
    if (import.meta.env.DEV) delete window.__coderzayMap
  })

  return {
    map,
    isLoading,
    error,
    createMap,
    flyTo,
    fitBounds,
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
    clearSavedMarkers,
    onMapClick,
    onCarDrag,
  }
}

function routeStartPoint(origin, latLngs) {
  if (origin && Number.isFinite(origin.lat) && Number.isFinite(origin.lon)) {
    return { lat: origin.lat, lon: origin.lon }
  }
  const first = latLngs?.[0]
  if (!first) return null
  return { lat: first[0], lon: first[1] }
}

function routeLatLngs(route) {
  const coords = route?.geometry?.coordinates
  if (!Array.isArray(coords)) return []
  return coords
    .filter((coord) => Array.isArray(coord) && coord.length >= 2)
    .map(([lon, lat]) => [lat, lon])
    .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon))
}

function routePoints(route) {
  return routeLatLngs(route).map(([lat, lon]) => ({ lat, lon }))
}

function isValidPoint(point) {
  return Number.isFinite(point?.lat) && Number.isFinite(point?.lon)
}

function routeNextPoint(start, latLngs) {
  return latLngs
    .map(([lat, lon]) => ({ lat, lon }))
    .find((point) => distanceMeters(start, point) > 8)
}

function routeLookAheadPoint(start, latLngs, metersAhead) {
  const points = latLngs.map(([lat, lon]) => ({ lat, lon }))
  const startIndex = points.findIndex((point) => distanceMeters(start, point) <= 8)
  if (startIndex < 0) return routeNextPoint(start, latLngs)
  let remaining = metersAhead
  for (let i = startIndex; i < points.length - 1; i += 1) {
    const a = i === startIndex ? start : points[i]
    const b = points[i + 1]
    const segment = distanceMeters(a, b)
    if (segment <= 0) continue
    if (segment >= remaining) return interpolatePoint(a, b, remaining / segment)
    remaining -= segment
  }
  return points[startIndex + 1] || null
}

function interpolatePoint(a, b, ratio) {
  return {
    lat: a.lat + (b.lat - a.lat) * ratio,
    lon: a.lon + (b.lon - a.lon) * ratio,
  }
}

function bearingDegrees(from, to) {
  const lat1 = toRad(from.lat)
  const lat2 = toRad(to.lat)
  const dLon = toRad(to.lon - from.lon)
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  return (toDeg(Math.atan2(y, x)) + 360) % 360
}

function distanceMeters(a, b) {
  const radius = 6_371_000
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * radius * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

function toRad(value) {
  return (value * Math.PI) / 180
}

function toDeg(value) {
  return (value * 180) / Math.PI
}

// === Markers como divIcon (consistente con el dark mode) ===

/**
 * Marker del usuario con un icono de dirección genérico.
 */
function carMarkerEl(icon = DEFAULT_VEHICLE_ICON) {
  return L.divIcon({
    className: 'cz-car-marker',
    iconSize: [80, 50],
    iconAnchor: [40, 25],
    html: `
      <div class="cz-car-inner">
        <img src="${safeVehicleIcon(icon)}" alt="Tu vehículo" draggable="false" />
      </div>
    `,
  })
}

function markerEl(color, size = 18) {
  return L.divIcon({
    className: 'cz-marker',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<div class="cz-marker-dot" style="width:${size}px;height:${size}px;background:${color};"></div>`,
  })
}

function originMarkerEl() {
  return L.divIcon({
    className: 'cz-marker',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    html: '<div class="cz-marker-dot cz-marker-origin"></div>',
  })
}
function destinationMarkerEl() {
  return L.divIcon({
    className: 'cz-marker',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    html: '<div class="cz-marker-dot cz-marker-destination"></div>',
  })
}
function waypointMarkerEl() {
  return L.divIcon({
    className: 'cz-marker',
    iconSize: [14, 14],
    iconAnchor: [7, 7],
    html: '<div class="cz-marker-dot cz-marker-waypoint"></div>',
  })
}

function routeColor(route) {
  const delay = route?.trafficDelaySeconds ?? 0
  const incidents = route?.incidents?.length ?? 0
  if (incidents >= 2 || delay >= 900) return '#d9483d'
  if (incidents || delay >= 300) return '#f6b43f'
  if (route?.provider === 'tomtom') return '#7438ff'
  return '#6d2df1'
}

function incidentPoint(incident) {
  const coords = incident?.geometry?.coordinates
  if (!Array.isArray(coords)) return null
  const first = Array.isArray(coords[0]?.[0]) ? coords[0][0] : coords[0]
  if (!Array.isArray(first) || first.length < 2) return null
  return { lon: first[0], lat: first[1] }
}

function incidentMarkerEl(incident) {
  const severity = incident?.magnitude ?? 0
  const color = severity >= 3 ? '#d9483d' : severity >= 2 ? '#f6b43f' : '#1d8cf8'
  return L.divIcon({
    className: 'cz-marker',
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    html: `<div class="cz-incident-marker" style="--incident-color:${color};">!</div>`,
  })
}

function createPoiMarker(poi, onSelect, { featured = false } = {}) {
  const marker = L.marker([poi.lat, poi.lon], {
    icon: poiMarkerEl(poi, { featured }),
    title: `${poi.name} · ${categoryLabel(poi.category)}`,
    keyboard: true,
    riseOnHover: true,
    // La gasolinera destacada debe seguir siendo visible incluso cuando, a
    // escala de país, sus coordenadas coinciden visualmente con el vehículo.
    zIndexOffset: featured ? (poi.category === 'fuel' ? 1180 : 720) : 0,
  })
  marker.bindPopup(createPoiPopup(poi, onSelect), {
    closeButton: true,
    maxWidth: 250,
    className: 'cz-poi-popup-shell',
  })
  return marker
}

function poiMarkerEl(poi, { featured = false } = {}) {
  const icon = POI_ICON_ASSETS[poi.category]
  const chainLabel = poi.category === 'supermarket' && /\b(super\s*selectos|maxi\s*despensa)\b/i.test(poi.name)
    ? escapeHtml(poi.name)
    : ''
  const proximityLabel = featured
    ? `${poi.category === 'fuel' ? 'Más cercana' : 'Cerca'}${formatPoiDistance(poi.distanceMeters)}`
    : ''
  const markerLabel = proximityLabel || chainLabel
  const visual = icon
    ? `<span class="cz-poi-icon" aria-hidden="true"><img src="${icon}" alt="" draggable="false" /></span>`
    : `<span class="cz-poi-glyph cz-poi-${poi.category}" aria-hidden="true">${poiCategorySvg(poi.category)}</span>`
  return L.divIcon({
    className: `cz-poi-marker-shell${featured ? ' cz-poi-marker-featured' : ''}`,
    iconSize: [46, 60],
    iconAnchor: [23, 46],
    popupAnchor: [0, -42],
    html: `<span class="cz-poi-marker">${visual}</span>${markerLabel ? `<span class="cz-poi-marker-label">${markerLabel}</span>` : ''}`,
  })
}

function formatPoiDistance(distanceMeters) {
  if (!Number.isFinite(distanceMeters)) return ''
  if (distanceMeters < 1_000) return ` · ${Math.max(1, Math.round(distanceMeters))} m`
  return ` · ${(distanceMeters / 1_000).toFixed(distanceMeters < 10_000 ? 1 : 0)} km`
}

function poiCategorySvg(category) {
  const icons = {
    fuel: '<svg viewBox="0 0 24 24" focusable="false"><path d="M6 3h8v18H6V3Zm3 3v5h3V6H9Zm7 2 2 2v7a2 2 0 0 0 4 0v-5h-2v5a.5.5 0 0 1-1 0V9l-3-3V8Z" /></svg>',
    restaurant: '<svg viewBox="0 0 24 24" focusable="false"><path d="M6 2h2v7a2 2 0 0 1-2 2v11H4V11a2 2 0 0 1-2-2V2h2v6h1V2h1v6h1V2Zm11 0h3v20h-2v-8h-2v-4c0-4 0-6 1-8Z" /></svg>',
    hotel: '<svg viewBox="0 0 24 24" focusable="false"><path d="M3 5h2v7h14V8a3 3 0 0 0-3-3H8v5H6V3h10a5 5 0 0 1 5 5v11h-2v-3H5v3H3V5Zm5 3h4v2H8V8Z" /></svg>',
    supermarket: '<svg viewBox="0 0 24 24" focusable="false"><path d="M3 4h2l2 10h10l2-7H7.3l-.5-3H3V4Zm5 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm8 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z" /></svg>',
  }
  return icons[category] || `<span>${categoryGlyph(category)}</span>`
}

function createPoiPopup(poi, onSelect) {
  const content = document.createElement('section')
  content.className = 'cz-poi-popup'
  const category = document.createElement('span')
  category.className = 'cz-poi-popup-category'
  category.textContent = categoryLabel(poi.category)
  const title = document.createElement('strong')
  title.textContent = poi.name
  const address = document.createElement('p')
  address.textContent = poi.address || 'Ubicación en el mapa'
  if (Number.isFinite(poi.distanceMeters)) {
    const distance = document.createElement('small')
    distance.textContent = `A${formatPoiDistance(poi.distanceMeters).replace(' ·', '')} de tu ubicación`
    content.append(category, title, address, distance)
  } else {
    content.append(category, title, address)
  }
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Ir aquí'
  button.addEventListener('click', () => onSelect?.(poi))
  content.append(button)
  return content
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}
