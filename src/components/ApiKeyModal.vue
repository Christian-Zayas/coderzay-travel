<script setup>
import { computed, ref, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { usePlacesStore } from '../store/places'
import { useTripStore } from '../store/trip'
import { useTrip } from '../composables/useTrip'
import QuickPlaces from './QuickPlaces.vue'
import {
  DEFAULT_VEHICLE_ICON,
  normalizeVehicleImage,
  safeVehicleIcon,
  VEHICLE_ICON_PRESETS,
} from '../services/vehicleIcon'
import { musicService } from '../services/music'
import { DEFAULT_POI_FILTERS, POI_CATEGORIES, sanitizePoiFilters } from '../services/mapPois'
import { saveMapMarker, listSavedMapMarkers, deleteSavedMapMarker } from '../services/savedMapMarkers'

const props = defineProps({
  open: { type: Boolean, required: true },
  assistantName: { type: String, default: 'CoderZay' },
  vehicleIcon: { type: String, default: DEFAULT_VEHICLE_ICON },
  handsFreeEnabled: { type: Boolean, default: false },
  poiFilters: { type: Object, default: () => DEFAULT_POI_FILTERS },
  bitacora: { type: Array, default: () => [] },
})

const emit = defineEmits([
  'close',
  'update:assistantName',
  'update:vehicleIcon',
  'update:handsFreeEnabled',
  'update:poiFilters',
  'edit-saved-marker',
  'saved-markers-changed',
])

const places = usePlacesStore()
const trip = useTripStore()
const { lastPosition } = storeToRefs(trip)
const { startTrip } = useTrip()

// QuickPlaces: cada vez que un slot vacío se "crea" abrimos el editor de
// SavedMarkerEditor con la categoría y posición pre-cargadas. La edición y
// navegación reusan los markers ya guardados.
function onCreateQuickPlace({ slot, position }) {
  const draft = {
    name: slot.name,
    category: slot.category,
    icon: slot.icon,
    address: '',
    lat: position?.lat ?? null,
    lon: position?.lon ?? null,
  }
  emit('edit-saved-marker', draft)
}

function onEditQuickPlace(marker) {
  emit('edit-saved-marker', { ...marker })
}

async function onNavigateQuickPlace(marker) {
  emit('close')
  const result = await startTrip({
    to: { name: marker.name, lat: marker.lat, lon: marker.lon },
  })
  if (!result?.ok) {
    navigationAlert.value = result?.summary || 'No pude planificar la ruta.'
  }
}

function onDeleteQuickPlace() {
  // deleteSavedMapMarker ya se llamó dentro de QuickPlaces. Re-leemos la
  // lista para que el padre refresque su vista.
  const updated = listSavedMapMarkers()
  emit('saved-markers-changed', updated)
}

const assistantNameDraft = useLocalStorage('coderzay:assistant-name', props.assistantName || 'CoderZay')
const vehicleIconDraft = ref(safeVehicleIcon(props.vehicleIcon))
const vehicleIconError = ref('')
const vehicleIconInput = ref(null)
const handsFreeDraft = ref(props.handsFreeEnabled)
const poiFiltersDraft = ref(sanitizePoiFilters(props.poiFilters))
const musicAuthorization = ref({ loading: false, authorized: false, message: '' })
const navigationAlert = ref('')
const showNavigationHistory = useLocalStorage('coderzay:settings-show-history', true)
const showSavedRoutes = useLocalStorage('coderzay:settings-show-saved-routes', true)
const showFavoriteRoutes = useLocalStorage('coderzay:settings-show-favorite-routes', true)
const showSuggestedRoutes = useLocalStorage('coderzay:settings-show-suggested-routes', true)
const showActivity = useLocalStorage('coderzay:settings-show-activity', true)

const activityStats = computed(() => {
  const allPlaces = places.places || []
  const lastPlace = allPlaces[0]
  const mostVisited = [...allPlaces].sort((a, b) => (b.visitCount || 0) - (a.visitCount || 0))[0]
  return [
    { label: 'Historial', value: props.bitacora.length },
    { label: 'Guardadas', value: allPlaces.length },
    { label: 'Favoritas', value: places.frequent.length },
    { label: 'Sugeridas', value: places.candidates.length },
    { label: 'Más visitado', value: mostVisited?.name || 'Pendiente' },
    { label: 'Última ruta', value: lastPlace?.name || 'Pendiente' },
  ]
})

function save() {
  const cleanName = assistantNameDraft.value.trim() || 'CoderZay'
  assistantNameDraft.value = cleanName
  emit('update:assistantName', cleanName)
  emit('update:vehicleIcon', vehicleIconDraft.value)
  emit('update:handsFreeEnabled', handsFreeDraft.value)
  emit('update:poiFilters', sanitizePoiFilters(poiFiltersDraft.value))
  emit('close')
}

async function refreshMusicAuthorization() {
  if (!musicService.isSupported()) {
    musicAuthorization.value = {
      loading: false,
      authorized: false,
      message: 'Apple Music se controla desde la app instalada en iPhone.',
    }
    return
  }
  musicAuthorization.value = { loading: true, authorized: false, message: 'Comprobando acceso…' }
  const result = await musicService.getAuthorizationStatus()
  musicAuthorization.value = {
    loading: false,
    authorized: !!result.authorized,
    message: result.authorized ? 'Apple Music está conectado.' : 'Apple Music necesita autorización.',
  }
}

async function authorizeAppleMusic() {
  musicAuthorization.value = { loading: true, authorized: false, message: 'Solicitando autorización…' }
  const result = await musicService.requestAuthorization()
  musicAuthorization.value = {
    loading: false,
    authorized: !!result.authorized,
    message: result.authorized
      ? 'Apple Music está conectado.'
      : result.message || 'No se concedió acceso a Apple Music.',
  }
}

function selectVehicleIcon(icon) {
  vehicleIconDraft.value = safeVehicleIcon(icon)
  vehicleIconError.value = ''
}

function openVehicleIconPicker() {
  vehicleIconInput.value?.click()
}

async function onVehicleIconSelected(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  try {
    vehicleIconDraft.value = await normalizeVehicleImage(file)
    vehicleIconError.value = ''
  } catch (error) {
    vehicleIconError.value = error?.message || 'No pude usar esa imagen.'
  }
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    vehicleIconDraft.value = safeVehicleIcon(props.vehicleIcon)
    handsFreeDraft.value = props.handsFreeEnabled
    poiFiltersDraft.value = sanitizePoiFilters(props.poiFilters)
    vehicleIconError.value = ''
    refreshMusicAuthorization()
  },
)
</script>

