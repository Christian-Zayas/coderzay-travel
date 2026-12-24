<script setup>
defineProps({
  entries: { type: Array, required: true },
})

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })
}
</script>

<template>
  <div class="bitacora">
    <p v-if="!entries.length" class="empty">
      Los lugares que quieras visitar aparecerán aquí. Dile a CoderZay "guárdalo en mi lista".
    </p>
    <ul v-else>
      <li v-for="(entry, i) in entries" :key="i">
        <span class="pin">📍</span>
        <div>
          <p class="place">{{ entry.place }}</p>
          <p v-if="entry.note" class="note">{{ entry.note }}</p>
          <p class="time">{{ formatTime(entry.savedAt) }}</p>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.bitacora {
  height: 100%;
  overflow-y: auto;
}

.empty {
  color: var(--text-muted);
  font-size: 0.9rem;
  padding: 8px 2px;
}

ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

li {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}

.pin {
  font-size: 1.1rem;
  line-height: 1;
}

.place {
  margin: 0;
  font-weight: 600;
  font-size: 0.95rem;
}

.note {
  margin: 2px 0 0;
  font-size: 0.85rem;
  color: var(--text-muted);
}

.time {
  margin: 4px 0 0;
  font-size: 0.72rem;
  color: var(--text-muted);
  opacity: 0.8;
}
</style>
