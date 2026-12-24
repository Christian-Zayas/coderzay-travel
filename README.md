# CoderZay — Copiloto de viajes con voz y mapa

CoderZay Travel Community es un asistente de voz
para viajes que combina un frontend **Vue 3 + Vite + Pinia** y un backend
**Express** en Node. La voz se canaliza por **Gemini Live** y se proyecta sobre un
mapa **Leaflet + OpenStreetMap** con rutas, tráfico, gasolineras, POIs y
notificaciones proactivas. Funciona en navegador web y, además, como app nativa
iOS empaquetada con **Capacitor** y plugins Swift propios (Apple Music, TTS,
always-on wake word, ExternalApps).

Los proveedores con credenciales — Gemini, OpenAI, MInimax, Foursquare, TomTom —
se consultan exclusivamente desde el backend; el navegador y Capacitor nunca
reciben sus claves. El backend, además, expone un **proxy de Live API** por
WebSocket (`/live`) y un fallback HTTP (`/api/assistant`) para que la voz funcione
incluso en navegadores sin WebSocket o en redes que lo filtren.

## Funcionalidades

- **Voz bidireccional** con Gemini Live, function-calling y transcripción en vivo.
  Fallback HTTP automático si el WebSocket falla.
- **Mapa y navegación** con Leaflet: origen, destino, paradas, desvío, recálculo
  proactivo estilo Waze (evalúa rutas cada 90 s / 500 m) y aviso por voz cuando
  aparece una alternativa ≥ 2 min más rápida.
- **Rutas con tráfico en vivo** vía TomTom cuando está configurado; si no, OSRM
  como fallback.
- **Geocoding** con Nominatim y **búsqueda de lugares** con Overpass por defecto,
  Foursquare, OpenAI y MInimax según `AI_PROVIDER`.
- **POIs en el mapa** — gasolineras, restaurantes, farmacias, hoteles,
  supermercados — con marcadores por categoría y filtros. Las gasolineras
  utilizan un icono genérico, conservando su nombre en el detalle.
- **Gasolineras proactivas**: durante un viaje activo, anuncia por voz
  (TTS nativo iOS, Web Speech en web) las estaciones dentro de un radio
  configurable, sin repetirlas hasta que te alejes.
- **Marcadores guardados** con categorías (casa, trabajo, escuela, casa del
  hijo, turísticos 1 y 2, custom) y slots rápidos desde Preferencias.
- **Atajos de viaje** por voz: cambiar destino, agregar paradas, abrir
  apps nativas, reproducir música, abrir la cámara, buscar en la web.
- **Apple Music** integrado vía MusicKit (plugin Swift nativo): reproducir,
  pausar, siguiente, anterior, estado actual. Siempre pide confirmación antes
  de abrir la app.
- **ExternalApps**: lanza Apple Music, YouTube, Apple Podcasts, cámara o una
  búsqueda web usando el plugin nativo de iOS (no el navegador embebido).
- **Wake word always-on** (iOS): SFSpeechRecognizer + AVAudioEngine con
  reconocimiento on-device, escucha "CoderZay" o "asistente" sin abrir la app.
- **Wake lock de pantalla** durante viajes activos (Screen Wake Lock API).
- **Registro simulado** vía Pipedream RequestBin para ver lo que el asistente
  hizo en cada sesión.
- **Pruebas**: Vitest para unit, Playwright para e2e, script de smoke
  del lado servidor.

## Integraciones

| Integración | Cómo entra | Clave |
| --- | --- | --- |
| Voz / Live API | Backend proxy (`/live` WS, `/api/assistant` HTTP) | `GEMINI_API_KEY` |
| Clima | Open-Meteo (cliente) | sin clave |
| Mapa | Leaflet + OpenStreetMap (cliente) | sin clave |
| Geocoding | Nominatim (cliente) | sin clave |
| Rutas y tráfico | TomTom → server → OSRM (fallback) | `TOMTOM_API_KEY` |
| Info de lugares | Overpass, Foursquare, OpenAI, MInimax | server-only |
| Registro | Pipedream RequestBin | `REQUEST_BIN_URL` |
| Apple Music | MusicKit (plugin Swift nativo) | sin clave server |
| TTS | AVSpeechSynthesizer (nativo) / Web Speech (web) | sin clave |
| Always-on wake | SFSpeechRecognizer on-device (nativo) | sin clave |

`TOMTOM_API_KEY` activa búsqueda de destinos, rutas con tráfico en vivo,
alternativas e incidentes desde el servidor. Si no existe, CoderZay vuelve a
Nominatim + OSRM y desactiva el recálculo proactivo.