<template>
  <div v-if="open" class="backdrop" @click.self="emit('close')">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header class="settings-hero">
        <div>
          <p class="eyebrow">Preferencias de viaje</p>
          <h2 id="settings-title">Configura tu navegación</h2>
          <p class="subtitle">Personaliza el asistente, los paneles visibles y el resumen de actividad.</p>
        </div>
        <button class="close-btn" type="button" aria-label="Cerrar configuración" @click="emit('close')">
          ×
        </button>
      </header>

      <div class="settings-layout">
        <aside class="profile-panel" aria-label="Perfil del asistente">
          <div class="assistant-orb" aria-hidden="true">
            <span>{{ assistantNameDraft.slice(0, 1).toUpperCase() }}</span>
          </div>
          <div>
            <p class="profile-label">Asistente activo</p>
            <strong>{{ assistantNameDraft || 'CoderZay' }}</strong>
          </div>
          <div class="quick-stats">
            <span>Rutas</span>
            <strong>{{ places.places.length }}</strong>
            <span>Recientes</span>
            <strong>{{ bitacora.length }}</strong>
          </div>
        </aside>

        <main class="settings-main">
          <label class="name-card">
            <span>Nombre del asistente</span>
            <input v-model="assistantNameDraft" type="text" autocomplete="off" maxlength="24" />
          </label>

          <section class="vehicle-icon-section" aria-label="Icono de mi vehículo">
            <div class="section-title">
              <span>Icono de mi vehículo</span>
              <small>Se guarda solo en este navegador o iPhone.</small>
            </div>
            <div class="vehicle-icon-picker">
              <div class="vehicle-icon-preview">
                <img :src="vehicleIconDraft" alt="Vista previa del icono de vehículo" />
              </div>
              <div class="vehicle-icon-actions">
                <div class="vehicle-icon-gallery" role="list" aria-label="Galería de iconos de vehículo">
                  <button
                    v-for="preset in VEHICLE_ICON_PRESETS"
                    :key="preset.id"
                    type="button"
                    :class="['vehicle-icon-option', { selected: vehicleIconDraft === preset.src }]"
                    :title="preset.label"
                    :aria-label="preset.label"
                    :aria-pressed="vehicleIconDraft === preset.src"
                    @click="selectVehicleIcon(preset.src)"
                  >
                    <img :src="preset.src" :alt="preset.label" />
                  </button>
                </div>
                <div class="vehicle-icon-buttons">
                  <input
                    ref="vehicleIconInput"
                    class="vehicle-icon-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    @change="onVehicleIconSelected"
                  />
                  <button class="vehicle-icon-upload" type="button" @click="openVehicleIconPicker">Elegir imagen</button>
                  <button class="vehicle-icon-reset" type="button" @click="selectVehicleIcon(DEFAULT_VEHICLE_ICON)">Restaurar</button>
                </div>
                <p v-if="vehicleIconError" class="vehicle-icon-error" role="alert">{{ vehicleIconError }}</p>
              </div>
            </div>
          </section>

          <section class="settings-section" aria-label="Asistente manos libres y multimedia">
            <div class="section-title">
              <span>Asistente durante el viaje</span>
              <small>Escucha en primer plano y responde solo después de oír su nombre.</small>
            </div>

            <label class="toggle-card">
              <span class="toggle-icon" aria-hidden="true">◉</span>
              <span class="toggle-copy">
                <strong>Manos libres durante el viaje</strong>
                <small>Se inicia con la ruta y se detiene al cancelar o llegar.</small>
              </span>
              <span class="switch">
                <input v-model="handsFreeDraft" type="checkbox" />
                <i aria-hidden="true"></i>
              </span>
            </label>

            <div class="music-access-card">
              <span class="toggle-icon" aria-hidden="true">♫</span>
              <span class="toggle-copy">
                <strong>Apple Music</strong>
                <small>{{ musicAuthorization.message || 'Autoriza una vez para controlarlo por voz.' }}</small>
              </span>
              <button
                class="music-access-button"
                type="button"
                :disabled="musicAuthorization.loading || musicAuthorization.authorized || !musicService.isSupported()"
                @click="authorizeAppleMusic"
              >
                {{ musicAuthorization.authorized ? 'Conectado' : 'Autorizar' }}
              </button>
            </div>
          </section>

          <section class="settings-section" aria-label="Lugares visibles en el mapa">
            <div class="section-title">
              <span>Lugares visibles en el mapa</span>
              <small>Se muestran al acercarte para no cubrir tu ruta.</small>
            </div>

            <label v-for="category in POI_CATEGORIES" :key="category.id" class="toggle-card">
              <span class="toggle-icon" aria-hidden="true">{{ category.glyph }}</span>
              <span class="toggle-copy">
                <strong>{{ category.label }}</strong>
                <small>{{ category.id === 'fuel' ? 'Muestra gasolineras con un icono genérico.' : 'Toca un punto para verlo y usarlo como destino.' }}</small>
              </span>
              <span class="switch">
                <input v-model="poiFiltersDraft[category.id]" type="checkbox" />
                <i aria-hidden="true"></i>
              </span>
            </label>
          </section>

          <section class="settings-section" aria-label="Mis lugares rápidos">
            <div class="section-title">
              <span>Mis lugares rápidos</span>
              <small>Tocá una tarjeta para ir, editarla o guardar tu ubicación actual.</small>
            </div>
            <QuickPlaces
              :saved-markers="props.savedMarkers"
              :last-position="lastPosition"
              @create="onCreateQuickPlace"
              @edit="onEditQuickPlace"
              @navigate="onNavigateQuickPlace"
              @delete="onDeleteQuickPlace"
            />
          </section>

          <section class="settings-section" aria-label="Paneles visibles">
            <div class="section-title">
              <span>Paneles visibles</span>
              <small>Elige qué quieres tener a mano durante la navegación.</small>
            </div>

            <label class="toggle-card">
              <span class="toggle-icon" aria-hidden="true">↺</span>
              <span class="toggle-copy">
                <strong>Historial de navegación</strong>
                <small>Rutas recientes y destinos buscados.</small>
              </span>
              <span class="switch">
                <input v-model="showNavigationHistory" type="checkbox" />
                <i aria-hidden="true"></i>
              </span>
            </label>

            <label class="toggle-card">
              <span class="toggle-icon" aria-hidden="true">◇</span>
              <span class="toggle-copy">
                <strong>Rutas guardadas</strong>
                <small>Destinos importantes que quieres conservar.</small>
              </span>
              <span class="switch">
                <input v-model="showSavedRoutes" type="checkbox" />
                <i aria-hidden="true"></i>
              </span>
            </label>

            <label class="toggle-card">
              <span class="toggle-icon" aria-hidden="true">☆</span>
              <span class="toggle-copy">
                <strong>Rutas favoritas</strong>
                <small>Lugares frecuentes como casa, trabajo o gimnasio.</small>
              </span>
              <span class="switch">
                <input v-model="showFavoriteRoutes" type="checkbox" />
                <i aria-hidden="true"></i>
              </span>
            </label>

            <label class="toggle-card">
              <span class="toggle-icon" aria-hidden="true">⌁</span>
              <span class="toggle-copy">
                <strong>Rutas sugeridas</strong>
                <small>Atajos basados en tus lugares candidatos.</small>
              </span>
              <span class="switch">
                <input v-model="showSuggestedRoutes" type="checkbox" />
                <i aria-hidden="true"></i>
              </span>
            </label>

            <label class="toggle-card">
              <span class="toggle-icon" aria-hidden="true">≡</span>
              <span class="toggle-copy">
                <strong>Control de actividad</strong>
                <small>Resumen de lo que más visitas y buscas.</small>
              </span>
              <span class="switch">
                <input v-model="showActivity" type="checkbox" />
                <i aria-hidden="true"></i>
              </span>
            </label>
          </section>

          <section v-if="showActivity" class="activity-section" aria-label="Actividad">
            <div class="section-title">
              <span>Actividad</span>
              <small>Una lectura rápida de tus hábitos de ruta.</small>
            </div>
            <div class="activity-grid">
              <div v-for="item in activityStats" :key="item.label" class="activity-card">
                <span>{{ item.label }}</span>
                <strong>{{ item.value }}</strong>
              </div>
            </div>
          </section>

          <div class="actions">
            <button class="ghost" type="button" @click="emit('close')">Cancelar</button>
            <button class="save" type="button" @click="save">Guardar</button>
          </div>
        </main>
      </div>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 600;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(8px);
}

