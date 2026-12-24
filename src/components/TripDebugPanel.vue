<script setup>
import { ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute } from '../composables/useRoute'
import { useTripStore } from '../store/trip'

/**
 * Panel de debug de navegación. NO se muestra en producción.
 * Solo se monta si la URL trae `?debug=1`.
 *
 * Sirve para probar planRoute sin pasar por CoderZay, útil mientras
 * estamos terminando las fases de voz/GPS.
 */
const trip = useTripStore()
const { distanceMeters, drivingDurationSeconds, trafficDelaySeconds, lastError, isCalculating } =
  storeToRefs(trip)

const { planRoute } = useRoute()

const destination = ref('Oaxaca de Juárez')

async function run() {
  if (!destination.value.trim()) return
  await planRoute({ from: null, to: destination.value }).catch(() => {})
}

function clear() {
  trip.clear()
}

function formatDuration(seconds) {
  if (!seconds) return '—'
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  return h > 0 ? `${h} h ${m} min` : `${m} min`
}

function formatDistance(meters) {
  if (!meters) return '—'
  return `${(meters / 1000).toFixed(0)} km`
}
</script>

<template>
  <div class="debug-panel">
    <div class="row">
      <input
        v-model="destination"
        type="text"
        placeholder="Destino de prueba (ej. Oaxaca de Juárez)"
        @keydown.enter="run"
      />
      <button :disabled="isCalculating" @click="run">
        {{ isCalculating ? '…' : 'Probar' }}
      </button>
      <button v-if="trip.active" class="secondary" @click="clear">Limpiar</button>
    </div>
    <div v-if="trip.active" class="stats">
      <span><strong>Destino:</strong> {{ trip.destination?.name }}</span>
      <span><strong>Distancia:</strong> {{ formatDistance(distanceMeters) }}</span>
      <span><strong>ETA:</strong> {{ formatDuration(drivingDurationSeconds) }}</span>
      <span v-if="trafficDelaySeconds">+ {{ formatDuration(trafficDelaySeconds) }} tráfico</span>
    </div>
    <div v-if="lastError" class="error">{{ lastError }}</div>
  </div>
</template>

<style scoped>
.debug-panel {
  position: absolute;
  top: 10px;
  left: 10px;
  right: 56px;
  background: color-mix(in srgb, var(--bg-elevated) 95%, transparent);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px 10px;
  backdrop-filter: blur(6px);
  font-size: 0.85rem;
  z-index: 2;
}

.row {
  display: flex;
  gap: 6px;
}

.row input {
  flex: 1;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font: inherit;
  min-width: 0;
}

.row button {
  padding: 6px 12px;
  border-radius: 6px;
  border: none;
  background: var(--accent);
  color: var(--accent-contrast);
  font-weight: 600;
  cursor: pointer;
  font-size: 0.82rem;
}

.row button.secondary {
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
}

.row button:disabled {
  opacity: 0.6;
  cursor: wait;
}

.stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 6px;
  font-size: 0.78rem;
  color: var(--text-muted);
}

.error {
  margin-top: 6px;
  font-size: 0.78rem;
  color: var(--danger);
}
</style>
