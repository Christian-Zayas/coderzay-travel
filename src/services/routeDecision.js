export function chooseBestRoute(routes = []) {
  const candidates = routes.filter(Boolean)
  if (!candidates.length) return null

  const scored = candidates
    .map((route, index) => ({
      route,
      index,
      score: routeScore(route, index),
    }))
    .sort((a, b) => a.score - b.score)

  const best = scored[0]
  const baseline = candidates[0]
  return {
    route: best.route,
    index: best.index,
    score: best.score,
    reason: explainChoice(best.route, baseline, best.index),
  }
}

export function routeScore(route, index = 0) {
  const duration = route.durationSeconds ?? Infinity
  const delay = route.trafficDelaySeconds ?? 0
  const incidents = route.incidents?.length ?? 0
  const distance = route.distance ?? 0

  // Penalizamos atajos raros: si una alternativa es mas larga y ahorra poco,
  // no debe ganar solo por un ETA minimo o ruidoso.
  const alternativePenalty = index === 0 ? 0 : 45
  return duration + delay * 0.35 + incidents * 180 + distance * 0.002 + alternativePenalty
}

export function explainChoice(route, baseline, index = 0) {
  if (!route) return 'No hay ruta disponible.'
  if (index === 0 || !baseline || route === baseline) {
    if ((route.trafficDelaySeconds ?? 0) > 0) {
      return `Ruta principal con ${Math.round(route.trafficDelaySeconds / 60)} min de demora estimada.`
    }
    return 'Ruta principal recomendada.'
  }

  const savedSeconds = (baseline.durationSeconds ?? 0) - (route.durationSeconds ?? 0)
  if (savedSeconds >= 120) {
    return `Alternativa recomendada: ahorra ${Math.round(savedSeconds / 60)} min frente a la ruta principal.`
  }
  return 'Alternativa recomendada por mejor balance entre tiempo, distancia e incidentes.'
}
