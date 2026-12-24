<script setup>
import { computed } from 'vue'

const props = defineProps({
  status: { type: String, required: true },
  volume: { type: Number, default: 0 },
})

const scale = computed(() => 1 + Math.min(props.volume, 1) * 0.35)
const glow = computed(() => 18 + Math.min(props.volume, 1) * 55)

const label = computed(
  () =>
    ({
      idle: 'Toca para iniciar el enlace con CoderZay',
      connecting: 'Estableciendo enlace…',
      listening: 'Escaneando tu voz…',
      thinking: 'Procesando…',
      speaking: 'Transmitiendo respuesta…',
      error: 'Enlace interrumpido',
    })[props.status] ?? '',
)
</script>

<template>
  <div class="orb-wrap">
    <div class="hud-ring" :class="status">
      <div
        class="orb"
        :class="status"
        :style="{ '--scale': scale, '--glow': glow + 'px' }"
      >
        <div class="orb-core" />
      </div>
    </div>
    <p class="orb-label">{{ label }}</p>
  </div>
</template>

<style scoped>
.orb-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 22px;
}

.hud-ring {
  width: 192px;
  height: 192px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: conic-gradient(
    from 0deg,
    color-mix(in srgb, var(--neon) 70%, transparent) 0deg,
    transparent 40deg,
    transparent 320deg,
    color-mix(in srgb, var(--neon) 70%, transparent) 360deg
  );
  animation: spin 6s linear infinite;
  padding: 6px;
}

.hud-ring.idle {
  opacity: 0.55;
  animation-duration: 10s;
}

.hud-ring.listening {
  animation-duration: 3s;
}

.hud-ring.thinking {
  animation-duration: 1.4s;
}

.hud-ring.speaking {
  animation-duration: 2.2s;
}

.hud-ring.error {
  background: conic-gradient(
    from 0deg,
    color-mix(in srgb, var(--danger) 70%, transparent) 0deg,
    transparent 40deg,
    transparent 320deg,
    color-mix(in srgb, var(--danger) 70%, transparent) 360deg
  );
}

.orb {
  --scale: 1;
  --glow: 18px;
  width: 160px;
  height: 160px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: radial-gradient(circle at 32% 28%, var(--accent), var(--accent-2) 78%);
  transform: scale(var(--scale));
  transition: transform 90ms linear, box-shadow 90ms linear, filter 300ms ease;
  box-shadow: 0 0 var(--glow) color-mix(in srgb, var(--accent) 55%, transparent);
}

.orb.idle {
  filter: saturate(0.7);
  box-shadow: 0 0 18px color-mix(in srgb, var(--accent) 25%, transparent);
}

.orb.connecting {
  animation: pulse 1.1s ease-in-out infinite;
}

.orb.thinking {
  animation: spin 1.6s linear infinite;
  background: conic-gradient(from 0deg, var(--accent), var(--accent-2), var(--accent));
}

.orb.error {
  background: radial-gradient(circle at 32% 28%, var(--danger), #7a1f1f 80%);
}

.orb-core {
  width: 46%;
  height: 46%;
  border-radius: 50%;
  background: color-mix(in srgb, var(--accent-contrast) 88%, transparent);
  opacity: 0.35;
}

.orb-label {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.78rem;
  font-family: ui-monospace, 'SF Mono', Consolas, monospace;
  text-transform: uppercase;
  letter-spacing: 0.12em;
}

@keyframes pulse {
  0%,
  100% {
    transform: scale(0.94);
  }
  50% {
    transform: scale(1.05);
  }
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