.modal {
  width: min(820px, 100%);
  max-height: calc(100svh - 48px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding: 0;
  background:
    linear-gradient(135deg, rgba(53, 213, 255, 0.11), transparent 28%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.045), transparent 45%),
    var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 18px;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.58);
}

.settings-hero {
  display: flex;
  justify-content: space-between;
  gap: 18px;
  align-items: flex-start;
  padding: 24px 26px 20px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.eyebrow {
  margin: 0 0 4px;
  color: var(--accent-2);
  font-size: 0.72rem;
  font-weight: 900;
  text-transform: uppercase;
}

h2,
h3 {
  margin: 0;
  color: var(--text);
}

h2 {
  font-size: 1.35rem;
  line-height: 1.15;
}

h3 {
  font-size: 0.88rem;
}

.subtitle {
  max-width: 520px;
  margin: 8px 0 0;
  color: var(--text-muted);
  font-size: 0.88rem;
  line-height: 1.45;
}

.close-btn {
  flex: 0 0 auto;
  width: 38px;
  height: 38px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.08);
  color: var(--text);
  cursor: pointer;
  font-size: 1.25rem;
}

.settings-layout {
  display: grid;
  grid-template-columns: 230px minmax(0, 1fr);
  min-height: 0;
}

.profile-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
  background: rgba(0, 0, 0, 0.18);
  border-right: 1px solid rgba(255, 255, 255, 0.08);
}

