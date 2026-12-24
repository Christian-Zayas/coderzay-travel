<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { SAVED_MARKER_CATEGORIES, SAVED_MARKER_ICONS } from '../services/savedMapMarkers'
import { useTripStore } from '../store/trip'
import { reverseGeocode, searchPlace } from '../services/geocoding'

const props = defineProps({ marker: { type: Object, required: true } })
const emit = defineEmits(['close', 'save'])

const trip = useTripStore()
const { lastPosition } = storeToRefs(trip)

const draft = ref({
  ...props.marker,
  name: props.marker.name || 'Punto guardado',
  address: props.marker.address || '',
  category: props.marker.category || 'custom',
  icon: props.marker.icon || '★',
})
const hasCoords = computed(
  () => Number.isFinite(draft.value.lat) && Number.isFinite(draft.value.lon),
)

// Reverse geocoding al abrir si tenemos coords pero no dirección.
const lookingUpAddress = ref(false)
const addressError = ref('')
const searchQuery = ref('')
const searchResults = ref([])
const searching = ref(false)
let searchTimer = null
let searchRequestId = 0
const abortController = new AbortController()

async function fetchAddressForCurrentCoords() {
  if (!hasCoords.value || draft.value.address) return
  lookingUpAddress.value = true
  addressError.value = ''
  try {
    const place = await reverseGeocode({
      lat: draft.value.lat,
      lon: draft.value.lon,
      signal: abortController.signal,
    })
    draft.value.address = place.fullAddress || place.name || ''
    // Si el marker no tenía nombre personalizado, sugerimos el POI de Nominatim.
    if (!props.marker.id && !props.marker.name && place.shortName) {
      draft.value.name = place.shortName
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {
      addressError.value = 'No pude obtener la dirección. Probá escribirla manualmente.'
    }
  } finally {
    lookingUpAddress.value = false
  }
}

function applySearchResult(result) {
  if (!result) return
  draft.value.lat = result.lat
  draft.value.lon = result.lon
  draft.value.address = result.address || result.name
  if (!draft.value.name || draft.value.name === 'Punto guardado') {
    draft.value.name = result.name
  }
  searchResults.value = []
  searchQuery.value = ''
}

watch(searchQuery, (value) => {
  if (searchTimer) clearTimeout(searchTimer)
  if (!value || value.trim().length < 3) {
    searchResults.value = []
    return
  }
  const requestId = ++searchRequestId
  searchTimer = setTimeout(async () => {
    searching.value = true
    try {
      const results = await searchPlace(value, {
        limit: 5,
        biasLat: draft.value.lat ?? lastPosition.value?.lat,
        biasLon: draft.value.lon ?? lastPosition.value?.lon,
        signal: abortController.signal,
      })
      if (requestId === searchRequestId) searchResults.value = results
    } catch (err) {
      if (err?.name !== 'AbortError' && requestId === searchRequestId) {
        searchResults.value = []
      }
    } finally {
      if (requestId === searchRequestId) searching.value = false
    }
  }, 350)
})

onMounted(() => {
  // Si la prop marker no trae lat/lon (caso QuickPlaces sin GPS), caemos al
  // lastPosition del store.
  if (!hasCoords.value && lastPosition.value) {
    draft.value.lat = lastPosition.value.lat
    draft.value.lon = lastPosition.value.lon
  }
  fetchAddressForCurrentCoords()
})

onBeforeUnmount(() => {
  abortController.abort()
  if (searchTimer) clearTimeout(searchTimer)
})

function close() {
  emit('close')
}

function save() {
  if (!hasCoords.value) {
    addressError.value = 'Falta una ubicación. Buscá una dirección o esperá al GPS.'
    return
  }
  emit('save', { ...draft.value })
}
</script>

<template>
  <div class="saved-editor-backdrop" @click.self="close">
    <form class="saved-editor" @submit.prevent="save">
      <header class="saved-editor-head">
        <div>
          <p class="eyebrow">Punto guardado</p>
          <h2>{{ marker.id ? 'Editar punto' : 'Guardar punto en el mapa' }}</h2>
        </div>
        <button type="button" class="close-btn" aria-label="Cerrar" @click="close">×</button>
      </header>
      <p class="saved-editor-note">
        Buscá una dirección o usá tu ubicación actual. CoderZay la recordará
        para que la próxima vez que le pidas ir a este lugar sepa dónde es.
      </p>

      <label class="field">
        <span>Nombre</span>
        <input v-model="draft.name" required maxlength="100" placeholder="Mi casa" />
      </label>

      <div class="field">
        <span>Buscar dirección</span>
        <input
          v-model="searchQuery"
          type="search"
          maxlength="200"
          autocomplete="off"
          placeholder="Calle, colonia, ciudad…"
        />
        <p v-if="searching" class="hint">Buscando…</p>
        <ul v-if="searchResults.length" class="search-results">
          <li v-for="result in searchResults" :key="result.id">
            <button type="button" @click="applySearchResult(result)">
              <strong>{{ result.name }}</strong>
              <span>{{ result.address }}</span>
            </button>
          </li>
        </ul>
        <p v-else-if="!searching && hasCoords" class="hint">
          También podés mantener la dirección detectada del GPS y mover el pin
          en el mapa si querés ajustar.
        </p>
      </div>

      <label class="field">
        <span>Dirección</span>
        <input
          v-model="draft.address"
          maxlength="300"
          placeholder="Calle Principal #123, Colonia Centro"
        />
        <p v-if="lookingUpAddress" class="hint">Detectando dirección del GPS…</p>
        <p v-else-if="addressError" class="hint hint-error">{{ addressError }}</p>
        <p v-else-if="hasCoords" class="hint">
          Coordenadas: {{ draft.lat.toFixed(4) }}, {{ draft.lon.toFixed(4) }}
        </p>
        <p v-else class="hint hint-error">
          Sin coordenadas todavía. Esperá al GPS o usá el buscador.
        </p>
      </label>

      <label class="field">
        <span>Categoría</span>
        <select v-model="draft.category">
          <option v-for="item in SAVED_MARKER_CATEGORIES" :key="item" :value="item">{{ item }}</option>
        </select>
      </label>

      <div class="field">
        <span>Icono</span>
        <div class="saved-icon-picker" aria-label="Icono del punto">
          <button
            v-for="icon in SAVED_MARKER_ICONS"
            :key="icon"
            type="button"
            :class="{ selected: draft.icon === icon }"
            @click="draft.icon = icon"
          >{{ icon }}</button>
        </div>
      </div>

      <div class="saved-editor-actions">
        <button type="button" class="ghost" @click="close">Cancelar</button>
        <button type="submit" class="primary" :disabled="!hasCoords">Guardar</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.saved-editor-backdrop {
  position: fixed;
  inset: 0;
  z-index: 800;
  display: grid;
  align-items: end;
  justify-items: center;
  padding: 0;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(6px);
}
@media (min-width: 720px) {
  .saved-editor-backdrop {
    align-items: center;
    padding: 20px;
  }
}

.saved-editor {
  width: min(460px, 100%);
  max-height: calc(100svh - 24px);
  overflow-y: auto;
  display: grid;
  gap: 12px;
  padding: 18px 18px 20px;
  border-top-left-radius: 22px;
  border-top-right-radius: 22px;
  border: 1px solid var(--accent-2);
  background: var(--bg-elevated);
  color: var(--text);
  box-shadow: 0 -22px 60px rgba(0, 0, 0, 0.5);
}
@media (min-width: 720px) {
  .saved-editor {
    border-radius: 18px;
    padding: 22px;
    max-height: calc(100svh - 48px);
  }
}

.saved-editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.eyebrow {
  margin: 0 0 2px;
  color: var(--accent-2);
  font-size: 0.66rem;
  font-weight: 900;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.saved-editor-head h2 {
  margin: 0;
  font-size: 1.1rem;
  line-height: 1.2;
}
.close-btn {
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--text);
  cursor: pointer;
  font-size: 1.05rem;
  line-height: 1;
}
.saved-editor-note {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.8rem;
  line-height: 1.4;
}

.field {
  display: grid;
  gap: 6px;
}
.field > span {
  font-weight: 700;
  font-size: 0.84rem;
}
.field input,
.field select {
  min-height: 42px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 0.92rem;
}
.field input:focus,
.field select:focus {
  outline: 2px solid rgba(53, 213, 255, 0.32);
  border-color: var(--accent-2);
}
.hint {
  margin: 2px 0 0;
  color: var(--text-muted);
  font-size: 0.74rem;
}
.hint-error {
  color: #ff8a8a;
}

.search-results {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: grid;
  gap: 4px;
  max-height: 180px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}
.search-results li button {
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  color: var(--text);
  padding: 8px 12px;
  cursor: pointer;
  display: grid;
  gap: 2px;
}
.search-results li button:hover {
  background: rgba(53, 213, 255, 0.1);
}
.search-results strong {
  font-size: 0.88rem;
}
.search-results span {
  color: var(--text-muted);
  font-size: 0.76rem;
}

.saved-icon-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.saved-icon-picker button {
  width: 40px;
  height: 40px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg);
  color: var(--text);
  font-size: 1rem;
  cursor: pointer;
}
.saved-icon-picker .selected {
  border-color: var(--accent-2);
  background: rgba(53, 213, 255, 0.18);
}

.saved-editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
.saved-editor-actions button {
  min-height: 42px;
  padding: 0 18px;
  border-radius: 10px;
  border: 1px solid var(--border);
  font-weight: 700;
  cursor: pointer;
  font-size: 0.92rem;
}
.saved-editor-actions .ghost {
  background: transparent;
  color: var(--text-muted);
}
.saved-editor-actions .primary {
  background: var(--accent-2);
  color: #061018;
  border-color: transparent;
}
.saved-editor-actions .primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
