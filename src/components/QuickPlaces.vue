<script setup>
import { computed } from 'vue'
import {
  QUICK_PLACE_SLOTS,
  deleteSavedMapMarker,
  saveMapMarker,
} from '../services/savedMapMarkers'
import { useTripStore } from '../store/trip'

/**
 * Sección "Mis lugares rápidos" dentro de las Preferencias de viaje.
 *
 * Renderiza una tarjeta por cada slot predefinido (Casa, Trabajo, Escuela,
 * Casa de mi hijo, Turístico 1, Turístico 2). Si el usuario ya guardó un
 * punto con esa categoría, la tarjeta muestra el nombre y la dirección,
 * y expone tres acciones: Ir (planifica ruta), Editar (abre el editor
 * de SavedMarkerEditor) y Borrar. Si todavía no guardó nada, la tarjeta
 * invita a hacerlo tomando la posición GPS actual.
 */
const props = defineProps({
  savedMarkers: { type: Array, default: () => [] },
  lastPosition: { type: Object, default: null },
})
const emit = defineEmits(['create', 'edit', 'navigate', 'delete'])

const trip = useTripStore()

const slots = computed(() => {
  // Indexar los markers guardados por categoría para lookup O(1).
  const byCategory = new Map()
  for (const marker of props.savedMarkers || []) {
    if (!byCategory.has(marker.category)) byCategory.set(marker.category, marker)
  }
  return QUICK_PLACE_SLOTS.map((slot) => {
    const marker = byCategory.get(slot.category)
    return {
      ...slot,
      marker,
      filled: Boolean(marker),
    }
  })
})

const hasGps = computed(() => {
  const pos = props.lastPosition
  return pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon)
})

function onCreate(slot) {
  if (!hasGps.value) {
    // Sin GPS no podemos tomar la posición actual. Avisamos y dejamos que el
    // usuario edite en el editor igual — el marker se crea con coordenadas
    // faltantes y el editor las va a pedir.
    emit('create', { slot, position: null })
    return
  }
  const position = { lat: props.lastPosition.lat, lon: props.lastPosition.lon }
  emit('create', { slot, position })
}

function onNavigate(slot) {
  if (!slot.marker) return
  emit('navigate', slot.marker)
}

function onEdit(slot) {
  if (!slot.marker) return
  emit('edit', slot.marker)
}

function onDelete(slot) {
  if (!slot.marker) return
  // Borramos directamente — la confirmación visual es responsabilidad de
  // la sección padre (en Preferencias podemos añadir un confirm más tarde).
  deleteSavedMapMarker(slot.marker.id)
  emit('delete', slot.marker)
}
</script>

<template>
  <section class="quick-places" aria-label="Mis lugares rápidos">
    <div class="section-title">
      <span>Mis lugares rápidos</span>
      <small>Tocá una tarjeta para ir, editarla o guardar tu ubicación actual.</small>
    </div>
    <ul class="quick-places-grid">
      <li
        v-for="slot in slots"
        :key="slot.id"
        :class="['quick-place-card', { filled: slot.filled, empty: !slot.filled }]"
      >
        <div class="quick-place-head">
          <span class="quick-place-icon" aria-hidden="true">{{ slot.icon }}</span>
          <div class="quick-place-meta">
            <strong>{{ slot.marker?.name || slot.name }}</strong>
            <span v-if="slot.marker?.address" class="quick-place-address">
              {{ slot.marker.address }}
            </span>
            <span v-else-if="!slot.filled" class="quick-place-hint">
              Sin guardar · usá tu GPS actual
            </span>
          </div>
        </div>
        <div v-if="slot.filled" class="quick-place-actions">
          <button type="button" class="primary" @click="onNavigate(slot)">Ir</button>
          <button type="button" class="secondary" @click="onEdit(slot)">Editar</button>
          <button type="button" class="ghost" @click="onDelete(slot)">Borrar</button>
        </div>
        <div v-else class="quick-place-actions">
          <button type="button" class="primary" @click="onCreate(slot)">Guardar aquí</button>
        </div>
      </li>
    </ul>
    <p v-if="!hasGps" class="quick-places-warning">
      Sin señal de GPS todavía: la tarjeta usará coordenadas vacías. Esperá unos
      segundos a que CoderZay obtenga tu ubicación.
    </p>
  </section>
</template>

<style scoped>
.quick-places {
  display: grid;
  gap: 11px;
}

.section-title {
  display: grid;
  gap: 4px;
}
.section-title span {
  font-weight: 800;
  font-size: 0.95rem;
  color: var(--text);
}
.section-title small {
  color: var(--text-muted);
  font-size: 0.8rem;
}

.quick-places-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}

.quick-place-card {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.045);
}
.quick-place-card.filled {
  border-color: rgba(53, 213, 255, 0.34);
  background: rgba(53, 213, 255, 0.06);
}
.quick-place-card.empty {
  border-style: dashed;
  opacity: 0.92;
}

.quick-place-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.quick-place-icon {
  flex: 0 0 auto;
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: rgba(53, 213, 255, 0.18);
  color: var(--text);
  font-size: 1.1rem;
}
.quick-place-meta {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.quick-place-meta strong {
  color: var(--text);
  font-size: 0.92rem;
  font-weight: 800;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quick-place-address {
  color: var(--text-muted);
  font-size: 0.78rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quick-place-hint {
  color: var(--text-muted);
  font-size: 0.76rem;
  font-style: italic;
}

.quick-place-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.quick-place-actions button {
  min-height: 36px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text);
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}
.quick-place-actions button.primary {
  background: rgba(53, 213, 255, 0.92);
  color: #061018;
  border-color: transparent;
}
.quick-place-actions button.secondary {
  background: rgba(255, 255, 255, 0.08);
}
.quick-place-actions button.ghost {
  background: transparent;
  color: var(--text-muted);
}

.quick-places-warning {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 0.78rem;
}
</style>
