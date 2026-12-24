import { hasApiProxy } from './runtime'
import { apiUrl } from './api'

// Registro simulado de información.
// POST a un endpoint de Pipedream RequestBin configurado por el usuario.

/**
 * @param {{ place: string, note?: string, city?: string }} wish
 */
export async function saveTravelWish(wish) {
  if (await hasApiProxy('requestBinProxy')) {
    const res = await fetch(apiUrl('/api/travel-wish'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'travel_wish',
        place: wish.place,
        note: wish.note ?? '',
        city: wish.city ?? '',
      }),
    })
    if (!res.ok) throw new Error(`Proxy RequestBin respondió ${res.status}`)
    return true
  }

  throw new Error('El servicio para guardar deseos de viaje no está disponible.')
}
