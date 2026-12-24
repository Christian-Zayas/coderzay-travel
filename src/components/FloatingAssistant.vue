<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import AssistantOrb from './AssistantOrb.vue'
import LiveCaptions from './LiveCaptions.vue'
import BitacoraPanel from './BitacoraPanel.vue'

const props = defineProps({
  status: { type: String, required: true },
  volume: { type: Number, required: true },
  transcript: { type: Array, required: true },
  bitacora: { type: Array, required: true },
  active: { type: Boolean, required: true },
  assistantName: { type: String, default: 'CoderZay' },
  alertMessage: { type: String, default: '' },
})

const emit = defineEmits(['toggle-talk', 'open-settings', 'layout-change', 'center-location'])

const legacyExpanded = useLocalStorage('coderzay:assistant-expanded', false)
const legacyCompact = useLocalStorage('coderzay:assistant-compact', false)
const dockMode = useLocalStorage('coderzay:assistant-dock-mode', 'dock')
const expanded = computed(() => dockMode.value === 'expanded')
const compact = computed(() => dockMode.value === 'compact')
const audioLevel = ref(0)
const viewportWidth = ref(typeof window === 'undefined' ? 1024 : window.innerWidth)
const position = useLocalStorage('coderzay:assistant-position', null, {
  serializer: {
    read: (value) => {
      if (!value) return null
      try {
        return JSON.parse(value)
      } catch {
        return null
      }
    },
    write: (value) => JSON.stringify(value),
  },
})
const assistantRoot = ref(null)

let dragging = false
let dragOffset = { x: 0, y: 0 }
let layoutObserver = null
let layoutClampFrame = null

function reportLayout() {
  const height = assistantRoot.value?.getBoundingClientRect?.().height
  if (Number.isFinite(height) && height > 0) emit('layout-change', { height: Math.ceil(height) })
  // A listening/response state can add content after the dock was positioned.
  // Re-clamp the persisted coordinates once layout has settled.
  if (viewportWidth.value > 720 && position.value && !layoutClampFrame) {
    layoutClampFrame = requestAnimationFrame(() => {
      layoutClampFrame = null
      const safe = clampPosition(position.value)
      if (safe.x !== position.value.x || safe.y !== position.value.y) position.value = safe
    })
  }
}

const assistantStyle = computed(() => {
  if (viewportWidth.value <= 720) return {}
  const p = position.value
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return {}
  const safe = clampPosition(p)
  return {
    left: `${safe.x}px`,
    top: `${safe.y}px`,
  }
})
const assistantState = computed(() => {
  if (props.alertMessage) return 'alert'
  if (props.status === 'thinking' || props.status === 'connecting') return 'processing'
  if (props.status === 'speaking') return 'speaking'
  if (props.status === 'listening') return 'listening'
  return 'idle'
})
const layout = computed(() =>
  ['speaking', 'alert'].includes(assistantState.value)
    ? 'response'
    : ['listening', 'processing'].includes(assistantState.value)
      ? 'conversation'
      : 'compact',
)
const effectiveCompact = computed(() => compact.value && layout.value === 'compact')
const stateLabel = computed(() => ({
  idle: 'Listo para navegar',
  listening: 'Te escucho…',
  processing: latestPendingNotice.value || 'Analizando la ruta…',
  speaking: 'Hablando…',
  alert: 'Alerta de navegación',
})[assistantState.value])
const latestUserText = computed(() => [...props.transcript].reverse().find((item) => item.role === 'user')?.text || '')
const latestAssistantText = computed(() => [...props.transcript].reverse().find((item) => item.role === 'coderzay' && !item.pending)?.text || '')
const latestPendingNotice = computed(() => [...props.transcript].reverse().find((item) => item.pending)?.text || '')
const contextText = computed(() => {
  if (assistantState.value === 'alert') return props.alertMessage
  if (assistantState.value === 'listening') return latestUserText.value || 'Puedes preguntarme por la ruta, el tráfico o un destino.'
  if (assistantState.value === 'processing') return latestPendingNotice.value || 'Revisando la información del viaje…'
  return latestAssistantText.value
})
const showLiveContext = computed(() => layout.value !== 'compact' && !!contextText.value)

