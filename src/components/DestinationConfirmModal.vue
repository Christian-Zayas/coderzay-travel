<script setup>
import { computed, ref } from 'vue'
import { useTripStore } from '../store/trip'
import { useTrip } from '../composables/useTrip'
import { usePlaceInfo } from '../composables/usePlaceInfo'

/**
 * Modal de confirmación de destino.
 *
 * Aparece cuando el usuario hace click en el mapa (ver TripMap.vue →
 * emits 'destination-preview'). Muestra:
 *  - Nombre del lugar (de Nominatim reverse-geocoding).
 *  - Botón "Copiar" dirección → clipboard.
 *  - Distancia y tiempo estimado (de OSRM).
 *  - Botón "🤖 Más info" → consulta Gemini para obtener teléfono, redes,
 *    horarios, etc.
 *  - Botón "🚀 Iniciar viaje" → llama a useTrip.startTrip({ to: ... })
 *  - Botón "Cancelar" → cierra el modal.
 */
const props = defineProps({
  destination: {
    type: Object,
    required: true,
    // { name, lat, lon, distanceMeters, durationSeconds }
  },
})
const emit = defineEmits(['close', 'started', 'save'])

const trip = useTripStore()
const { startTrip } = useTrip()
const { fetchPlaceInfo } = usePlaceInfo()

const starting = ref(false)
const errorMsg = ref('')

// Estado de la consulta a la IA
const infoLoading = ref(false)
const infoError = ref('')
const placeInfo = ref(null)
const infoSource = ref('') // 'foursquare' | 'openai' | 'minimax'
const infoNote = ref('') // nota sobre el fallback (ej: "OpenAI falló, usé Foursquare")
let infoAbortController = null // permite cancelar la consulta activa

// Estado de "copiado"
const copied = ref(false)

const km = computed(() => (props.destination.distanceMeters / 1000).toFixed(1))
const min = computed(() => Math.round((props.destination.durationSeconds || 0) / 60))
const hasRouteEstimate = computed(() => props.destination.routeAvailable !== false && props.destination.distanceMeters > 0)

