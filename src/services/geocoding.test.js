import { beforeEach, describe, expect, it, vi } from 'vitest'
import { searchDestination } from './navigation'
import { searchPlace, _internal } from './geocoding'

vi.mock('./navigation', () => ({
  searchDestination: vi.fn(),
}))

describe('geocoding search', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => [
        {
          osm_id: 123,
          name: 'Royal Decameron Salinitas',
          display_name: 'Royal Decameron Salinitas, Sonsonate, El Salvador',
          lat: '13.5330554',
          lon: '-89.8159072',
          type: 'hotel',
        },
      ],
    })))
  })

  it('crea variantes utiles para Royal Decamero en El Salvador', () => {
    expect(_internal.buildSearchQueries('Royal decamero')).toEqual(
      expect.arrayContaining([
        'Royal decamero',
        'Royal Decameron El Salvador',
        'Royal Decameron',
        'Royal Decameron Panamá',
      ]),
    )
  })

  it('ordena igual con minusculas, mayusculas y acentos normalizados', () => {
    const results = [
      {
        name: 'Royal Decameron Salinitas',
        address: 'Sonsonate, El Salvador',
        lat: 13.533,
        lon: -89.816,
        type: 'hotel',
        raw: { address: { state: 'Sonsonate', country: 'El Salvador' } },
      },
    ]

    expect(_internal.rankAndFilterResults(results, 'royal decameron', null, 5, 'smart')[0].name).toBe('Royal Decameron Salinitas')
    expect(_internal.rankAndFilterResults(results, 'Royal Decameron', null, 5, 'smart')[0].name).toBe('Royal Decameron Salinitas')
    expect(_internal.rankAndFilterResults(results, 'ROYAL DECAMERON', null, 5, 'smart')[0].name).toBe('Royal Decameron Salinitas')
  })

  it('encuentra coincidencias parciales tipo like', () => {
    const results = [
      {
        name: 'Royal Decameron Salinitas',
        address: 'Sonsonate, El Salvador',
        lat: 13.533,
        lon: -89.816,
        type: 'hotel',
        raw: { address: { state: 'Sonsonate', country: 'El Salvador' } },
      },
    ]

    expect(_internal.rankAndFilterResults(results, 'decam', null, 5, 'smart')[0].name).toBe('Royal Decameron Salinitas')
  })

  it('corrige typo decamero hacia Decameron', () => {
    expect(_internal.normalizeCommonPlaceQuery('Royal decamero')).toBe('Royal Decameron')
  })

  it('prioriza resultados del departamento o pais seleccionado', () => {
    const results = [
      {
        name: 'Hotel Santa Ana',
        address: 'Panamá',
        lat: 8.98,
        lon: -79.52,
        type: 'hotel',
        raw: { address: { country: 'Panamá' } },
      },
      {
        name: 'Hotel Santa Ana',
        address: 'Santa Ana, El Salvador',
        lat: 13.99,
        lon: -89.56,
        type: 'hotel',
        raw: { address: { state: 'Santa Ana', country: 'El Salvador' } },
      },
    ]

    const ranked = _internal.rankAndFilterResults(
      results,
      'hotel santa ana',
      { mode: 'department', department: 'Santa Ana', country: 'El Salvador', countryCode: 'sv' },
      5,
      'smart',
    )

    expect(ranked[0].address).toContain('El Salvador')
  })

  it('descarta resultados de Panamá cuando el perímetro es El Salvador', () => {
    const results = [
      {
        name: 'Royal Decameron Panamá',
        address: 'Farallón, Panamá',
        lat: 8.35,
        lon: -80.15,
        type: 'hotel',
        raw: { address: { country: 'Panamá', countryCode: 'PA' } },
      },
      {
        name: 'Royal Decameron Salinitas',
        address: 'Sonsonate, El Salvador',
        lat: 13.533,
        lon: -89.816,
        type: 'hotel',
        raw: { address: { country: 'El Salvador', countryCode: 'SV' } },
      },
    ]

    expect(
      _internal.rankAndFilterResults(
        results,
        'hotel decameron',
        { mode: 'country', country: 'El Salvador', countryCode: 'sv', bbox: [-90.13, 14.45, -87.64, 13.05] },
        7,
        'smart',
      ),
    ).toEqual([expect.objectContaining({ name: 'Royal Decameron Salinitas' })])
  })

  it('usa Nominatim cuando el proxy privado devuelve cero resultados', async () => {
    searchDestination.mockResolvedValueOnce([])

    const results = await searchPlace('Royal Decameron El Salvador', { limit: 7 })

    expect(searchDestination).toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('Royal+Decameron+El+Salvador'),
      expect.any(Object),
    )
    expect(results[0]).toEqual(
      expect.objectContaining({
        name: 'Royal Decameron Salinitas',
        lat: 13.5330554,
        lon: -89.8159072,
      }),
    )
  })
})
