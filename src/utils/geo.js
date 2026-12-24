/** Distancia en metros entre dos puntos (Haversine). */
export function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000
  const toRad = (d) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return R * c
}

export function pointToSegmentMeters(point, a, b) {
  const refLat = ((point.lat + a.lat + b.lat) / 3) * (Math.PI / 180)
  const metersPerDegLat = 111_320
  const metersPerDegLon = 111_320 * Math.cos(refLat)

  const px = point.lon * metersPerDegLon
  const py = point.lat * metersPerDegLat
  const ax = a.lon * metersPerDegLon
  const ay = a.lat * metersPerDegLat
  const bx = b.lon * metersPerDegLon
  const by = b.lat * metersPerDegLat

  const abx = bx - ax
  const aby = by - ay
  const ab2 = abx * abx + aby * aby
  if (ab2 === 0) return haversineMeters(point.lat, point.lon, a.lat, a.lon)

  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / ab2))
  const closestX = ax + t * abx
  const closestY = ay + t * aby
  return Math.hypot(px - closestX, py - closestY)
}
