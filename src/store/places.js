import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { PlacesRepository } from '../services/places'

/**
 * Estado de los lugares frecuentes. Se sincroniza con localStorage
 * a través del repositorio. El componente FrequentPlaces.vue lo lee.
 */
export const usePlacesStore = defineStore('places', () => {
  const places = ref(PlacesRepository.listAll())
  const frequent = computed(() => places.value.filter((p) => p.isFrequent))
  const candidates = computed(() => places.value.filter((p) => p.isCandidate && !p.isFrequent))

  function refresh() {
    places.value = PlacesRepository.listAll()
  }

  function recordVisit(payload) {
    const p = PlacesRepository.recordVisit(payload)
    refresh()
    return p
  }
  function addTimeSpent(payload) {
    PlacesRepository.addTimeSpent(payload)
    refresh()
  }
  function setLabel(payload) {
    const p = PlacesRepository.setUserLabel(payload)
    refresh()
    return p
  }
  function remove(id) {
    PlacesRepository.removeById(id)
    refresh()
  }
  function clear() {
    PlacesRepository.clear()
    refresh()
  }

  return {
    places,
    frequent,
    candidates,
    refresh,
    recordVisit,
    addTimeSpent,
    setLabel,
    remove,
    clear,
  }
})
