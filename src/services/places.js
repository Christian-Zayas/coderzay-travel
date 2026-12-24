// Servicio de lugares frecuentes.
//
// Decisiones:
//  - Capa de abstracción (PlacesRepository) para poder cambiar a backend
//    en el futuro sin tocar la UI ni CoderZay.
//  - Implementación local: localStorage. No usamos RequestBin para esto
//    porque es estado privado del usuario, no telemetría.
//  - Heurística de "frecuente" combina 3 señales:
//      a) conteo de visitas
//      b) tiempo total acumulado
//      c) etiqueta explícita del usuario (casa, trabajo, etc.)
//  - Se vuelve "candidato" con score >= 60 y "frecuente" con score >= 100.

const STORAGE_KEY = 'coderzay:places'

const CANDIDATE_THRESHOLD = 60
const FREQUENT_THRESHOLD = 100

function loadAll() {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

function saveAll(places) {
  if (typeof localStorage === 'undefined') return
  localStorage.setItem(STORAGE_KEY, JSON.stringify(places))
}

function score(place) {
  let s = 0
  s += (place.visitCount || 0) * 8 // cada visita suma 8
  s += (place.totalTimeSpent || 0) * 0.05 // cada minuto suma 3
  if (place.userLabel) s += 80
  if (place.category === 'home' || place.category === 'work') s += 30
  return s
}

function isCandidate(place) {
  return score(place) >= CANDIDATE_THRESHOLD
}

function isFrequent(place) {
  return score(place) >= FREQUENT_THRESHOLD
}

function normalizeName(name) {
  return (name || '').trim().toLowerCase()
}

/**
 * Busca un lugar existente por nombre normalizado.
 */
function findByName(places, name) {
  const norm = normalizeName(name)
  return places.find((p) => normalizeName(p.name) === norm)
}

/**
 * Registra una visita a un lugar. Si el lugar no existe, lo crea.
 * Devuelve el lugar actualizado.
 */
function recordVisit({ name, coords, category }) {
  if (!name) throw new Error('Falta el nombre del lugar.')
  const places = loadAll()
  const existing = findByName(places, name)
  if (existing) {
    existing.visitCount = (existing.visitCount || 0) + 1
    if (coords) existing.coords = coords
    if (category && !existing.category) existing.category = category
    existing.lastVisitedAt = new Date().toISOString()
  } else {
    places.push({
      id: `place-${Date.now()}`,
      name,
      coords: coords || null,
      category: category || null,
      visitCount: 1,
      totalTimeSpent: 0,
      isFrequent: false,
      lastVisitedAt: new Date().toISOString(),
    })
  }
  refreshFlags(places)
  saveAll(places)
  return places.find((p) => normalizeName(p.name) === normalizeName(name))
}

function addTimeSpent({ name, minutes }) {
  if (!name) return
  const places = loadAll()
  const p = findByName(places, name)
  if (!p) return
  p.totalTimeSpent = (p.totalTimeSpent || 0) + minutes
  refreshFlags(places)
  saveAll(places)
}

function setUserLabel({ name, label, category }) {
  const places = loadAll()
  const p = findByName(places, name)
  if (!p) return null
  p.userLabel = label
  if (category) p.category = category
  refreshFlags(places)
  saveAll(places)
  return p
}

function refreshFlags(places) {
  for (const p of places) {
    p.isCandidate = isCandidate(p)
    p.isFrequent = isFrequent(p)
  }
}

function listAll() {
  const places = loadAll()
  refreshFlags(places)
  return places
}

function listFrequent() {
  return listAll().filter((p) => p.isFrequent)
}

function removeById(id) {
  const places = loadAll().filter((p) => p.id !== id)
  saveAll(places)
}

function clear() {
  saveAll([])
}

/**
 * Repositorio abstracto. Hoy solo hay Local; mañana podemos enchufar uno
 * remoto (Firebase, IndexedDB con sync, etc.) sin tocar el resto.
 */
export const PlacesRepository = {
  recordVisit,
  addTimeSpent,
  setUserLabel,
  listAll,
  listFrequent,
  removeById,
  clear,
  // helpers exportados para tests
  _internal: { score, isCandidate, isFrequent, normalizeName, findByName },
}