## Correr el proyecto localmente

```bash
npm install
npm run serve:private
```

Abre `http://localhost:4173`. Este es el modo web completo: Vue y el backend
se sirven desde el mismo origen, por lo que las llamadas internas, la voz y el
WebSocket funcionan sin exponer claves.

Para desarrollo con recarga de Vite, iniciá el backend en una terminal y Vite
en otra:

```bash
node server/private-server.mjs
VITE_API_BASE_URL=http://localhost:4173 npm run dev
```

Abre la URL de Vite (normalmente `http://localhost:5173`).

### Si el server se queda colgado en "Consultando a CoderZay…"

Eso significa que el proceso de Node que dejaste corriendo tiene código viejo o
una sesión de Gemini Live que se trabó. Reiniciá el server:

```bash
pkill -f "node server/private-server.mjs"
npm run start
```

Si la pantalla sigue colgada después de un restart limpio, abrí la consola del
browser y pegá `/api/runtime-config` — si ves `"geminiLiveProxy": true` pero
`/api/assistant` devuelve 502, tu `GEMINI_API_KEY` en `.env.local` está
vencida o el modelo por defecto (`gemini-3-flash-preview`) no está disponible
para esa key.

## Configuración local

Copiá `.env.example` a `.env.local` y rellená lo que uses:

```bash
cp .env.example .env.local
```

Variables server-only (nunca tienen prefijo `VITE_`):

```env
GEMINI_API_KEY=
OPENAI_API_KEY=
MINIMAX_API_KEY=
FOURSQUARE_API_KEY=
TOMTOM_API_KEY=
REQUEST_BIN_URL=

# Opcionales
GEMINI_MODEL=
OPENAI_MODEL=
OPENAI_ENDPOINT=
MINIMAX_MODEL=
MINIMAX_ENDPOINT=
AI_PROVIDER=overpass
PORT=4173
REQUEST_TIMEOUT_MS=15000
RATE_LIMIT_MAX_REQUESTS=120

# Orígenes extra permitidos además de Vite y Capacitor locales.
CORS_ALLOWED_ORIGINS=

# Única variable client-safe. Déjala vacía para mismo origen. Para desarrollo
# en un iPhone físico, usá el hostname/IP HTTPS del backend; no una IP en
# código. `localhost` en el iPhone es el propio iPhone, no tu Mac.
VITE_API_BASE_URL=
```

`VITE_API_BASE_URL` es la única variable que puede llegar al bundle. **No
configures secretos con `VITE_*`.**

## Endpoints del backend

Definidos en `server/private-server.mjs`. Todos con prefijo `/api` (el
WebSocket de Live API vive en `/live`).

| Método | Path | Para qué sirve |
| --- | --- | --- |
| `GET`  | `/api/runtime-config` | Capacidades activas del server (proxies habilitados, modelos). Lo consulta la app al arrancar. |
| `POST` | `/api/assistant` | Fallback HTTP del proxy Live API. |
| `WS`   | `/live` | Gemini Live API vía WebSocket. Usado por el cliente Live. |
| `GET`  | `/api/navigation/search` | Búsqueda de destinos (TomTom → Nominatim). |
| `GET`  | `/api/navigation/fuel` | Gasolineras cercanas (lat, lon). |
| `GET`  | `/api/map/pois` | POIs por bounding box y categoría. |
| `POST` | `/api/navigation/route` | Ruta entre origen, destino y waypoints. |
| `GET`  | `/api/navigation/traffic` | Incidentes y tráfico en vivo. |
| `POST` | `/api/travel-wish` | Registra un "deseo de viaje" en el RequestBin. |
| `POST` | `/api/place-info` | Info detallada de un lugar (Overpass / Foursquare / OpenAI / MInimax). |

## Estructura del proyecto