function handleAudioLevel(event) {
  audioLevel.value = Math.min(1, Math.max(0, Number(event.detail) || 0))
}

function defaultPosition() {
  const width = compact.value ? 94 : expanded.value ? Math.min(680, window.innerWidth - 28) : Math.min(520, window.innerWidth - 28)
  const height = compact.value ? 94 : expanded.value ? 420 : 104
  return clampPosition({
    x: Math.round((window.innerWidth - width) / 2),
    y: Math.round(window.innerHeight - height - 18),
  })
}

function clampPosition(next) {
  const margin = compact.value ? 16 : 10
  const shell = assistantRoot.value
  const rect = shell?.getBoundingClientRect()
  const width = rect?.width || shell?.offsetWidth || Math.min(520, window.innerWidth - 28)
  const height = rect?.height || shell?.offsetHeight || 104
  return {
    x: Math.min(Math.max(margin, next.x), Math.max(margin, window.innerWidth - width - margin)),
    y: Math.min(Math.max(margin, next.y), Math.max(margin, window.innerHeight - height - margin)),
  }
}

function startDrag(event) {
  if (event.button != null && event.button !== 0) return
  const shell = event.currentTarget.closest('.floating-assistant')
  const rect = shell.getBoundingClientRect()
  dragging = true
  dragOffset = {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  }
  if (Number.isFinite(event.pointerId)) shell.setPointerCapture?.(event.pointerId)
  document.body.classList.add('assistant-dragging')
  event.preventDefault()
}

function onPointerMove(event) {
  if (!dragging) return
  position.value = clampPosition({
    x: event.clientX - dragOffset.x,
    y: event.clientY - dragOffset.y,
  })
}

function stopDrag() {
  if (!dragging) return
  dragging = false
  document.body.classList.remove('assistant-dragging')
}

function keepInViewport() {
  viewportWidth.value = window.innerWidth
  position.value = position.value ? clampPosition(position.value) : defaultPosition()
}

onMounted(() => {
  // One-time compatibility migration from the former incompatible booleans.
  if (!['dock', 'compact', 'expanded'].includes(dockMode.value)) dockMode.value = legacyExpanded.value ? 'expanded' : legacyCompact.value ? 'compact' : 'dock'
  if (!position.value) position.value = defaultPosition()
  requestAnimationFrame(keepInViewport)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', stopDrag)
  window.addEventListener('resize', keepInViewport)
  window.addEventListener('coderzay:audio-level', handleAudioLevel)
  if (typeof ResizeObserver !== 'undefined' && assistantRoot.value) {
    layoutObserver = new ResizeObserver(reportLayout)
    layoutObserver.observe(assistantRoot.value)
  }
  requestAnimationFrame(reportLayout)
})

watch(
  () => props.volume,
  (level) => {
    if (level) audioLevel.value = level
  },
)

watch(dockMode, () => {
  requestAnimationFrame(keepInViewport)
})

onBeforeUnmount(() => {
  stopDrag()
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', stopDrag)
  window.removeEventListener('resize', keepInViewport)
  window.removeEventListener('coderzay:audio-level', handleAudioLevel)
  layoutObserver?.disconnect()
  if (layoutClampFrame) cancelAnimationFrame(layoutClampFrame)
})
</script>

