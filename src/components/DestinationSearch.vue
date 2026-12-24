<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useTripStore } from '../store/trip'
import { useTrip } from '../composables/useTrip'
import { searchPlace } from '../services/geocoding'

const props = defineProps({
  open: { type: Boolean, default: false },
  searchScope: { type: Object, default: null },
})
const emit = defineEmits(['close', 'started'])

const trip = useTripStore()
const { startTrip, changeDestination } = useTrip()

const query = ref('')
const suggestions = ref([])
const loading = ref(false)
const error = ref('')
const highlightedIndex = ref(0)
const searchInput = ref(null)

let debounceTimer = null
let abortController = null

const cleanQuery = computed(() => normalizeDestinationQuery(query.value))
const hasSuggestions = computed(() => suggestions.value.length > 0)
const searchLabel = computed(() => (trip.active ? 'Cambiar destino' : 'Destino'))
const placeholder = computed(() => (trip.active ? 'Cambiar a...' : '¿A dónde vas?'))
const showSuggestionPanel = computed(() => loading.value || hasSuggestions.value || !!error.value)
const canSearchGlobally = computed(() => !!error.value && props.searchScope?.mode !== 'global')

watch(
  () => props.open,
  (open) => {
    if (open) nextTick(() => searchInput.value?.focus())
    else resetSearch()
  },
  { immediate: true },
)

watch(
  () => query.value,
  () => {
    error.value = ''
    highlightedIndex.value = 0
    clearTimeout(debounceTimer)
    abortController?.abort()

    const q = cleanQuery.value
    if (q.length < 2) {
      suggestions.value = []
      loading.value = false
      return
    }

    loading.value = true
    debounceTimer = setTimeout(() => runSearch(q), 280)
  },
)

async function runSearch(q) {
  abortController = new AbortController()
  try {
    const bias = trip.lastPosition
      ? { biasLat: trip.lastPosition.lat, biasLon: trip.lastPosition.lon }
      : {}
    const results = await searchPlace(q, {
      limit: 7,
      ...bias,
      scope: props.searchScope,
      matchMode: 'smart',
      signal: abortController.signal,
    })
    suggestions.value = uniquePlaces(results)
    if (!suggestions.value.length) error.value = 'No encontré coincidencias.'
  } catch (err) {
    if (err?.name !== 'AbortError') {
      suggestions.value = []
      error.value = err.message || 'No pude buscar ese destino.'
    }
  } finally {
    loading.value = false
  }
}

async function searchGlobally() {
  if (cleanQuery.value.length < 2 || loading.value) return
  abortController?.abort()
  error.value = ''
  loading.value = true
  abortController = new AbortController()
  try {
    const results = await searchPlace(cleanQuery.value, {
      limit: 7,
      scope: { mode: 'global' },
      matchMode: 'smart',
      signal: abortController.signal,
    })
    suggestions.value = uniquePlaces(results)
    if (!suggestions.value.length) error.value = 'No encontré coincidencias.'
  } catch (err) {
    if (err?.name !== 'AbortError') error.value = err.message || 'No pude buscar ese destino.'
  } finally {
    loading.value = false
  }
}

async function selectPlace(place) {
  if (!place || trip.isCalculating) return
  error.value = ''
  const destination = {
    name: place.name,
    lat: place.lat,
    lon: place.lon,
    fullAddress: place.address || '',
    municipality: place.raw?.address?.city || place.raw?.address?.municipality || '',
  }
  const result = trip.active
    ? await changeDestination({ to: destination })
    : await startTrip({ to: destination })
  if (result?.ok) {
    resetSearch()
    emit('started', destination)
    emit('close')
  } else {
    error.value = result?.summary || 'No pude marcar esa ruta.'
  }
}

function onSubmit() {
  if (hasSuggestions.value) {
    selectPlace(suggestions.value[highlightedIndex.value] || suggestions.value[0])
    return
  }
  if (cleanQuery.value.length >= 2 && !loading.value) runSearch(cleanQuery.value)
}

function moveHighlight(delta) {
  if (!hasSuggestions.value) return
  highlightedIndex.value =
    (highlightedIndex.value + delta + suggestions.value.length) % suggestions.value.length
}

function closeSearch() {
  resetSearch()
  emit('close')
}

function resetSearch() {
  clearTimeout(debounceTimer)
  abortController?.abort()
  query.value = ''
  suggestions.value = []
  loading.value = false
  error.value = ''
  highlightedIndex.value = 0
}