```
src/
├─ App.vue
├─ main.js
├─ style.css
├─ composables/
│  ├─ useGeminiLive.js        # Conexión a Gemini Live, persona, function calling, WS+HTTP fallback
│  ├─ audio.js                # Captura mic PCM16/16kHz y reproducción PCM16/24kHz
│  ├─ useTrip.js              # Orquestación de viaje activo
│  ├─ useTripMap.js           # Leaflet, markers, polyline, preview, iconos de vehículo
│  ├─ useLocation.js          # Tracking GPS y detección de desvío
│  ├─ useRoute.js             # Wrapper de OSRM/TomTom
│  ├─ useReroute.js           # Recálculo inteligente con hysteresis
│  ├─ useRouteMonitor.js      # Vigilancia Waze-like (90s / 500m)
│  ├─ useStops.js             # Detección de paradas (velocidad baja + desvío)
│  ├─ useProactiveNotifier.js # Anuncio proactivo de gasolineras por TTS
│  ├─ useScreenWakeLock.js    # Mantiene pantalla encendida durante viaje
│  ├─ useOverpass.js          # POIs por Overpass
│  ├─ useFoursquare.js        # POIs por Foursquare
│  ├─ usePlaceInfo.js         # Info de lugares (provider configurable)
│  ├─ useInitialLocation.js   # Posición inicial con fallbacks
│  └─ locationPermission.js   # Wrapper de permisos de geolocalización
├─ services/
│  ├─ api.js                  # apiUrl() y apiWebSocketUrl()
│  ├─ runtime.js              # Caché de /api/runtime-config y hasApiProxy()
│  ├─ assistantActions.js     # Declaraciones de tools (música, external, route, etc.)
│  ├─ assistantWake.js        # Normalización de wake word y transcripciones
│  ├─ alwaysOnVoice.js        # Wrapper JS del plugin nativo AlwaysOnVoice (iOS)
│  ├─ mediaActions.js         # prepareExternalAction / externalActionUrl
│  ├─ music.js                # Wrapper JS del plugin nativo Apple Music (MusicKit)
│  ├─ tts.js                  # Wrapper del plugin nativo TTS con fallback Web Speech
│  ├─ weather.js              # Open-Meteo
│  ├─ geocoding.js            # Nominatim
│  ├─ navigation.js           # Cliente HTTP del proxy de navegación
│  ├─ routing.js              # Rutas normalizadas
│  ├─ fuel.js                 # Cliente /api/navigation/fuel
│  ├─ mapPois.js              # Cliente /api/map/pois + iconos por categoría
│  ├─ placeInfo.js            # Cliente /api/place-info
│  ├─ places.js               # Búsqueda local de lugares frecuentes
│  ├─ savedMapMarkers.js      # Marcadores guardados (localStorage) y slots rápidos
│  ├─ vehicleIcon.js          # Icono de vehículo en el mapa (presets + SVG inline)
│  ├─ routeDecision.js        # Lógica de decisión entre rutas
│  ├─ requestbin.js           # Pipedream RequestBin
│  └─ geo.js                  # haversine, bearings y utilidades
├─ store/
│  ├─ session.js              # Pinia: sesión, transcript, bitácora, configuración
│  ├─ trip.js                 # Pinia: ruta, GPS, ETA, paradas
│  └─ places.js               # Pinia: lugares frecuentes
├─ components/
│  ├─ VoiceOrb.vue            # Orbe animado (idle/escuchando/pensando/hablando)
│  ├─ AssistantOrb.vue        # Variante del orbe
│  ├─ TripMap.vue             # Render del mapa
│  ├─ TripStatus.vue          # Estado del viaje
│  ├─ TripDebugPanel.vue      # Panel de debug opcional
│  ├─ LiveCaptions.vue        # Subtítulos en vivo
│  ├─ FloatingAssistant.vue   # Burbuja flotante del asistente
│  ├─ DestinationSearch.vue   # Búsqueda de destino
│  ├─ DestinationConfirmModal.vue
│  ├─ CancelRouteConfirmModal.vue
│  ├─ SavedMarkerEditor.vue   # Editor de marcadores guardados
│  ├─ QuickPlaces.vue         # Slots rápidos (Casa, Trabajo, etc.)
│  ├─ FrequentPlaces.vue      # Lugares frecuentes
│  ├─ BitacoraPanel.vue       # Lista de lugares guardados
│  └─ ApiKeyModal.vue         # Preferencias de navegación y actividad
├─ config/
│  └─ env.js                  # Lectura única de variables de entorno
└─ utils/
   └─ (helpers varios)

server/
├─ private-server.mjs         # Express: rutas API, WebSocket Live, serving estático
└─ private-server.test.mjs    # Tests del server

ios/App/App/
├─ AppDelegate.swift
├─ SceneDelegate.swift
├─ Info.plist
├─ AppleMusicPlugin.swift     # MusicKit: play/pause/next/prev/estado
├─ TTSPlugin.swift            # AVSpeechSynthesizer + callbacks
├─ AlwaysOnVoicePlugin.swift  # SFSpeechRecognizer on-device + wake word
├─ ExternalAppsPlugin.swift   # Lanza Apple Music, YouTube, Podcasts, cámara
└─ CapApp-SPM/                # Dependencias Swift Package Manager

docs/
├─ MAP_LOGIC.md               # Lógica completa del mapa
└─ poi-brand-assets.md        # Iconos genéricos y sus atribuciones

deploy/
└─ nginx/
   ├─ coderzaytravel-full.conf # Reverse proxy web + API
   ├─ coderzay-travel-api.conf
   └─ frontend.conf

scripts/
└─ smoke-test.mjs             # Smoke test del lado servidor
```

