<script setup>
import { nextTick, watch, useTemplateRef } from 'vue'

const props = defineProps({
  transcript: { type: Array, required: true },
})

const listEl = useTemplateRef('list')

watch(
  () => props.transcript.length,
  async () => {
    await nextTick()
    listEl.value?.scrollTo({ top: listEl.value.scrollHeight, behavior: 'smooth' })
  },
)
</script>

<template>
  <div class="captions" ref="list">
    <p v-if="!transcript.length" class="empty">
      La conversación con CoderZay aparecerá aquí en tiempo real.
    </p>
    <div
      v-for="(entry, i) in transcript"
      :key="i"
      class="bubble"
      :class="[entry.role, { pending: entry.pending }]"
    >
      <span class="who">{{ entry.role === 'user' ? 'Tú' : 'CoderZay' }}</span>
      <p>{{ entry.text }}</p>
    </div>
  </div>
</template>

<style scoped>
.captions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  overflow-y: auto;
  padding: 4px 2px;
}

.empty {
  color: var(--text-muted);
  font-size: 0.9rem;
  text-align: center;
  margin: auto;
}

.bubble {
  max-width: 82%;
  padding: 10px 14px;
  border-radius: 14px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}

.bubble .who {
  display: block;
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--text-muted);
  margin-bottom: 2px;
}

.bubble p {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.4;
}

.bubble.user {
  align-self: flex-end;
  border-color: color-mix(in srgb, var(--accent-2) 35%, var(--border));
}

.bubble.coderzay {
  align-self: flex-start;
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
}

.bubble.pending {
  border-style: dashed;
  animation: pulse-opacity 1.4s ease-in-out infinite;
}

@keyframes pulse-opacity {
  0%,
  100% {
    opacity: 0.65;
  }
  50% {
    opacity: 1;
  }
}
</style>
