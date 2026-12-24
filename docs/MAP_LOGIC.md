# Logica del mapa de CoderZay

Este documento describe como funciona el mapa en el estado actual del proyecto:
Vue 3 + Pinia + Leaflet + OpenStreetMap, con Nominatim para reverse geocoding,
TomTom para navegación con tráfico cuando está configurado, y OSRM como fallback.

## Responsabilidades por archivo

- `src/components/TripMap.vue`: componente visual del mapa. Conecta eventos de UI
  con el store de viaje.
- `src/composables/useTripMap.js`: wrapper de Leaflet. Crea el mapa, tiles,
  controles, markers, polyline, pin de preview y marker del carro.
- `src/store/trip.js`: fuente de verdad del viaje activo: origen, destino, ruta,
  ETA, paradas, ultima posicion y flags de tracking/desvio.
- `src/composables/useTrip.js`: orquestador de viaje. Inicia/cancela/cambia ruta,
  arranca tracking y recalcula cuando hay desvio.
- `src/composables/useRoute.js`: resuelve texto o coordenadas a lugares y pide ruta.
- `src/composables/useLocation.js`: tracking GPS y deteccion de desvio.
- `src/composables/useReroute.js`: recalculo desde posicion actual o con waypoint.
- `src/services/geocoding.js`: reverse geocoding con Nominatim y búsqueda con TomTom
  si el proxy privado está disponible.
- `src/services/navigation.js`: cliente frontend de `/api/navigation/*`.
- `src/services/routing.js`: rutas normalizadas. Usa TomTom vía proxy si existe y OSRM
  como fallback.
- `src/services/routeDecision.js`: puntuación conservadora de rutas por ETA, tráfico,
  incidentes y distancia.

## Flujo: abrir app

1. `App.vue` monta la aplicacion.
2. `useInitialLocation()` pide una posicion una sola vez con `getCurrentPosition`.
3. Si el usuario permite ubicacion, guarda `trip.lastPosition`.
4. `TripMap.vue` crea el mapa cuando existe el contenedor DOM.
5. `useTripMap.createMap()` inicializa Leaflet centrado por defecto en CDMX.
6. Si ya existe `trip.lastPosition`, `TripMap.vue` centra el mapa ahi.
7. Los watchers sincronizan el marker del carro cuando existe mapa y posicion.

Esto no activa tracking continuo. El tracking continuo solo arranca con viaje activo.

## Flujo: click en el mapa

1. Leaflet detecta click y llama el callback registrado con `onMapClick`.
2. `TripMap.vue.handleMapClick()` recibe `{ lat, lon }`.
3. Cancela la preview anterior con `AbortController`.
4. Llama `reverseGeocode({ lat, lon })` para obtener:
   - `shortName`
   - `fullAddress`
   - `municipality`
5. Dibuja un pin naranja de preview con `setPreview`.
6. Si hay origen (`trip.lastPosition` o `trip.origin`), pide ruta previa al cliente
   de rutas. Con servidor privado y `TOMTOM_API_KEY`, esta ruta considera tráfico.
7. Emite `destination-preview` hacia `App.vue`.
8. `App.vue` abre `DestinationConfirmModal`.

Si el proveedor de rutas falla, el modal no inventa datos: muestra "Sin estimacion".

## Flujo: confirmar destino

1. `DestinationConfirmModal` llama `startTrip({ to })`.
2. `useTrip.startTrip()` usa como origen:
   - `from`, si se paso explicitamente.
   - `trip.lastPosition`, si existe.
   - fallback CDMX, si no hay GPS.
3. `useRoute.planRoute()` resuelve origen/destino.
4. `routing.getRoute()` pide la ruta al proxy privado si existe.
5. Si el servidor tiene `TOMTOM_API_KEY`, calcula con TomTom, tráfico y alternativas.
6. Si no hay TomTom, usa OSRM como fallback.
7. `trip.setRoute()` guarda origen, destino, ruta y activa el viaje.
8. El watcher de `TripMap.vue` sobre `trip.route` llama `drawRoute()`.
9. `drawRoute()`:
   - borra ruta anterior.
   - convierte GeoJSON `[lon, lat]` a Leaflet `[lat, lon]`.
   - dibuja polyline naranja.
   - dibuja markers de origen, destino y waypoints.
   - ajusta bounds para que todo quede visible.