`useGeminiLive.js` está diseñado para ser reutilizable en otros proyectos: para
cambiar de dominio (otro tipo de asistente) solo hace falta editar el
`CODERZAY_PERSONA` (system instruction) y las `functionDeclarations` de
`assistantActions.js` — la integración con Gemini Live, el audio y el manejo de
tool calls no cambian.

## Cómo usarlo

1. Pulsa **"Iniciar enlace con CoderZay"** y concedé permiso de micrófono.
2. Conversá con naturalidad, por ejemplo:
   > "Hola CoderZay, ¿qué clima hace en Oaxaca? Guárdalo en mi lista, me
   > encantaría ir."
3. Hacé click en cualquier punto del mapa para previsualizar destino, distancia
   y ETA.
4. Confirmá el destino para iniciar el viaje; el mapa dibuja la ruta, sigue tu
   ubicación y mantiene la pantalla encendida.
5. Podés pedirle por voz que trace rutas, cambie destino, agregue paradas,
   consulte estado, abra Apple Music, busque en YouTube, abra la cámara o
   consulte gasolineras cercanas.

El botón ⚙️ abre las preferencias de navegación: nombre del asistente,
historial, rutas guardadas, favoritas, marcadores rápidos, sugeridas, control
de actividad e icono de vehículo.

## Build y pruebas

Build estático:

```bash
npm run build
```

Tests:

```bash
npm test               # vitest unit + scripts/smoke-test.mjs
npm run test:unit      # solo Vitest
npm run test:e2e       # Playwright headless
npm run test:e2e:headed
npm run pw:desktop     # solo proyecto desktop-chromium
npm run pw:iphone      # solo proyecto iphone-webkit
npm run test:all       # unit + build + e2e
```

El smoke test cubre store de viaje, ETA con paradas, lugares frecuentes y
geometría base para detección de desvío. Los e2e de Playwright tienen un
proyecto para Chromium desktop y otro para iPhone WebKit (para validar el
WebView de Capacitor).

## Despliegue

El despliegue usa dos imágenes independientes:

- **`coderzay-travel-api`** — mantiene las claves y atiende `/api` y `/live`.
- **`coderzay-travel-web`** — solo contiene los archivos estáticos de Vue y
  los sirve con Nginx.

El Nginx del host publica ambos como un solo dominio. Copiá
`deploy/nginx/coderzaytravel-full.conf` al host y dejá que Certbot gestione
el bloque HTTPS.

Build de la API:

```bash
docker build -t coderzay-travel-api:latest .
```

Build web (mismo origen por default, sin secretos):

```bash
docker build -f Dockerfile.frontend -t coderzay-travel-web:latest .
```

Solo si querés un origen de API independiente, inyectá la URL durante el
build (nunca con una clave):

```bash
docker build --build-arg VITE_API_BASE_URL=https://travel-api.example.com \
  -f Dockerfile.frontend -t coderzay-travel-web:latest .
```

En la `.env` del VPS, definí
`CORS_ALLOWED_ORIGINS=https://travel.example.com` para que el
backend acepte las solicitudes y el WebSocket de la app web. El contenedor web
se expone solo en `127.0.0.1:3020` y la API solo en `127.0.0.1:3010`. Compose:

```bash
docker compose -f docker-compose.production.yml up -d
```

### Publicar imágenes (Apple Silicon → VPS x86_64)

```bash
docker build --platform linux/amd64 \
  -f Dockerfile.frontend \
  -t coderzay-travel-web:latest \
  .

docker build --platform linux/amd64 -t coderzay-travel-api ./

docker save coderzay-travel-api:latest | gzip > app-coderzay-travel-api.tar.gz
docker save coderzay-travel-web:latest | gzip > coderzay-travel-web.tar.gz
```

En el VPS:

```bash
docker load -i app-coderzay-travel-api.tar.gz
docker load -i coderzay-travel-web.tar.gz
docker compose -f docker-compose.production.yml up -d
```

## iOS (Capacitor)

El proyecto se compila a iOS con Capacitor. El `appId` es
`com.coderzay.travelvoicebot` y los plugins custom viven en
`ios/App/App/*.swift`, registrados desde el `Package.swift` de `CapApp-SPM`.