const coords = computed(() => {
  const { lat, lon } = props.destination
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`
})

// Lo que mostramos en el modal: nombre corto del lugar.
// Si hay `fullAddress` (de Nominatim), lo usamos como subtítulo debajo.
const displayName = computed(() => props.destination.name || 'Destino seleccionado')
const displaySubtitle = computed(() => props.destination.fullAddress || '')

function buildCopyText() {
  const lines = [displayName.value]
  if (displaySubtitle.value) lines.push(displaySubtitle.value)
  lines.push(coords.value)
  return lines.join('\n')
}

async function copyAddress() {
  const text = buildCopyText()
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      // Fallback para navegadores sin Clipboard API
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    copied.value = true
    setTimeout(() => (copied.value = false), 1800)
  } catch (err) {
    errorMsg.value = 'No pude copiar al portapapeles.'
  }
}

async function loadPlaceInfo() {
  if (infoLoading.value) return
  infoLoading.value = true
  infoError.value = ''
  infoNote.value = ''
  // Timeout duro del lado cliente: si backend + Overpass tardan más de
  // 25s, cortamos. Sin esto, una red caída dejaba infoLoading=true para
  // siempre y el modal mostraba "Consultando a CoderZay…" indefinido.
  infoAbortController = new AbortController()
  const timeoutId = setTimeout(() => infoAbortController?.abort(), 25_000)
  try {
    const result = await fetchPlaceInfo({
      name: props.destination.name,
      fullAddress: props.destination.fullAddress || '',
      municipality: props.destination.municipality || '',
      lat: props.destination.lat,
      lon: props.destination.lon,
    }, { signal: infoAbortController.signal })
    if (result?.ok) {
      placeInfo.value = result.data
      infoSource.value = result.provider || result.source || ''
      infoNote.value = result.note || ''
    } else {
      const parts = []
      if (result?.provider) parts.push(`[${result.provider}]`)
      if (result?.model) parts.push(`modelo: ${result.model}`)
      parts.push(result?.error || 'No pude obtener información.')
      infoError.value = parts.join(' — ')
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      infoError.value = 'La consulta tardó demasiado. Probá de nuevo o revisá tu conexión.'
    } else {
      infoError.value = err?.message || 'Error inesperado al consultar el lugar.'
    }
  } finally {
    clearTimeout(timeoutId)
    infoLoading.value = false
    infoAbortController = null
  }
}

function cancelPlaceInfo() {
  if (!infoLoading.value) return
  infoAbortController?.abort()
}

function openUrl(url) {
  if (!url) return
  const full = url.startsWith('http') ? url : `https://${url}`
  window.open(full, '_blank', 'noopener,noreferrer')
}

function phoneHref(phone) {
  if (!phone) return '#'
  return `tel:${phone.replace(/[^\d+]/g, '')}`
}

function whatsappHref(phone) {
  if (!phone) return '#'
  // wa.me usa solo dígitos (sin + ni espacios ni guiones)
  const digits = phone.replace(/[^\d]/g, '')
  return `https://wa.me/${digits}`
}

async function handleStart() {
  if (starting.value) return
  starting.value = true
  errorMsg.value = ''
  try {
    const result = await startTrip({
      to: {
        name: props.destination.name,
        lat: props.destination.lat,
        lon: props.destination.lon,
      },
    })
    if (result?.ok) {
      emit('started')
    } else {
      errorMsg.value = result?.summary || 'No pude iniciar el viaje.'
    }
  } catch (err) {
    errorMsg.value = err.message || 'Error inesperado.'
  } finally {
    starting.value = false
  }
}

// Lista de campos a mostrar en el panel de info (en orden).
// `link` indica si el valor debe renderizarse como enlace clicable.
const infoFields = [
  { key: 'phone', label: 'Teléfono', icon: '📞', link: 'tel' },
  { key: 'whatsapp', label: 'WhatsApp', icon: '💬', link: 'wa' },
  { key: 'email', label: 'Email', icon: '✉️', link: 'mailto' },
  { key: 'website', label: 'Sitio web', icon: '🌐', link: 'url' },
  { key: 'instagram', label: 'Instagram', icon: '📸', link: 'url' },
  { key: 'facebook', label: 'Facebook', icon: '👥', link: 'url' },
  { key: 'twitter', label: 'X (Twitter)', icon: '🐦', link: 'url' },
  { key: 'tiktok', label: 'TikTok', icon: '🎵', link: 'url' },
  { key: 'youtube', label: 'YouTube', icon: '▶️', link: 'url' },
  { key: 'hours', label: 'Horarios', icon: '🕐' },
  { key: 'price_range', label: 'Precio', icon: '💰' },
  { key: 'rating', label: 'Rating', icon: '⭐' },
  { key: 'category', label: 'Categoría', icon: '🏷️' },
]
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-card" role="dialog" aria-modal="true">
      <header class="modal-head">
        <div class="modal-head-text">
          <div class="modal-eyebrow">Destino</div>
          <h3 class="modal-title">{{ displayName }}</h3>
          <p v-if="displaySubtitle" class="modal-subtitle">{{ displaySubtitle }}</p>
          <div class="modal-coords">
            {{ coords }}
            <button
              class="copy-btn"
              :class="{ copied }"
              :title="copied ? '¡Copiado!' : 'Copiar dirección y coordenadas'"
              @click="copyAddress"
            >
              {{ copied ? '✓ Copiado' : '📋 Copiar' }}
            </button>
          </div>
        </div>
        <button class="modal-close" @click="emit('close')" aria-label="Cerrar">✕</button>
      </header>

      <div class="modal-stats">
        <div class="stat">
          <div class="stat-key">Distancia</div>
          <div v-if="hasRouteEstimate" class="stat-val">{{ km }} <span>km</span></div>
          <div v-else class="stat-unavailable">Sin estimación</div>
        </div>
        <div class="stat">
          <div class="stat-key">Tiempo estimado</div>
          <div v-if="hasRouteEstimate" class="stat-val">{{ min }} <span>min</span></div>
          <div v-else class="stat-unavailable">Sin estimación</div>
        </div>
      </div>

      <!-- Panel de "Más info" -->
      <section class="info-section">
        <div class="info-toggle-row">
          <button
            class="info-toggle"
            :disabled="infoLoading"
            @click="loadPlaceInfo"
          >
            <span v-if="infoLoading" class="info-loading-inline">
              <span class="info-spinner" aria-hidden="true"></span>
              Consultando a CoderZay…
            </span>
            <span v-else-if="placeInfo">🔄 Volver a consultar</span>
            <span v-else>🤖 Más info del lugar (IA)</span>
          </button>
          <button
            v-if="infoLoading"
            type="button"
            class="info-cancel"
            @click="cancelPlaceInfo"
            title="Cancelar la consulta"
          >
            Cancelar
          </button>
        </div>

        <div v-if="infoError" class="info-error">{{ infoError }}</div>

        <div v-if="placeInfo" class="info-grid">
          <div v-if="infoSource" class="info-source">
            Datos de <strong>{{ infoSource === 'foursquare' ? 'Foursquare Places' : infoSource }}</strong>
            <span v-if="infoNote" class="info-note">{{ infoNote }}</span>
          </div>
          <div v-if="placeInfo.description" class="info-description">
            {{ placeInfo.description }}
          </div>
          <ul class="info-list">
            <li
              v-for="f in infoFields.filter(f => placeInfo[f.key] !== undefined && placeInfo[f.key] !== null && placeInfo[f.key] !== '')"
              :key="f.key"
            >
              <span class="info-icon">{{ f.icon }}</span>
              <span class="info-label">{{ f.label }}</span>
              <span class="info-value">
                <a
                  v-if="f.link === 'tel'"
                  :href="phoneHref(placeInfo[f.key])"
                  class="info-link"
                >{{ placeInfo[f.key] }}</a>
                <a
                  v-else-if="f.link === 'wa'"
                  :href="whatsappHref(placeInfo[f.key])"
                  target="_blank"
                  rel="noopener"
                  class="info-link"
                >{{ placeInfo[f.key] }}</a>
                <a
                  v-else-if="f.link === 'mailto'"
                  :href="`mailto:${placeInfo[f.key]}`"
                  class="info-link"
                >{{ placeInfo[f.key] }}</a>
                <a
                  v-else-if="f.link === 'url'"
                  href="#"
                  class="info-link"
                  @click.prevent="openUrl(placeInfo[f.key])"
                >{{ placeInfo[f.key] }}</a>
                <span v-else-if="f.key === 'rating'">⭐ {{ placeInfo[f.key] }} / 5</span>
                <span v-else>{{ placeInfo[f.key] }}</span>
              </span>
            </li>
          </ul>
        </div>
      </section>

      <p v-if="errorMsg" class="modal-error">{{ errorMsg }}</p>
      <p v-if="trip.isCalculating" class="modal-hint">Calculando ruta…</p>

      <div class="modal-actions">
        <button class="btn-ghost" @click="emit('close')" :disabled="starting">
          Cancelar
        </button>
        <button class="btn-primary" @click="handleStart" :disabled="starting || trip.isCalculating">
          {{ starting ? '⏳ Iniciando…' : '🚀 Iniciar viaje' }}
        </button>
        <button class="btn-ghost" @click="emit('save', destination)">Guardar punto</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(4px);
  display: grid;
  place-items: center;
  z-index: 500;
  padding: 20px;
  animation: backdrop-in 0.18s ease;
}
@keyframes backdrop-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

