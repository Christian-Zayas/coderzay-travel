// Consulta de información externa.
// Open-Meteo: gratis, sin API key, sin registro.

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search'
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'

const WEATHER_CODES = {
  0: 'cielo despejado',
  1: 'mayormente despejado',
  2: 'parcialmente nublado',
  3: 'nublado',
  45: 'con niebla',
  48: 'con niebla helada',
  51: 'con llovizna ligera',
  53: 'con llovizna moderada',
  55: 'con llovizna intensa',
  61: 'con lluvia ligera',
  63: 'con lluvia moderada',
  65: 'con lluvia intensa',
  71: 'con nevada ligera',
  73: 'con nevada moderada',
  75: 'con nevada intensa',
  80: 'con chubascos',
  95: 'con tormenta',
}

/**
 * Geocodifica una ciudad y devuelve su clima actual.
 * @param {string} city
 * @returns {Promise<{ city: string, country: string, temperature: number, condition: string }>}
 */
export async function getCityWeather(city) {
  const geoRes = await fetch(
    `${GEOCODING_URL}?name=${encodeURIComponent(city)}&count=1&language=es&format=json`,
  )
  if (!geoRes.ok) throw new Error('No se pudo geocodificar la ciudad')
  const geoData = await geoRes.json()
  const place = geoData.results?.[0]
  if (!place) throw new Error(`No encontré la ciudad "${city}"`)

  const forecastRes = await fetch(
    `${FORECAST_URL}?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,weather_code`,
  )
  if (!forecastRes.ok) throw new Error('No se pudo obtener el clima')
  const forecastData = await forecastRes.json()
  const current = forecastData.current

  return {
    city: place.name,
    country: place.country,
    temperature: current.temperature_2m,
    condition: WEATHER_CODES[current.weather_code] ?? 'condiciones variables',
  }
}

/**
 * Devuelve el clima actual para unas coordenadas conocidas.
 * @param {{ lat: number, lon: number, signal?: AbortSignal }} params
 * @returns {Promise<{ temperature: number, condition: string }>}
 */
export async function getCurrentWeather({ lat, lon, signal } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error('Coordenadas inválidas para clima')
  }

  const forecastRes = await fetch(
    `${FORECAST_URL}?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code`,
    { signal },
  )
  if (!forecastRes.ok) throw new Error('No se pudo obtener el clima')
  const forecastData = await forecastRes.json()
  const current = forecastData.current

  return {
    temperature: current.temperature_2m,
    condition: WEATHER_CODES[current.weather_code] ?? 'condiciones variables',
  }
}