.assistant-orb {
  width: 82px;
  height: 82px;
  display: grid;
  place-items: center;
  border-radius: 18px;
  background:
    radial-gradient(circle at 38% 36%, rgba(53, 213, 255, 0.88), rgba(53, 213, 255, 0.14) 44%, transparent 66%),
    linear-gradient(145deg, rgba(255, 130, 55, 0.34), rgba(9, 12, 19, 0.78));
  border: 1px solid rgba(255, 255, 255, 0.18);
  box-shadow: inset 0 0 22px rgba(255, 255, 255, 0.08), 0 12px 32px rgba(0, 0, 0, 0.36);
}

.assistant-orb span {
  color: white;
  font-size: 2rem;
  font-weight: 900;
}

.profile-label {
  margin: 0 0 4px;
  color: var(--text-muted);
  font-size: 0.72rem;
  font-weight: 900;
  text-transform: uppercase;
}

.profile-panel strong {
  display: block;
  max-width: 100%;
  overflow: hidden;
  color: var(--text);
  font-size: 1.18rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.quick-stats {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px 14px;
  margin-top: auto;
  padding-top: 18px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}

.quick-stats span {
  color: var(--text-muted);
  font-size: 0.78rem;
}

.quick-stats strong {
  font-size: 0.9rem;
}

.settings-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
}