<template>
  <aside ref="assistantRoot" :class="['floating-assistant', `layout-${layout}`, { expanded, compact: effectiveCompact }]" :style="assistantStyle">
    <div class="assistant-shell" :class="`state-${assistantState}`" role="complementary" aria-label="Asistente de navegación CoderZay">
      <div class="assistant-main">
        <AssistantOrb
          :state="assistantState"
          :level="audioLevel"
          :label="active ? 'Cerrar enlace con CoderZay' : 'Hablar con CoderZay'"
          @activate="emit('toggle-talk')"
        />

        <button
          v-if="effectiveCompact"
          class="compact-drag"
          type="button"
          title="Arrastrar asistente"
          aria-label="Arrastrar asistente"
          @pointerdown="startDrag"
        >
          <span />
          <span />
          <span />
        </button>

        <button
          v-if="effectiveCompact"
          class="compact-expand"
          type="button"
          title="Mostrar asistente"
          aria-label="Mostrar asistente"
          @click="dockMode = 'dock'"
        >
          +
        </button>

        <div v-if="!effectiveCompact" class="assistant-copy">
          <span class="assistant-kicker">Ruta IA</span>
          <strong>{{ assistantName }}</strong>
          <span class="assistant-state">{{ stateLabel }}</span>
          <button
            class="drag-handle"
            type="button"
            title="Arrastrar asistente"
            aria-label="Arrastrar asistente"
            @pointerdown="startDrag"
          >
            <span />
            <span />
            <span />
          </button>
          <span class="signal-bars" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
        </div>

        <div v-if="!effectiveCompact" class="assistant-actions">
          <button type="button" class="assistant-control" :class="{ active }" @click="emit('toggle-talk')">
            {{ active ? 'Cerrar' : 'Hablar' }}
          </button>
          <button type="button" class="icon-control" aria-label="Centrar ubicación" title="Centrar ubicación" @click="emit('center-location')">◎</button>
          <button type="button" class="icon-control" aria-label="Reducir a ícono" title="Reducir a ícono" @click="dockMode = 'compact'">•</button>
          <button type="button" class="icon-control" aria-label="Expandir asistente" title="Expandir asistente" @click="dockMode = expanded ? 'dock' : 'expanded'">
            {{ expanded ? '−' : '+' }}
          </button>
          <button type="button" class="icon-control" aria-label="Configuración" title="Configuración" @click="emit('open-settings')">⚙</button>
        </div>
      </div>

      <div v-if="showLiveContext && !effectiveCompact" class="assistant-live-context" aria-live="polite">
        <span>{{ assistantState === 'listening' ? 'Transcripción' : assistantState === 'alert' ? 'Navegación' : 'CoderZay' }}</span>
        <p>{{ contextText }}</p>
      </div>

      <div v-if="expanded && !effectiveCompact" class="assistant-panel">
        <section>
          <h2>Conversación</h2>
          <LiveCaptions :transcript="transcript" />
        </section>
        <section>
          <h2>Bitácora</h2>
          <BitacoraPanel :entries="bitacora" />
        </section>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.floating-assistant {
  position: fixed;
  z-index: 450;
  width: min(520px, calc(100vw - 28px));
  pointer-events: none;
  left: 50%;
  top: calc(100svh - 122px - env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  touch-action: none;
  max-height: calc(100svh - 20px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
}

.assistant-shell {
  pointer-events: auto;
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 12px;
  isolation: isolate;
  background:
    linear-gradient(135deg, rgba(255, 255, 255, 0.1), transparent 26%),
    linear-gradient(180deg, rgba(13, 16, 24, 0.96), rgba(2, 3, 7, 0.96));
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 30px;
  padding: 14px;
  box-shadow:
    0 24px 70px -22px rgba(0, 0, 0, 0.88),
    0 0 0 1px rgba(53, 213, 255, 0.08),
    inset 0 1px 0 rgba(255, 255, 255, 0.12);
  backdrop-filter: blur(24px) saturate(1.2);
  max-height: inherit;
  overflow: auto;
}

.floating-assistant[style] {
  transform: none;
}

.assistant-shell::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background:
    linear-gradient(90deg, transparent, rgba(53, 213, 255, 0.16), transparent) 0 0 / 100% 1px no-repeat,
    linear-gradient(90deg, rgba(53, 213, 255, 0.34), transparent 32%, transparent 68%, rgba(255, 138, 61, 0.38)) 0 100% / 100% 2px no-repeat;
  opacity: 0.95;
}

.assistant-shell::after {
  content: '';
  position: absolute;
  left: 82px;
  right: 82px;
  top: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.7), transparent);
  opacity: 0.6;
}

