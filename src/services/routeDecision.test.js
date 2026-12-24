import { describe, expect, it } from 'vitest'
import { chooseBestRoute, routeScore } from './routeDecision'

describe('routeDecision', () => {
  it('prefiere una alternativa que ahorra tiempo real suficiente', () => {
    const result = chooseBestRoute([
      { distance: 10_000, durationSeconds: 1200, trafficDelaySeconds: 300, incidents: [] },
      { distance: 10_800, durationSeconds: 900, trafficDelaySeconds: 20, incidents: [] },
    ])

    expect(result.index).toBe(1)
    expect(result.reason).toContain('ahorra')
  })

  it('penaliza incidentes y distancia para evitar atajos dudosos', () => {
    const main = { distance: 10_000, durationSeconds: 1000, trafficDelaySeconds: 0, incidents: [] }
    const shortcutWithIncident = {
      distance: 14_000,
      durationSeconds: 980,
      trafficDelaySeconds: 0,
      incidents: [{ id: 'jam' }],
    }

    expect(routeScore(shortcutWithIncident, 1)).toBeGreaterThan(routeScore(main, 0))
    expect(chooseBestRoute([main, shortcutWithIncident]).index).toBe(0)
  })
})
