<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useTripStore } from '../store/trip'

defineProps({
  minimized: { type: Boolean, default: false },
})

/**
 * Estado del viaje activo: destino, km, ETA (con paradas), tráfico, paradas.
 *
 * Además muestra:
 *  - Hora actual del sistema (en vivo, actualizada cada 30s).
 *  - Hora estimada de llegada = now + finalEtaMinutes.
 *  - Última parada registrada con su hora y duración.
 *  - Parada pendiente (possibleStop) si el sistema detectó una.
 */
const trip = useTripStore()
const {
  active,
  destination,
  distanceKm,
  finalEtaMin,
  trafficDelaySeconds,
  routeProvider,
  trafficIncidentCount,
  alternatives,
  stops,
  accumulatedStopTime,
  pendingStop,
  startedAt,
  isOffRoute,
  isTracking,
  isCalculating,
  lastError,
} = storeToRefs(trip)

const delayMin = computed(() => Math.round(trafficDelaySeconds.value / 60))
const stopMin = computed(() => Math.round(accumulatedStopTime.value / 60))

// Hora actual del sistema, refrescada cada 30s para que el ETA "se mueva" en vivo.
const now = ref(Date.now())
let tickInterval = null
onMounted(() => {
  tickInterval = setInterval(() => {
    now.value = Date.now()
  }, 30 * 1000)
})
onBeforeUnmount(() => {
  if (tickInterval) clearInterval(tickInterval)
})

/** Formatea un timestamp ISO a hora local HH:MM. */
function formatTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

/** Devuelve la hora estimada de llegada = now + finalEtaMinutes (formato HH:MM). */
const etaTime = computed(() => {
  if (!active.value) return '—'
  const eta = new Date(now.value + finalEtaMin.value * 60_000)
  return eta.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
})

/** Reloj actual HH:MM, en vivo. */
const currentTime = computed(() => {
  return new Date(now.value).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  })
})

/** Hora de salida del viaje. */
const startTime = computed(() => formatTime(startedAt.value))

/** Última parada registrada (la más reciente en el array). */
const lastStop = computed(() => stops.value?.[0] || null)

function formatStopDuration(min) {
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return `${h} h ${m} min`
}
</script>

<template>
  <div v-if="active" :class="['trip-status', { minimized }]">
    <div class="header">
      <span class="dest">📍 {{ destination?.name }}</span>
      <span v-if="isTracking" class="tracking">🛰️ tracking</span>
      <span v-if="routeProvider" class="provider">{{ routeProvider }}</span>
    </div>

    <div v-if="minimized" class="mini-status">
      <span>
        <strong>{{ distanceKm }}</strong>
        km
      </span>
      <span>
        <strong>{{ finalEtaMin }}</strong>
        min
      </span>
      <span>
        <strong>{{ etaTime }}</strong>
        llegada
      </span>
    </div>

    <!-- Banda de horas: actual · salida · ETA -->
    <div v-if="!minimized" class="times">
      <div class="time-block">
        <span class="time-label">Hora actual</span>
        <span class="time-value">{{ currentTime }}</span>
      </div>
      <div class="time-block">
        <span class="time-label">Salida</span>
        <span class="time-value">{{ startTime }}</span>
      </div>
      <div class="time-block primary">
        <span class="time-label">Llegada estimada</span>
        <span class="time-value">⏱ {{ etaTime }}</span>
      </div>
    </div>

    <div v-if="!minimized" class="metrics">
      <div class="metric">
        <span class="value">{{ distanceKm }}</span>
        <span class="label">km</span>
      </div>
      <div class="metric">
        <span class="value">{{ finalEtaMin }}</span>
        <span class="label">min ETA</span>
      </div>
      <div v-if="delayMin" class="metric warn">
        <span class="value">+{{ delayMin }}</span>
        <span class="label">tráfico</span>
      </div>
      <div v-if="trafficIncidentCount" class="metric warn">
        <span class="value">{{ trafficIncidentCount }}</span>
        <span class="label">incidentes</span>
      </div>
      <div v-if="alternatives.length" class="metric">
        <span class="value">{{ alternatives.length }}</span>
        <span class="label">alternativas</span>
      </div>
      <div v-if="stopMin" class="metric">
        <span class="value">{{ formatStopDuration(stopMin) }}</span>
        <span class="label">paradas</span>
      </div>
    </div>

    <!-- Última parada registrada -->
    <div v-if="!minimized && lastStop" class="last-stop">
      <div class="last-stop-head">
        <span class="last-stop-icon">⏸</span>
        <strong>Última parada: {{ lastStop.place }}</strong>
      </div>
      <div class="last-stop-meta">
        <span>{{ formatTime(lastStop.startedAt) }} → {{ formatTime(lastStop.endedAt) }}</span>
        <span>· {{ lastStop.durationMin }} min</span>
        <span class="reason">{{ lastStop.reason }}</span>
      </div>
    </div>

    <!-- Parada pendiente detectada -->
    <div v-if="!minimized && pendingStop" class="pending-stop">
      <div class="pending-stop-head">
        <span class="dot">●</span>
        <strong>Posible parada en {{ pendingStop.place }}</strong>
      </div>
      <div class="pending-stop-meta">
        Detectada a las {{ formatTime(pendingStop.startedAt) }} ·
        <span class="muted">avisame si paraste o seguís</span>
      </div>
    </div>

    <div v-if="!minimized && isOffRoute" class="off-route">⚠️ Te desviaste, recalculando…</div>
    <div v-if="!minimized && isCalculating" class="muted">Recalculando…</div>
    <div v-if="lastError" class="error">{{ lastError }}</div>

    <details v-if="!minimized && stops.length > 1" class="stops">
      <summary>{{ stops.length }} paradas registradas</summary>
      <ul>
        <li v-for="s in stops" :key="s.endedAt">
          <strong>{{ s.place }}</strong> · {{ formatTime(s.startedAt) }} ·
          {{ s.durationMin }} min · {{ s.reason }}
        </li>
      </ul>
    </details>
  </div>