.assistant-shell.listening,
.assistant-shell.speaking {
  border-color: rgba(53, 213, 255, 0.42);
}

.assistant-shell.state-listening,
.assistant-shell.state-speaking {
  border-color: rgba(53, 213, 255, 0.52);
}

.assistant-shell.state-processing {
  border-color: rgba(139, 88, 255, 0.58);
}

.assistant-shell.state-alert {
  border-color: rgba(255, 138, 61, 0.72);
  box-shadow: 0 24px 70px -22px rgba(0, 0, 0, 0.88), 0 0 34px rgba(255, 138, 61, 0.23);
}

.floating-assistant.expanded {
  width: min(680px, calc(100vw - 28px));
}

.floating-assistant.compact {
  width: 96px;
}

.floating-assistant.compact .assistant-shell {
  width: 96px;
  height: 96px;
  padding: 11px;
  border-radius: 50%;
  overflow: visible;
}

.floating-assistant.compact .assistant-main {
  display: grid;
  grid-template-columns: 1fr;
  place-items: center;
  gap: 0;
}

.floating-assistant.compact .orb-button {
  width: 74px;
  height: 74px;
}

.compact-expand {
  position: absolute;
  right: 0;
  bottom: 0;
  z-index: 4;
  width: 30px;
  height: 30px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 50%;
  background: rgba(5, 6, 9, 0.94);
  color: var(--text);
  cursor: pointer;
  font-weight: 900;
  box-shadow: 0 12px 24px -12px rgba(0, 0, 0, 0.8);
}

.compact-drag {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 4;
  display: grid;
  grid-template-columns: repeat(3, 4px);
  grid-template-rows: repeat(2, 4px);
  gap: 3px;
  width: 30px;
  height: 30px;
  place-content: center;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 50%;
  background: rgba(5, 6, 9, 0.94);
  color: var(--text-muted);
  cursor: grab;
  box-shadow: 0 12px 24px -12px rgba(0, 0, 0, 0.8);
  touch-action: none;
}

.compact-drag span,
.compact-drag::before,
.compact-drag::after {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
}

.compact-drag:active {
  cursor: grabbing;
}

.assistant-main {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr) auto;
  gap: 14px;
  align-items: center;
}

.assistant-live-context {
  margin: -2px 2px 0 86px;
  padding: 9px 11px;
  overflow: hidden;
  border: 1px solid rgba(53, 213, 255, 0.16);
  border-radius: 13px;
  background: rgba(53, 213, 255, 0.06);
}

.layout-response .assistant-live-context,
.assistant-shell.state-alert .assistant-live-context {
  border-color: rgba(255, 138, 61, 0.3);
  background: rgba(255, 138, 61, 0.08);
}

