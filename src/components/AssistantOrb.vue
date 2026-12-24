<script setup>
import { computed } from 'vue'

const props = defineProps({
  state: { type: String, default: 'idle' },
  level: { type: Number, default: 0 },
  label: { type: String, default: 'Hablar con CoderZay' },
})

const emit = defineEmits(['activate'])

const orbStyle = computed(() => {
  const level = Math.min(Math.max(props.level || 0, 0), 1)
  return {
    '--audio-level': level,
    '--orb-scale': 1 + level * 0.18,
    '--orb-glow': `${16 + level * 38}px`,
  }
})
</script>

<template>
  <button
    type="button"
    class="assistant-orb"
    :class="`is-${state}`"
    :style="orbStyle"
    :aria-label="label"
    @click="emit('activate')"
  >
    <span class="orb-wave wave-one" />
    <span class="orb-wave wave-two" />
    <span class="orb-ring outer" />
    <span class="orb-ring inner" />
    <span class="orb-core" />
  </button>
</template>

<style scoped>
.assistant-orb {
  --audio-level: 0;
  --orb-scale: 1;
  --orb-glow: 16px;
  position: relative;
  width: 72px;
  height: 72px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  overflow: visible;
  border: 1px solid rgba(53, 213, 255, 0.42);
  border-radius: 50%;
  background:
    radial-gradient(circle at 50% 50%, rgba(255, 138, 61, 0.72) 0 11%, transparent 12%),
    radial-gradient(circle at 37% 34%, rgba(53, 213, 255, 0.95), transparent 38%),
    radial-gradient(circle at 68% 72%, rgba(255, 138, 61, 0.52), transparent 32%),
    #090c12;
  cursor: pointer;
  box-shadow: 0 0 var(--orb-glow) rgba(53, 213, 255, 0.38), inset 0 0 26px rgba(0, 0, 0, 0.56);
  transform: scale(var(--orb-scale));
  transition: transform 140ms ease, box-shadow 180ms ease, border-color 180ms ease;
}

.assistant-orb::before {
  content: '';
  position: absolute;
  inset: -8px;
  border-radius: inherit;
  background: conic-gradient(from 120deg, transparent, rgba(53, 213, 255, 0.7), rgba(255, 138, 61, 0.65), transparent);
  opacity: 0.42;
  animation: scan 7s linear infinite;
}

.orb-wave { position: absolute; inset: -7px; border: 1px solid rgba(53, 213, 255, 0.36); border-radius: inherit; opacity: 0; }
.orb-ring { position: absolute; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 50%; pointer-events: none; }
.orb-ring.outer { inset: 7px; }
.orb-ring.inner { inset: 18px; border-color: rgba(53, 213, 255, 0.22); }
.orb-core { position: relative; z-index: 2; width: 30%; height: 30%; border-radius: 50%; background: radial-gradient(circle at 42% 34%, rgba(255,255,255,.22), transparent 30%), rgba(5,6,9,.72); box-shadow: 0 0 18px rgba(0,0,0,.75), inset 0 0 16px rgba(255,138,61,.18); }

.is-idle { animation: breathe 4.8s ease-in-out infinite; }
.is-listening { border-color: rgba(53, 213, 255, 0.82); box-shadow: 0 0 calc(var(--orb-glow) + 12px) rgba(53,213,255,.62), inset 0 0 26px rgba(0,0,0,.56); }
.is-listening .orb-wave { animation: listen-wave 1.5s ease-out infinite; opacity: calc(.18 + var(--audio-level) * .7); }
.is-listening .wave-two { animation-delay: .68s; }
.is-processing { background: conic-gradient(from 0deg, #142b3b, #41317f, #0d2634, #142b3b); animation: process-pulse 1.5s ease-in-out infinite; }
.is-processing::before { animation-duration: 1.7s; opacity: .74; }
.is-speaking { border-color: rgba(255, 179, 103, 0.78); box-shadow: 0 0 calc(var(--orb-glow) + 16px) rgba(255,138,61,.42), inset 0 0 26px rgba(0,0,0,.56); }
.is-speaking .orb-wave { border-color: rgba(255, 179, 103, .48); animation: listen-wave 1.25s ease-out infinite; opacity: calc(.16 + var(--audio-level) * .76); }
.is-alert { border-color: rgba(255, 179, 103, .92); box-shadow: 0 0 36px rgba(255,138,61,.58), inset 0 0 26px rgba(0,0,0,.56); animation: alert-pulse 1.35s ease-in-out infinite; }

.assistant-orb:focus-visible { outline: 2px solid #fff; outline-offset: 5px; }

@keyframes breathe { 0%, 100% { transform: scale(.98); filter: saturate(.94); } 50% { transform: scale(1.04); filter: saturate(1.12) brightness(1.08); } }
@keyframes scan { to { transform: rotate(360deg); } }
@keyframes listen-wave { 0% { transform: scale(.76); } 100% { transform: scale(1.3); opacity: 0; } }
@keyframes process-pulse { 0%,100% { transform: scale(.96); } 50% { transform: scale(1.06); } }
@keyframes alert-pulse { 0%,100% { transform: scale(1); } 50% { transform: scale(1.09); } }

@media (max-width: 720px) { .assistant-orb { width: 54px; height: 54px; } }
@media (prefers-reduced-motion: reduce) { .assistant-orb, .assistant-orb::before, .orb-wave { animation: none !important; } }
</style>
