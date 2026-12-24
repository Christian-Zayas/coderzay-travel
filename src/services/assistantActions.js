/**
 * Declaraciones y normalización de acciones del asistente.
 *
 * Este módulo no depende de Vue ni de la UI. El cliente Live y el proxy usan
 * las mismas declaraciones para que el modelo vea el mismo contrato en ambos
 * modos de conexión.
 */
export const musicActionDeclarations = [
  {
    name: 'play_music',
    description:
      'Reproduce música mediante MusicKit. Úsala únicamente cuando el usuario pida escuchar/reproducir una canción, artista, álbum o estilo. Nunca la uses para abrir la aplicación Apple Music: para eso usa prepare_external_action con kind music.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Canción, artista, álbum o estilo solicitado. Ej.: "Numb", "Linkin Park".',
          nullable: true,
        },
      },
      required: [],
    },
  },
  {
    name: 'pause_music',
    description: 'Pausa la reproducción actual de Apple Music.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'resume_music',
    description: 'Reanuda la reproducción pausada de Apple Music.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'next_track',
    description:
      'Salta a la siguiente canción. Úsala solo cuando el contexto inmediato sea control de música; no para navegación.',
    parameters: { type: 'OBJECT', properties: {} },
  },
]

export const musicActionNames = new Set(musicActionDeclarations.map(({ name }) => name))

export const tripAssistantActionDeclarations = [
  {
    name: 'set_map_poi_filters',
    description: 'Cambia los lugares públicos visibles en el mapa. Úsala cuando el usuario pida mostrar, ocultar, solo una categoría, todos o ninguno.',
    parameters: {
      type: 'OBJECT',
      properties: {
        mode: { type: 'STRING', description: 'show, hide, only, all o none.' },
        categories: { type: 'ARRAY', items: { type: 'STRING' }, description: 'fuel, restaurant, pharmacy, hotel o supermarket.' },
      }, required: ['mode'],
    },
  },
  {
    name: 'find_nearby_fuel',
    description:
      'Busca gasolineras cercanas usando el GPS actual. Úsala cuando el usuario pida combustible, gasolinera, Puma Energy, Texaco o UNO. Después presenta las opciones y espera confirmación.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'confirm_fuel_stop',
    description:
      'Agrega a la ruta una gasolinera obtenida por find_nearby_fuel. Úsala únicamente después de que el usuario confirme explícitamente una opción.',
    parameters: {
      type: 'OBJECT',
      properties: {
        station_id: { type: 'STRING', description: 'Identificador exacto devuelto por find_nearby_fuel.' },
      },
      required: ['station_id'],
    },
  },
  {
    name: 'prepare_external_action',
    description:
      'Prepara la apertura de Apple Music, Apple Podcasts, YouTube, cámara o búsqueda web. Para peticiones como “abre Apple Music”, “abre Podcasts” o “abre YouTube”, usa esta herramienta —no play_music— y pide confirmación explícita antes de abrir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        kind: { type: 'STRING', description: 'Una de: music, podcast, youtube, camera, web.' },
        query: { type: 'STRING', description: 'Búsqueda opcional dentro de la app. Déjalo vacío para solo abrir Apple Music, Podcasts, YouTube o cámara.', nullable: true },
      },
      required: ['kind'],
    },
  },
  {
    name: 'confirm_external_action',
    description:
      'Ejecuta la acción externa preparada. Úsala únicamente después de una confirmación explícita del usuario.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'cancel_external_action',
    description: 'Descarta una acción externa pendiente cuando el usuario la rechaza.',
    parameters: { type: 'OBJECT', properties: {} },
  },
]

/** @param {unknown} value */
export function normalizeMusicQuery(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
}

/**
 * Ejecuta una acción musical desde el function calling sin filtrar detalles
 * técnicos hacia el modelo/usuario. El servicio conserva códigos estables
 * para que CarPlay u otros adaptadores puedan reutilizar el contrato.
 */
export async function runMusicAction(name, args, musicService) {
  if (!musicActionNames.has(name)) return null

  if (name === 'play_music') {
    const query = normalizeMusicQuery(args?.query)
    if (!query) {
      return {
        success: false,
        code: 'music_query_required',
        message: 'Decime qué canción, artista, álbum o estilo querés escuchar.',
      }
    }
    return musicService.play(query)
  }
  if (name === 'pause_music') return musicService.pause()
  if (name === 'resume_music') return musicService.resume()
  return musicService.next()
}