## Marker del carro

El carro vive en `useTripMap.updateCarPosition()`.

- Si no existe marker, lo crea con `/car-icon.svg`.
- Si ya existe, actualiza su `LatLng`.
- Si llega `heading`, rota `.cz-car-inner`.
- El icono de dirección base apunta al este, por eso la rotacion usada es `heading - 90`.

`TripMap.vue` sincroniza el carro con:

- watcher de `map.value`
- watcher de `trip.lastPosition`
- fallback con `setTimeout` a 1s y 3s

Eso evita perder el marker por carreras entre GPS y montaje del mapa.

## Tracking y follow mode

Cuando `trip.active` pasa a `true`:

1. `useTrip()` llama `useLocation.startLocationTracking()`.
2. El navegador inicia `watchPosition`.
3. Cada update guarda `trip.lastPosition`.
4. `TripMap.vue` mueve el marker del carro.
5. El follow mode hace pan cada 1.5s solo si el GPS esta fuera del viewport.

Cuando se cancela el viaje:

- se detiene `watchPosition`
- se limpia la ruta
- se borra el marker del carro
- se apaga follow mode

## Desvios

`useLocation()` compara la posicion actual contra la geometria de la ruta activa.

Antes se media contra vertices de la polyline. Ahora se mide contra segmentos:

1. Cada segmento `[lon, lat] -> [lon, lat]` se convierte a un plano local en metros.
2. Se calcula la proyeccion del punto GPS sobre el segmento.
3. Se toma la distancia minima.
4. Si supera `75m`, se marca `trip.isOffRoute = true`.
5. `useTrip()` observa ese flag y llama `recalculateFromCurrentPosition()`.

## Paradas

`useStops()` observa viaje activo y revisa cada 30s:

- velocidad menor a `0.5 m/s`
- durante mas de 4 minutos

Si se cumple:

1. Hace reverse geocoding best effort.
2. Llama `trip.beginPendingStop()`.
3. `TripStatus.vue` muestra la posible parada.

Si el usuario confirma la parada por voz, Gemini llama `register_stop` y se suma
la duracion al ETA final.

## Proveedores externos

- Tiles: OpenStreetMap publico.
- Reverse geocoding: Nominatim, con cola de 1 request/seg.
- Búsqueda de destino: TomTom Search si hay proxy privado; Nominatim fallback.
- Rutas: TomTom Routing con `traffic=true` si hay proxy privado; OSRM fallback.
- Tráfico/incidentes: TomTom Traffic Incident Details si hay `TOMTOM_API_KEY`.
- Info extra: Overpass por defecto, o proxy privado para Foursquare/OpenAI/MInimax.

## TomTom y decision de rutas

El servidor privado expone:

- `GET /api/navigation/search`
- `POST /api/navigation/route`
- `GET /api/navigation/traffic`

La ruta TomTom se normaliza al mismo formato interno que OSRM:

- `distance`
- `durationSeconds`
- `trafficDelaySeconds`
- `noTrafficDurationSeconds`
- `geometry`
- `incidents`
- `alternatives`
- `provider`
- `decision`

La decision de ruta usa una puntuacion conservadora:

- menor ETA gana;
- trafico suma penalizacion;
- incidentes suman penalizacion fuerte;
- distancia excesiva penaliza;
- alternativas tienen una penalizacion base para evitar atajos raros que ahorran poco.

Esto no reemplaza el criterio de TomTom; lo envuelve con una capa de producto para que
CoderZay pueda explicar por que mantiene o cambia una ruta.

Para produccion real conviene reemplazar endpoints publicos demo por servicios propios
o proveedores con cuota/SLA.