.assistant-live-context span {
  display: block;
  margin-bottom: 3px;
  color: var(--accent-2);
  font-size: 0.65rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.assistant-live-context p {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 0.82rem;
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.orb-button {
  --orb-scale: 1;
  --orb-glow: 14px;
  position: relative;
  width: 72px;
  height: 72px;
  border-radius: 50%;
  border: 1px solid rgba(53, 213, 255, 0.42);
  background:
    radial-gradient(circle at 50% 50%, rgba(255, 138, 61, 0.68) 0 11%, transparent 12%),
    radial-gradient(circle at 37% 34%, rgba(53, 213, 255, 0.95), transparent 38%),
    radial-gradient(circle at 68% 72%, rgba(255, 138, 61, 0.5), transparent 32%),
    #090c12;
  padding: 0;
  cursor: pointer;
  display: grid;
  place-items: center;
  box-shadow:
    0 0 var(--orb-glow) rgba(53, 213, 255, 0.38),
    inset 0 0 26px rgba(0, 0, 0, 0.56);
  transform: scale(var(--orb-scale));
  transition: transform 120ms ease, box-shadow 120ms ease;
}

.orb-button::before {
  content: '';
  position: absolute;
  inset: -8px;
  border-radius: inherit;
  background: conic-gradient(from 120deg, rgba(53, 213, 255, 0), rgba(53, 213, 255, 0.68), rgba(255, 138, 61, 0.68), rgba(53, 213, 255, 0));
  opacity: 0.42;
  filter: blur(0.3px);
  animation: assistant-scan 7s linear infinite;
}

.orb-button.listening,
.orb-button.speaking {
  box-shadow:
    0 0 var(--orb-glow) rgba(53, 213, 255, 0.68),
    0 0 42px rgba(255, 138, 61, 0.18),
    inset 0 0 26px rgba(0, 0, 0, 0.56);
}

.orb-button.thinking {
  background:
    conic-gradient(from 0deg, var(--accent), var(--accent-2), var(--accent)),
    #151923;
}

.orb-button.error {
  background:
    radial-gradient(circle at 45% 45%, rgba(255, 255, 255, 0.22), transparent 26%),
    var(--danger);
}

.orb-core {
  position: relative;
  z-index: 2;
  width: 30%;
  height: 30%;
  border-radius: 50%;
  background:
    radial-gradient(circle at 42% 34%, rgba(255, 255, 255, 0.18), transparent 30%),
    rgba(5, 6, 9, 0.72);
  box-shadow:
    0 0 18px rgba(0, 0, 0, 0.75),
    inset 0 0 16px rgba(255, 138, 61, 0.18);
}

.orb-ring {
  position: absolute;
  border-radius: 50%;
  pointer-events: none;
}

.orb-ring.outer {
  inset: 7px;
  border: 1px solid rgba(255, 255, 255, 0.16);
}

.orb-ring.inner {
  inset: 18px;
  border: 1px solid rgba(53, 213, 255, 0.22);
}

.assistant-copy {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
  padding-right: 42px;
}

.assistant-kicker {
  width: max-content;
  border: 1px solid rgba(53, 213, 255, 0.28);
  border-radius: 999px;
  padding: 1px 8px;
  color: var(--accent-2);
  background: rgba(53, 213, 255, 0.08);
  font-size: 0.64rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.12em;
}

.assistant-copy strong {
  color: var(--text);
  font-size: 1.08rem;
  line-height: 1.1;
  letter-spacing: 0.01em;
}

.assistant-state {
  color: var(--text-muted);
  font-size: 0.82rem;
}

.drag-handle {
  position: absolute;
  top: 0;
  right: 0;
  display: grid;
  grid-template-columns: repeat(3, 4px);
  grid-template-rows: repeat(2, 4px);
  gap: 4px;
  width: 34px;
  height: 28px;
  place-content: center;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.06);
  cursor: grab;
  color: var(--text-muted);
  touch-action: none;
}

.drag-handle span,
.drag-handle::before,
.drag-handle::after {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.78;
}

.drag-handle:active {
  cursor: grabbing;
}

.drag-handle:focus-visible {
  outline: 2px solid var(--accent-2);
  outline-offset: 3px;
}

:global(body.assistant-dragging) {
  cursor: grabbing;
  user-select: none;
}

.signal-bars {
  display: flex;
  align-items: end;
  gap: 4px;
  height: 12px;
  margin-top: 3px;
}

.signal-bars i {
  width: 14px;
  height: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.28);
}

.signal-bars i:nth-child(1) {
  background: rgba(53, 213, 255, 0.7);
}

.signal-bars i:nth-child(2) {
  background: rgba(53, 213, 255, 0.5);
}

.signal-bars i:nth-child(4) {
  background: rgba(255, 138, 61, 0.85);
}