</template>

<style scoped>
.trip-status {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px 14px;
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.trip-status.minimized {
  gap: 8px;
  padding: 10px 12px;
}

.header {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 0.92rem;
}

.dest {
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tracking {
  font-size: 0.75rem;
  color: var(--success);
  background: color-mix(in srgb, var(--success) 15%, transparent);
  padding: 2px 8px;
  border-radius: 999px;
}

.provider {
  font-size: 0.7rem;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 2px 8px;
  text-transform: uppercase;
}

.mini-status {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.mini-status span {
  min-width: 0;
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text-muted);
  font-size: 0.68rem;
  text-transform: uppercase;
}

.mini-status strong {
  display: block;
  color: var(--text);
  font-size: 0.98rem;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  text-transform: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* === Banda de horas === */
.times {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.time-block {
  display: flex;
  flex-direction: column;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 6px 10px;
  flex: 1 1 0;
  min-width: 90px;
}

.time-block.primary {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--bg));
}

.time-label {
  font-size: 0.7rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.time-value {
  font-size: 1rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

/* === Métricas (km, min, tráfico, paradas) === */
.metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.metric {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 6px 10px;
  min-width: 80px;
  flex: 1 1 0;
}

.metric .value {
  font-size: 1.2rem;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.metric .label {
  font-size: 0.7rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.metric.warn {
  border-color: #d97706;
  color: #d97706;
}

/* === Última parada === */
.last-stop {
  background: color-mix(in srgb, var(--success) 10%, var(--bg));
  border: 1px solid var(--success);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 0.85rem;
}

.last-stop-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 2px;
}

.last-stop-icon {
  color: var(--success);
  font-size: 1rem;
}

.last-stop-meta {
  color: var(--text-muted);
  font-size: 0.78rem;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.last-stop-meta .reason {
  text-transform: capitalize;
  padding: 0 4px;
  background: color-mix(in srgb, var(--text-muted) 20%, transparent);
  border-radius: 4px;
}

/* === Parada pendiente (detección automática) === */
.pending-stop {
  background: color-mix(in srgb, #6c63ff 15%, var(--bg));
  border: 1px solid #6c63ff;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 0.85rem;
}

.pending-stop-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 2px;
}

.pending-stop-head .dot {
  color: #6c63ff;
  animation: pulse 1.2s ease-in-out infinite;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.4;
  }
}

.pending-stop-meta {
  color: var(--text-muted);
  font-size: 0.78rem;
}

.muted {
  color: var(--text-muted);
}

.off-route {
  background: color-mix(in srgb, var(--danger) 15%, transparent);
  border: 1px solid var(--danger);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 0.85rem;
  color: var(--danger);
}

.error {
  color: var(--danger);
  font-size: 0.85rem;
}

.stops {
  font-size: 0.82rem;
}

.stops summary {
  cursor: pointer;
  color: var(--text-muted);
}

.stops ul {
  list-style: none;
  padding: 6px 0 0;
  margin: 0;
}

.stops li {
  padding: 4px 0;
  border-top: 1px solid var(--border);
}
</style>