.name-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 15px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.055);
  color: var(--text);
  font-size: 0.86rem;
  font-weight: 800;
}

.name-card input {
  min-height: 46px;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 0 14px;
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-weight: 700;
}

.name-card input:focus {
  outline: 2px solid rgba(53, 213, 255, 0.34);
  border-color: var(--accent-2);
}

.vehicle-icon-section {
  display: grid;
  gap: 11px;
}

.vehicle-icon-picker {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  gap: 14px;
  align-items: center;
  padding: 12px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.05);
}

.vehicle-icon-preview {
  display: grid;
  width: 88px;
  height: 70px;
  place-items: center;
  overflow: hidden;
  border: 1px solid rgba(53, 213, 255, 0.3);
  border-radius: 13px;
  background: rgba(3, 8, 14, 0.78);
}

.vehicle-icon-preview img {
  width: 76px;
  height: 56px;
  object-fit: contain;
}

.vehicle-icon-actions {
  min-width: 0;
  display: grid;
  gap: 9px;
}

.vehicle-icon-gallery,
.vehicle-icon-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.vehicle-icon-option {
  display: grid;
  width: 46px;
  height: 40px;
  place-items: center;
  padding: 3px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  background: rgba(5, 9, 14, 0.72);
  cursor: pointer;
}

.vehicle-icon-option img {
  width: 40px;
  height: 31px;
  object-fit: contain;
}

.vehicle-icon-option.selected,
.vehicle-icon-option:hover,
.vehicle-icon-option:focus-visible {
  border-color: var(--accent-2);
  outline: none;
  background: rgba(53, 213, 255, 0.13);
}

.vehicle-icon-input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}

.vehicle-icon-upload,
.vehicle-icon-reset {
  min-height: 34px;
  padding: 0 11px;
  border-radius: 10px;
  font: inherit;
  font-size: 0.78rem;
  font-weight: 800;
  cursor: pointer;
}

.vehicle-icon-upload {
  border: 1px solid rgba(53, 213, 255, 0.42);
  background: rgba(53, 213, 255, 0.1);
  color: var(--accent-2);
}

.vehicle-icon-reset {
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-muted);
}

.vehicle-icon-error {
  margin: 0;
  color: #ff9a92;
  font-size: 0.74rem;
}

.settings-section,
.activity-section {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.section-title {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: end;
}

.section-title span {
  color: var(--text);
  font-size: 0.96rem;
  font-weight: 900;
}

.section-title small {
  max-width: 300px;
  color: var(--text-muted);
  font-size: 0.74rem;
  line-height: 1.35;
  text-align: right;
}

.toggle-card,
.music-access-card {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) 50px;
  gap: 14px;
  align-items: center;
  min-height: 68px;
  padding: 12px 14px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.05);
  cursor: pointer;
  transition:
    transform 0.12s ease,
    border-color 0.12s ease,
    background 0.12s ease;
}