.modal-card {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 22px 24px;
  max-width: 480px;
  width: 100%;
  max-height: 90vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
  animation: card-in 0.22s cubic-bezier(0.18, 0.89, 0.32, 1.28);
}
@keyframes card-in {
  from { transform: translateY(20px) scale(0.96); opacity: 0; }
  to { transform: translateY(0) scale(1); opacity: 1; }
}

.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.modal-head-text {
  flex: 1;
  min-width: 0;
}

.modal-eyebrow {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--accent);
  font-weight: 600;
  margin-bottom: 4px;
}

.modal-title {
  margin: 0 0 6px;
  font-size: 1.1rem;
  color: var(--text);
  line-height: 1.3;
  word-break: break-word;
}

.modal-subtitle {
  margin: 0 0 8px;
  font-size: 0.78rem;
  color: var(--text-muted);
  line-height: 1.4;
  word-break: break-word;
}

.modal-coords {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.78rem;
  color: var(--text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  flex-wrap: wrap;
}

.copy-btn {
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--text);
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 0.74rem;
  cursor: pointer;
  font-family: inherit;
  font-weight: 500;
  transition: background 0.15s ease, color 0.15s ease, transform 0.1s ease;
}
.copy-btn:hover {
  background: color-mix(in srgb, var(--accent) 18%, var(--bg));
  border-color: var(--accent);
}
.copy-btn.copied {
  background: color-mix(in srgb, var(--success) 18%, transparent);
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 50%, transparent);
}

