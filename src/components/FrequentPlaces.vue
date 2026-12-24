<script setup>
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { usePlacesStore } from '../store/places'
import { useTrip } from '../composables/useTrip'

/**
 * Panel de lugares frecuentes.
 *
 *  - Lista los lugares que CoderZay aprendió (frequent + candidates).
 *  - Botón "Ir" → planifica una ruta al lugar (sin pasar por CoderZay, útil
 *    para verificar que las fases 4-9 están bien cableadas).
 *  - Botón "Marcar como casa/trabajo/otro" → etiqueta explícita.
 *
 * No se muestra en producción por defecto; se monta con ?debug=1
 * junto al TripDebugPanel para no contaminar la UI principal.
 */
const places = usePlacesStore()
const { frequent, candidates } = storeToRefs(places)

const editingId = ref(null)
const editLabel = ref('')
const editCategory = ref('other')

const allPlaces = computed(() => [...frequent.value, ...candidates.value])

const { startTrip } = useTrip()

async function go(place) {
  await startTrip({ to: place.name })
}

function startEdit(place) {
  editingId.value = place.id
  editLabel.value = place.userLabel || ''
  editCategory.value = place.category || 'other'
}

function saveEdit(place) {
  places.setLabel({ name: place.name, label: editLabel.value, category: editCategory.value })
  editingId.value = null
}

function cancelEdit() {
  editingId.value = null
}
</script>

<template>
  <div v-if="allPlaces.length" class="places-panel">
    <h3>Lugares frecuentes</h3>
    <ul>
      <li v-for="p in allPlaces" :key="p.id" :class="{ frequent: p.isFrequent }">
        <div class="place-info">
          <div class="place-name">
            <strong>{{ p.userLabel || p.name }}</strong>
            <span v-if="p.userLabel" class="alias">· {{ p.name }}</span>
            <span v-if="p.isFrequent" class="badge">⭐ frecuente</span>
            <span v-else-if="p.isCandidate" class="badge subtle">candidato</span>
          </div>
          <div class="place-meta">
            <span>{{ p.visitCount }} visitas</span>
            <span v-if="p.totalTimeSpent">· {{ p.totalTimeSpent }} min</span>
            <span v-if="p.category">· {{ p.category }}</span>
          </div>
        </div>
        <div class="place-actions">
          <button @click="go(p)">Ir</button>
          <button v-if="editingId !== p.id" class="secondary" @click="startEdit(p)">Etiquetar</button>
        </div>
        <div v-if="editingId === p.id" class="edit-row">
          <input v-model="editLabel" placeholder="Etiqueta (ej. mi casa)" />
          <select v-model="editCategory">
            <option value="home">Casa</option>
            <option value="work">Trabajo</option>
            <option value="gym">Gimnasio</option>
            <option value="cafe">Café</option>
            <option value="other">Otro</option>
          </select>
          <button @click="saveEdit(p)">Guardar</button>
          <button class="secondary" @click="cancelEdit">Cancelar</button>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.places-panel {
  position: absolute;
  top: 70px;
  left: 10px;
  width: 280px;
  max-height: 280px;
  overflow-y: auto;
  background: color-mix(in srgb, var(--bg-elevated) 95%, transparent);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  backdrop-filter: blur(6px);
  font-size: 0.82rem;
  z-index: 2;
}

.places-panel h3 {
  margin: 0 0 8px;
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.places-panel ul {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.places-panel li {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--bg);
}

.places-panel li.frequent {
  border-color: var(--accent);
}

.place-name {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.alias {
  color: var(--text-muted);
  font-size: 0.78rem;
}

.badge {
  font-size: 0.7rem;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  color: var(--accent);
}

.badge.subtle {
  background: var(--border);
  color: var(--text-muted);
}

.place-meta {
  margin-top: 2px;
  font-size: 0.72rem;
  color: var(--text-muted);
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.place-actions {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}

.place-actions button {
  padding: 4px 10px;
  border-radius: 6px;
  border: none;
  background: var(--accent);
  color: var(--accent-contrast);
  font-size: 0.78rem;
  cursor: pointer;
}

.place-actions button.secondary {
  background: var(--bg-elevated);
  color: var(--text);
  border: 1px solid var(--border);
}

.edit-row {
  display: flex;
  gap: 4px;
  margin-top: 6px;
  flex-wrap: wrap;
}

.edit-row input,
.edit-row select {
  padding: 4px 6px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text);
  font: inherit;
  font-size: 0.78rem;
}

.edit-row button {
  padding: 4px 8px;
  border-radius: 6px;
  border: none;
  background: var(--accent);
  color: var(--accent-contrast);
  font-size: 0.78rem;
  cursor: pointer;
}

.edit-row button.secondary {
  background: var(--bg-elevated);
  color: var(--text);
  border: 1px solid var(--border);
}
</style>