```bash
npm run build
npx cap sync ios
npx cap open ios
```

Para compilar en un dispositivo físico, configura tu propio equipo de firma y un identificador de aplicación único en Xcode.

Plugins nativos provistos:

- **AppleMusicPlugin.swift** — MusicKit: `playMusic`, `pauseMusic`,
  `resumeMusic`, `nextTrack`, `previousTrack`, `getState`. Pide autorización
  antes de reproducir.
- **TTSPlugin.swift** — `AVSpeechSynthesizer` con callbacks `onSpeakingStart` /
  `onSpeakingEnd` para coordinar con el VAD del mic de Gemini Live y evitar
  transcripciones espurias de la voz sintética.
- **AlwaysOnVoicePlugin.swift** — SFSpeechRecognizer on-device con
  `requiresOnDeviceRecognition = true` (privacidad: el audio no sale del
  teléfono). Detecta los wake words "CoderZay" o "asistente" y emite
  `wakeDetected` con la query restante.
- **ExternalAppsPlugin.swift** — Lanza apps nativas (Apple Music, YouTube,
  Apple Podcasts) o la cámara sin pasar por el navegador embebido.

## Dónde conseguir las APIs

- Gemini API key: [Google AI Studio](https://aistudio.google.com/apikey).
- OpenAI API key: [OpenAI Platform API keys](https://platform.openai.com/api-keys).
- MInimax API key: [MInimax user center](https://MiniMax.io/user-center/basic-information/interface-key).
- Foursquare Places API: [Foursquare Places](https://foursquare.com/products/places-api/).
- TomTom Traffic / Routing: [TomTom Developer](https://developer.tomtom.com/).
- Pipedream RequestBin: [Pipedream RequestBin](https://pipedream.com/requestbin).

## Mapa

La lógica completa del mapa (markers, polyline, desvío, recálculo, render del
icono de vehículo) está documentada en [`docs/MAP_LOGIC.md`](docs/MAP_LOGIC.md).
El icono genérico de gasolineras y su licencia están documentados en
[`docs/poi-brand-assets.md`](docs/poi-brand-assets.md). Se conservan los nombres
de los establecimientos proporcionados por los servicios de mapas, sin sus logotipos.

## Notas técnicas

- El modelo de Gemini Live usado es `gemini-3.1-flash-live-preview` (ver
  `src/composables/useGeminiLive.js`). Los modelos "preview" cambian con el
  tiempo — si deja de responder, revisá el modelo vigente en la
  [documentación de Live API](https://ai.google.dev/gemini-api/docs/live-api).
- El audio del micrófono se captura y convierte a PCM16 mono a 16 kHz en el
  navegador (`src/composables/audio.js`), y el audio de respuesta de Gemini se
  reproduce en streaming a 24 kHz sin cortes perceptibles.
- El backend expone Live API por **WebSocket (`/live`)** y por **HTTP
  (`/api/assistant`)**. El cliente intenta primero WebSocket y cae a HTTP si
  la red lo filtra. `runtime-config` reporta qué modos están activos.
- El plugin nativo de TTS en iOS silencia el mic de Gemini Live mientras
  CoderZay habla, evitando que el VAD ejecute tool calls por "transcripciones"
  de la voz sintética. En web, el fallback `SpeechSynthesis` se coordina con el
  mismo mecanismo.
- `useScreenWakeLock` usa la Screen Wake Lock API estándar (Safari iOS 16.4+ y
  WebView de Capacitor). Si el navegador no la soporta, devuelve `false`
  silenciosamente y la pantalla se apaga normal.
- Los marcadores guardados viven en `localStorage` bajo
  `coderzay:saved-map-markers:v1` (límite 100). Los slots rápidos (Casa,
  Trabajo, Escuela, Casa de mi hijo, Turístico 1/2) se editan desde
  Preferencias.

## Licencia

El código y la documentación originales de Cristian José Zayas Arieta sobre
los que posee derechos de distribución se ofrecen bajo la [licencia MIT](LICENSE).
Puedes usarlos, modificarlos y redistribuirlos, incluso comercialmente, siempre
que conserves el aviso de derechos de autor y la licencia.

La licencia MIT no otorga derechos sobre marcas, logotipos, obras o servicios
de terceros. Consulta [avisos de terceros](THIRD_PARTY_NOTICES.md) y
[licencias de iconos](docs/poi-brand-assets.md). Los recursos de terceros
conservan sus respectivas licencias y condiciones de uso.
