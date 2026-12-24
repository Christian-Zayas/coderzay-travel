// Smoke test de la lógica de viaje sin UI ni red.
// Corre con: node scripts/smoke-test.mjs
//
// Verifica:
//  1) Cálculo de ETA final (driving + paradas + pending).
//  2) Registro de paradas acumula tiempo.
//  3) Lugares frecuentes: visita → candidato → frecuente (con etiquetas).
//  4) Reset del viaje limpia todo.
//  5) Detección de "isFrequent" por score.
//
// NO usa fetch, NO usa localStorage global: simula localStorage en memoria.

import { setActivePinia, createPinia } from 'pinia'

// Polyfill de localStorage para Node.
const memStore = new Map()
globalThis.localStorage = {
  getItem: (k) => memStore.get(k) ?? null,
  setItem: (k, v) => memStore.set(k, String(v)),
  removeItem: (k) => memStore.delete(k),
  clear: () => memStore.clear(),
}

const { useTripStore } = await import('../src/store/trip.js')
const { PlacesRepository } = await import('../src/services/places.js')
const locationInternals = await import('../src/utils/geo.js')

setActivePinia(createPinia())

let pass = 0
let fail = 0
function ok(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`✅ ${name}`)
  } else {
    fail++
    console.log(`❌ ${name} ${detail}`)
  }
}

// 1) Cálculo de ETA final
const trip = useTripStore()
trip.setRoute({
  origin: { name: 'A', lat: 0, lon: 0 },
  destination: { name: 'B', lat: 1, lon: 1 },
  route: { distance: 100_000, durationSeconds: 3600, trafficDelaySeconds: 300, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } },
})
ok('viaje activo', trip.active === true)
ok('distancia derivada', trip.distanceKm === '100.0')
ok('ETA base = 60 min', trip.finalEtaMin === 60)

// 2) Registro de paradas
trip.registerStop({ place: 'YPF', durationMin: 15, reason: 'fuel' })
ok('stop registrada', trip.stops.length === 1)
ok('stop acumula tiempo (15 min = 900s)', trip.accumulatedStopTime === 900)
ok('ETA final ahora 75 min', trip.finalEtaMin === 75)

trip.registerStop({ place: 'Café', durationMin: 30, reason: 'food' })
ok('segunda stop', trip.stops.length === 2)
ok('acumulado 45 min = 2700s', trip.accumulatedStopTime === 2700)
ok('ETA final ahora 105 min', trip.finalEtaMin === 105)

// 3) Lugares frecuentes
PlacesRepository.clear()
let p = PlacesRepository.recordVisit({ name: 'Casa', coords: { lat: 0, lon: 0 } })
ok('1 visita no es frecuente', p.isFrequent === false)
p = PlacesRepository.recordVisit({ name: 'Casa', coords: { lat: 0, lon: 0 } })
ok('2 visitas no es frecuente', p.isFrequent === false)
p = PlacesRepository.recordVisit({ name: 'Casa', coords: { lat: 0, lon: 0 } })
ok('3 visitas no es frecuente todavía', p.isFrequent === false)
p = PlacesRepository.recordVisit({ name: 'Casa', coords: { lat: 0, lon: 0 } })
ok('4 visitas todavía no', p.isFrequent === false)

// 5 visitas
p = PlacesRepository.recordVisit({ name: 'Casa', coords: { lat: 0, lon: 0 } })
ok('5 visitas, score 40 → no frecuente', p.isFrequent === false)

// 12 visitas (96 score) sin categoría → no llega a frecuente todavía
for (let i = 0; i < 7; i++) PlacesRepository.recordVisit({ name: 'Casa' })
p = PlacesRepository.listAll().find((x) => x.name === 'Casa')
ok('12 visitas sin categoría no es frecuente todavía', p.isFrequent === false, `score=${PlacesRepository._internal.score(p)}`)

// Si ahora lo etiquetamos como home (suma 30 + 80 = 110), pasa a frecuente
p = PlacesRepository.setUserLabel({ name: 'Casa', label: 'Mi casa', category: 'home' })
ok('12 visitas + userLabel home = frecuente', p.isFrequent === true, `score=${PlacesRepository._internal.score(p)}`)

// Etiquetar otro lugar como "trabajo" debe hacerlo frecuente al toque
p = PlacesRepository.recordVisit({ name: 'Oficina', coords: { lat: 0, lon: 0 } })
p = PlacesRepository.setUserLabel({ name: 'Oficina', label: 'Trabajo', category: 'work' })
ok('1 visita + userLabel + work = frecuente', p.isFrequent === true, `score=${PlacesRepository._internal.score(p)}`)

// 4) Reset del viaje limpia todo
trip.clear()
ok('viaje cancelado', trip.active === false)
ok('paradas limpiadas', trip.stops.length === 0)
ok('acumulado en 0', trip.accumulatedStopTime === 0)
ok('ETA vuelve a 0', trip.finalEtaMin === 0)

// 5) Distancia punto-segmento para detección de desvío
const segmentDistance = locationInternals.pointToSegmentMeters(
  { lat: 0, lon: 0.005 },
  { lat: 0, lon: 0 },
  { lat: 0, lon: 0.01 },
)
ok('punto sobre segmento queda cerca de 0m', segmentDistance < 1, `dist=${segmentDistance}`)

const offSegmentDistance = locationInternals.pointToSegmentMeters(
  { lat: 0.001, lon: 0.005 },
  { lat: 0, lon: 0 },
  { lat: 0, lon: 0.01 },
)
ok('punto fuera del segmento mide distancia perpendicular', offSegmentDistance > 100 && offSegmentDistance < 120, `dist=${offSegmentDistance}`)

console.log(`\n${pass} ok, ${fail} fail`)
if (fail > 0) process.exit(1)
