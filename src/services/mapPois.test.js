import { describe, expect, it } from 'vitest'
import {
  POI_ICON_ASSETS,
  enabledPoiCategories,
  nearestPoisByCategory,
  normalizeMapPoi,
  normalizePoiBrand,
  sanitizePoiFilters,
} from './mapPois'

describe('map POIs', () => {
  it.each([
    ['PUMA Energy El Salvador', 'puma'],
    ['Estación TEXACO', 'texaco'],
    ['Gasolinera Uno Usulután', 'uno'],
    ['Gasolinera genérica', null],
  ])('normaliza la marca %s', (name, expected) => {
    expect(normalizePoiBrand(name)).toBe(expected)
  })

  it('conserva la marca como dato y usa un icono genérico por categoría', () => {
    const poi = normalizeMapPoi({
      id: 'n1',
      name: 'Puma Energy Santa Ana',
      lat: 13.99,
      lon: -89.56,
      category: 'fuel',
      address: 'Santa Ana',
    })
    expect(poi.brand).toBe('puma')
    expect(POI_ICON_ASSETS[poi.category]).toBe('/poi-icons/fuel.svg')
    for (const name of ['Texaco', 'UNO', 'Gasolinera sin marca']) {
      const station = normalizeMapPoi({ name, lat: 13.99, lon: -89.56, category: 'fuel' })
      expect(POI_ICON_ASSETS[station.category]).toBe('/poi-icons/fuel.svg')
    }
    expect(POI_ICON_ASSETS.restaurant).toBeUndefined()
  })

  it('conserva todos los filtros activos como valor seguro', () => {
    expect(sanitizePoiFilters({ restaurant: false })).toEqual({
      fuel: true,
      restaurant: false,
      pharmacy: true,
      hotel: true,
      supermarket: true,
    })
    expect(enabledPoiCategories({ fuel: false, hotel: false })).toEqual(['restaurant', 'pharmacy', 'supermarket'])
  })

  it('elige el lugar más cercano de cada categoría', () => {
    const origin = { lat: 13.7, lon: -89.2 }
    const nearest = nearestPoisByCategory([
      { id: 'far', category: 'fuel', lat: 13.8, lon: -89.2 },
      { id: 'near', category: 'fuel', lat: 13.701, lon: -89.2 },
      { id: 'hotel', category: 'hotel', lat: 13.702, lon: -89.2 },
    ], origin)
    expect(nearest.map((poi) => poi.id)).toEqual(['near', 'hotel'])
  })
})