.modal-close {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-muted);
  width: 30px;
  height: 30px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 0.9rem;
  flex-shrink: 0;
}
.modal-close:hover {
  color: var(--text);
  background: var(--bg);
}

.modal-stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.stat {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
}

.stat-key {
  font-size: 0.72rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 4px;
}

.stat-val {
  font-size: 1.4rem;
  font-weight: 700;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.stat-val span {
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--text-muted);
  margin-left: 2px;
}
.stat-unavailable {
  font-size: 0.88rem;
  color: var(--text-muted);
  line-height: 1.4;
}

.info-section {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.info-toggle-row {
  display: flex;
  gap: 8px;
  align-items: stretch;
}

.info-toggle {
  flex: 1;
  min-width: 0;
  padding: 9px 12px;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  color: var(--accent);
  border-radius: 8px;
  cursor: pointer;
  font: inherit;
  font-size: 0.88rem;
  font-weight: 600;
  transition: background 0.15s ease, transform 0.1s ease;
}
.info-toggle:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  transform: translateY(-1px);
}
.info-toggle:disabled {
  opacity: 0.7;
  cursor: progress;
}

.info-loading-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.84rem;
  font-weight: 500;
  color: var(--text-muted);
}

.info-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid color-mix(in srgb, var(--accent) 30%, transparent);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: info-spin 0.7s linear infinite;
  flex-shrink: 0;
}
@keyframes info-spin {
  to { transform: rotate(360deg); }
}

.info-cancel {
  padding: 0 12px;
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-muted);
  border-radius: 8px;
  font: inherit;
  font-size: 0.78rem;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.info-cancel:hover {
  background: var(--bg-elevated);
  color: var(--text);
}

.info-error {
  padding: 8px 10px;
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger) 30%, transparent);
  color: var(--danger);
  border-radius: 6px;
  font-size: 0.8rem;
}

.info-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.info-description {
  font-size: 0.85rem;
  color: var(--text);
  line-height: 1.45;
  padding: 6px 0;
  border-bottom: 1px dashed var(--border);
  margin-bottom: 4px;
}

.info-source {
  font-size: 0.7rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 2px 0 6px;
}
.info-source strong {
  color: var(--accent);
  font-weight: 600;
}
.info-note {
  display: block;
  margin-top: 2px;
  font-size: 0.66rem;
  color: var(--text-muted);
  font-weight: 400;
  text-transform: none;
  letter-spacing: 0;
}

.info-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.info-list li {
  display: grid;
  grid-template-columns: 24px 90px 1fr;
  align-items: center;
  gap: 8px;
  padding: 5px 0;
  font-size: 0.82rem;
}

.info-icon {
  font-size: 0.95rem;
  text-align: center;
}

.info-label {
  color: var(--text-muted);
  font-weight: 500;
}

.info-value {
  color: var(--text);
  word-break: break-word;
}

.info-link {
  color: var(--accent);
  text-decoration: none;
  border-bottom: 1px dashed color-mix(in srgb, var(--accent) 50%, transparent);
}
.info-link:hover {
  border-bottom-style: solid;
}

.modal-hint {
  margin: 0;
  font-size: 0.85rem;
  color: var(--text-muted);
  text-align: center;
}

.modal-error {
  margin: 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--danger) 15%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
  color: var(--danger);
  font-size: 0.85rem;
}

.modal-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}

.btn-ghost,
.btn-primary {
  padding: 10px 18px;
  border-radius: 10px;
  font: inherit;
  font-weight: 600;
  font-size: 0.92rem;
  cursor: pointer;
  border: 1px solid var(--border);
  transition: transform 0.1s ease, background 0.2s ease;
}
.btn-ghost {
  background: transparent;
  color: var(--text);
}
.btn-ghost:hover:not(:disabled) {
  background: var(--bg);
}
.btn-primary {
  background: var(--accent);
  color: var(--accent-contrast);
  border-color: var(--accent);
}
.btn-primary:hover:not(:disabled) {
  transform: translateY(-1px);
  background: color-mix(in srgb, var(--accent) 90%, white);
}
.btn-ghost:disabled,
.btn-primary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