.assistant-shell.listening .signal-bars i,
.assistant-shell.speaking .signal-bars i {
  animation: signal-lift 900ms ease-in-out infinite;
}

.assistant-shell.listening .signal-bars i:nth-child(2),
.assistant-shell.speaking .signal-bars i:nth-child(2) {
  animation-delay: 90ms;
}

.assistant-shell.listening .signal-bars i:nth-child(3),
.assistant-shell.speaking .signal-bars i:nth-child(3) {
  animation-delay: 180ms;
}

.assistant-shell.listening .signal-bars i:nth-child(4),
.assistant-shell.speaking .signal-bars i:nth-child(4) {
  animation-delay: 270ms;
}

.assistant-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.assistant-control,
.icon-control {
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.08);
  color: var(--text);
  border-radius: 999px;
  min-height: 34px;
  cursor: pointer;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.assistant-control {
  padding: 0 18px;
  font-weight: 800;
  background: linear-gradient(180deg, #ffffff, #dce6ef);
  color: #07090d;
  border-color: rgba(255, 255, 255, 0.92);
  box-shadow:
    0 12px 28px -18px rgba(255, 255, 255, 0.95),
    0 0 22px rgba(53, 213, 255, 0.18);
}

.assistant-control.active {
  background: var(--danger);
  color: white;
  border-color: var(--danger);
}

.icon-control {
  width: 34px;
  font-size: 1rem;
  color: var(--text);
}

.assistant-panel {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  max-height: min(46vh, 360px);
  overflow: hidden;
}

.assistant-panel section {
  min-height: 180px;
  overflow: auto;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 18px;
  padding: 10px;
}

.assistant-panel h2 {
  margin: 0 0 8px;
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-muted);
}

@media (max-width: 720px) {
  .floating-assistant {
    width: calc(100vw - 24px);
    left: 12px;
    right: 12px;
    top: auto;
    bottom: calc(12px + var(--safe-area-bottom, env(safe-area-inset-bottom, 0px)));
    transform: none;
  }

  .assistant-shell {
    border-radius: 22px;
    padding: 10px;
  }

  .assistant-panel {
    grid-template-columns: 1fr;
  }

  .assistant-main {
    grid-template-columns: 54px minmax(0, 1fr);
    gap: 8px;
  }

  .orb-button {
    width: 54px;
    height: 54px;
  }

  .assistant-main :deep(.assistant-orb) {
    width: 54px;
    height: 54px;
  }

  .assistant-live-context {
    margin-left: 62px;
    padding: 7px 9px;
  }

  .assistant-copy {
    display: none;
  }

  .assistant-actions {
    justify-self: end;
    gap: 6px;
  }

  .assistant-control {
    min-height: 34px;
    padding: 0 12px;
    font-size: 0.9rem;
  }

  .icon-control {
    width: 34px;
    min-height: 34px;
  }

  .floating-assistant.expanded {
    width: calc(100vw - 24px);
  }

  .floating-assistant.compact {
    width: 86px;
    left: auto;
    right: 14px;
    /* El botón compacto también debe quedar fuera del gesto Home de iOS. */
    bottom: calc(16px + var(--safe-area-bottom, env(safe-area-inset-bottom, 0px)));
  }

  .floating-assistant.compact .assistant-shell {
    width: 86px;
    height: 86px;
  }

  .floating-assistant.compact .orb-button {
    width: 66px;
    height: 66px;
  }

  .floating-assistant.compact :deep(.assistant-orb) {
    width: 66px;
    height: 66px;
  }
}

@keyframes assistant-scan {
  to {
    transform: rotate(360deg);
  }
}

@keyframes signal-lift {
  0%,
  100% {
    height: 3px;
    opacity: 0.45;
  }
  50% {
    height: 11px;
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .orb-button::before,
  .assistant-shell.listening .signal-bars i,
  .assistant-shell.speaking .signal-bars i {
    animation: none;
  }
}
</style>