.music-access-button {
  min-width: 86px;
  min-height: 38px;
  padding: 0 12px;
  border: 1px solid rgba(53, 213, 255, 0.42);
  border-radius: 10px;
  background: rgba(53, 213, 255, 0.12);
  color: var(--accent-2);
  font: inherit;
  font-size: 0.76rem;
  font-weight: 900;
  cursor: pointer;
}

.music-access-card {
  grid-template-columns: 38px minmax(0, 1fr) auto;
}

.music-access-button:disabled {
  cursor: default;
  opacity: 0.62;
}

.toggle-card:hover {
  transform: translateY(-1px);
  border-color: rgba(53, 213, 255, 0.34);
  background: rgba(53, 213, 255, 0.075);
}

.toggle-icon {
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: rgba(53, 213, 255, 0.12);
  color: var(--accent-2);
  font-size: 1.1rem;
  font-weight: 900;
}

.toggle-copy {
  min-width: 0;
}

.toggle-copy strong,
.toggle-copy small {
  display: block;
}

.toggle-copy strong {
  overflow: hidden;
  color: var(--text);
  font-size: 0.9rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.toggle-copy small {
  margin-top: 3px;
  overflow: hidden;
  color: var(--text-muted);
  font-size: 0.76rem;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.switch {
  position: relative;
  width: 48px;
  height: 28px;
  display: inline-flex;
}

.switch input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.switch i {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  border: 1px solid rgba(255, 255, 255, 0.16);
  transition: background 0.16s ease, border-color 0.16s ease;
}

.switch i::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: white;
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.35);
  transition: transform 0.16s ease;
}

.switch input:checked + i {
  background: linear-gradient(135deg, var(--accent-2), #4ee7a8);
  border-color: rgba(255, 255, 255, 0.28);
}

.switch input:checked + i::after {
  transform: translateX(20px);
}

.activity-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.activity-card {
  min-width: 0;
  min-height: 74px;
  padding: 12px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 14px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.045), transparent),
    var(--bg);
}

.activity-card span,
.activity-card strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-card span {
  color: var(--text-muted);
  font-size: 0.72rem;
  text-transform: uppercase;
}

.activity-card strong {
  color: var(--text);
  font-size: 1.02rem;
  margin-top: 8px;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 2px;
  padding-top: 18px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.ghost,
.save {
  min-height: 40px;
  border-radius: 12px;
  padding: 0 16px;
  cursor: pointer;
  font: inherit;
  font-weight: 800;
}

.ghost {
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text);
}

.save {
  border: 1px solid var(--accent);
  background: var(--accent);
  color: var(--accent-contrast);
}

@media (max-width: 640px) {
  .backdrop {
    padding: 12px;
  }

  .settings-hero {
    padding: 20px;
  }

  .settings-layout {
    grid-template-columns: 1fr;
  }

  .profile-panel {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    border-right: 0;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    padding: 18px 20px;
  }

  .assistant-orb {
    width: 62px;
    height: 62px;
    border-radius: 15px;
  }

  .quick-stats {
    grid-column: 1 / -1;
    margin-top: 0;
  }

  .settings-main {
    padding-left: 20px;
    padding-right: 20px;
  }

  .vehicle-icon-picker {
    grid-template-columns: 72px minmax(0, 1fr);
  }

  .vehicle-icon-preview {
    width: 72px;
    height: 62px;
  }

  .section-title {
    display: block;
  }

  .section-title small {
    display: block;
    max-width: none;
    margin-top: 3px;
    text-align: left;
  }

  .toggle-card {
    grid-template-columns: 36px minmax(0, 1fr) 48px;
    gap: 10px;
  }

  .activity-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 420px) {
  .activity-grid {
    grid-template-columns: 1fr;
  }

  .actions {
    flex-direction: column-reverse;
  }

  .ghost,
  .save {
    width: 100%;
  }
}

@media (max-height: 760px) and (min-width: 641px) {
  .settings-hero {
    padding-top: 18px;
    padding-bottom: 16px;
  }

  .subtitle {
    display: none;
  }

  .profile-panel,
  .settings-main {
    padding-top: 18px;
    padding-bottom: 18px;
  }
}
</style>