function uniquePlaces(results = []) {
  const seen = new Set()
  return results
    .filter((place) => Number.isFinite(place.lat) && Number.isFinite(place.lon))
    .filter((place) => {
      const key = `${place.name}|${place.address}|${place.lat.toFixed(4)}|${place.lon.toFixed(4)}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

function normalizeDestinationQuery(value) {
  return String(value || '')
    .trim()
    .replace(
      /^(?:coderzay[, ]+)?(?:voy para|vamos para|ir[eé] para|quiero ir|quisiera ir|ll[eé]vame|llevanos|maneja(?:me)?(?: hacia)?|ruta(?: a| para)?|voy|vamos|para|a)\s+/i,
      '',
    )
    .replace(/^(?:a|al|la|el|los|las)\s+/i, '')
    .trim()
}

onBeforeUnmount(() => {
  clearTimeout(debounceTimer)
  abortController?.abort()
})
</script>

<template>
  <section v-if="open" class="destination-search">
    <form class="search-shell" @submit.prevent="onSubmit">
      <button class="close-search" type="button" aria-label="Cerrar búsqueda" @click="closeSearch">×</button>
      <label class="search-field">
        <span>{{ searchLabel }}</span>
        <input
          ref="searchInput"
          v-model="query"
          type="search"
          autocomplete="off"
          spellcheck="false"
          :placeholder="placeholder"
          @keydown.down.prevent="moveHighlight(1)"
          @keydown.up.prevent="moveHighlight(-1)"
          @keydown.esc="closeSearch"
        />
      </label>
      <button class="search-action" type="submit" :disabled="loading || trip.isCalculating">
        {{ trip.isCalculating ? 'Marcando' : 'Ir' }}
      </button>
    </form>

    <div v-if="showSuggestionPanel" class="suggestion-panel">
      <div v-if="loading" class="search-state">Buscando destinos…</div>
      <button
        v-for="(place, index) in suggestions"
        :key="`${place.id || index}-${place.lat}-${place.lon}`"
        type="button"
        :class="['suggestion-row', { highlighted: index === highlightedIndex }]"
        @mouseenter="highlightedIndex = index"
        @mousedown.prevent="selectPlace(place)"
      >
        <span class="pin">⌖</span>
        <span class="suggestion-copy">
          <strong>{{ place.name }}</strong>
          <small>{{ place.address || place.type || 'Destino' }}</small>
        </span>
      </button>
      <div v-if="error && !loading" class="search-error">
        <span>{{ error }}</span>
        <button v-if="canSearchGlobally" type="button" @click="searchGlobally">Buscar globalmente</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.destination-search {
  position: fixed;
  top: 23svh;
  left: 50%;
  z-index: 340;
  width: min(680px, calc(100vw - 28px));
  transform: translateX(-50%);
  pointer-events: auto;
}

.search-shell {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
  padding: 10px;
  background:
    linear-gradient(135deg, rgba(255, 255, 255, 0.14), transparent 36%),
    rgba(5, 6, 9, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 24px;
  box-shadow:
    0 28px 76px -28px rgba(0, 0, 0, 0.88),
    0 0 0 1px rgba(53, 213, 255, 0.08);
  backdrop-filter: blur(22px) saturate(1.2);
}

.close-search {
  position: absolute;
  top: -12px;
  right: -12px;
  z-index: 2;
  width: 34px;
  height: 34px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 50%;
  background: rgba(5, 6, 9, 0.96);
  color: var(--text);
  cursor: pointer;
  font-size: 1.25rem;
  line-height: 1;
  box-shadow: 0 14px 30px -16px rgba(0, 0, 0, 0.8);
}

.search-field {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 12px;
  align-items: center;
  min-height: 54px;
  padding: 0 8px 0 16px;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 16px;
}

.search-field span {
  color: var(--accent-2);
  font-size: 0.72rem;
  font-weight: 900;
  text-transform: uppercase;
}

.search-field input {
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 1.12rem;
  font-weight: 800;
}

.search-field input::placeholder {
  color: rgba(255, 255, 255, 0.58);
}

.search-action {
  min-width: 74px;
  min-height: 54px;
  border: 1px solid rgba(255, 255, 255, 0.92);
  border-radius: 16px;
  background: linear-gradient(180deg, #ffffff, #dfe9f2);
  color: #07090d;
  cursor: pointer;
  font-weight: 950;
}

.search-action:disabled {
  cursor: wait;
  opacity: 0.72;
}

.suggestion-panel {
  margin-top: 8px;
  max-height: min(48svh, 430px);
  overflow: auto;
  padding: 8px;
  background: rgba(5, 6, 9, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 22px;
  box-shadow: 0 22px 64px -26px rgba(0, 0, 0, 0.9);
  backdrop-filter: blur(20px) saturate(1.2);
}

.suggestion-row {
  width: 100%;
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  min-height: 60px;
  border: 1px solid transparent;
  border-radius: 14px;
  background: transparent;
  color: var(--text);
  cursor: pointer;
  text-align: left;
}

.suggestion-row.highlighted,
.suggestion-row:hover {
  background: rgba(53, 213, 255, 0.1);
  border-color: rgba(53, 213, 255, 0.24);
}

.pin {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin-left: 4px;
  border-radius: 50%;
  background: rgba(255, 138, 61, 0.16);
  color: var(--accent);
  font-weight: 900;
}

.suggestion-copy {
  min-width: 0;
}

.suggestion-copy strong,
.suggestion-copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suggestion-copy strong {
  font-size: 0.96rem;
}

.suggestion-copy small,
.search-state,
.search-error {
  color: var(--text-muted);
  font-size: 0.8rem;
}

.search-state,
.search-error {
  padding: 12px 14px;
}

.search-error {
  display: grid;
  gap: 10px;
  color: #ffd3d0;
}

.search-error button {
  justify-self: start;
  min-height: 34px;
  padding: 0 12px;
  border: 1px solid rgba(53, 213, 255, 0.36);
  border-radius: 11px;
  background: rgba(53, 213, 255, 0.12);
  color: var(--accent-2);
  cursor: pointer;
  font-weight: 850;
}

.search-error button:hover {
  background: rgba(53, 213, 255, 0.18);
}

@media (max-width: 760px) {
  .destination-search {
    top: 18svh;
  }

  .search-shell {
    grid-template-columns: 1fr;
  }

  .search-field {
    grid-template-columns: 1fr;
    gap: 2px;
    padding: 8px 12px;
  }

  .search-action {
    width: 100%;
  }
}
</style>
