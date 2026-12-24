import { describe, expect, it } from 'vitest'
import { haversineMeters, pointToSegmentMeters } from './geo'

describe('geo utils', () => {
  it('calcula distancia haversine aproximada', () => {
    expect(haversineMeters(0, 0, 0, 0.001)).toBeGreaterThan(100)
    expect(haversineMeters(0, 0, 0, 0.001)).toBeLessThan(112)
  })

  it('mide contra el segmento, no solo contra los vertices', () => {
    const distance = pointToSegmentMeters(
      { lat: 0, lon: 0.005 },
      { lat: 0, lon: 0 },
      { lat: 0, lon: 0.01 },
    )
    expect(distance).toBeLessThan(1)
  })
})
