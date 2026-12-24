<script setup>
defineProps({
  destinationName: { type: String, default: '' },
})

const emit = defineEmits(['close', 'confirm'])
</script>

<template>
  <div class="cancel-route-backdrop" @click.self="emit('close')">
    <section class="cancel-route-modal" role="dialog" aria-modal="true" aria-labelledby="cancel-route-title">
      <span class="cancel-route-icon" aria-hidden="true">!</span>
      <h2 id="cancel-route-title">¿Cancelar esta ruta?</h2>
      <p>
        Dejarás de navegar hacia
        <strong>{{ destinationName || 'este destino' }}</strong>.
      </p>
      <div class="cancel-route-actions">
        <button type="button" class="keep-route" @click="emit('close')">Seguir navegando</button>
        <button type="button" class="confirm-cancel" @click="emit('confirm')">Sí, cancelar ruta</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cancel-route-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
}

.cancel-route-modal {
  width: min(100%, 390px);
  padding: 24px;
  border: 1px solid rgba(255, 93, 82, 0.42);
  border-radius: 20px;
  background: var(--nav-panel, #12151c);
  box-shadow: 0 26px 70px rgba(0, 0, 0, 0.5);
  color: var(--text, #fff);
  text-align: center;
}

.cancel-route-icon {
  display: grid;
  width: 42px;
  height: 42px;
  margin: 0 auto 12px;
  place-items: center;
  border-radius: 50%;
  background: rgba(255, 93, 82, 0.16);
  color: var(--danger, #ff5d52);
  font-size: 1.35rem;
  font-weight: 900;
}

h2 { margin: 0; font-size: 1.28rem; }
p { margin: 9px 0 20px; color: var(--text-muted, #b8bdc7); line-height: 1.45; }
p strong { color: var(--text, #fff); }

.cancel-route-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
.cancel-route-actions button { min-height: 42px; border-radius: 11px; font: inherit; font-weight: 800; cursor: pointer; }
.keep-route { border: 1px solid var(--nav-border, rgba(255,255,255,.2)); background: transparent; color: var(--text, #fff); }
.confirm-cancel { border: 1px solid var(--danger, #ff5d52); background: var(--danger, #ff5d52); color: #fff; }
</style>
