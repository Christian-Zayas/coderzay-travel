const MAX_SOURCE_BYTES = 8 * 1024 * 1024
const MAX_STORED_CHARS = 700_000

export const DEFAULT_VEHICLE_ICON = '/car-icon.svg'

function vehicleSvg(body, color) {
  return `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="32" fill="#101722"/><path d="${body}" fill="${color}"/><circle cx="40" cy="94" r="13" fill="#101722" stroke="#d7e8f4" stroke-width="7"/><circle cx="88" cy="94" r="13" fill="#101722" stroke="#d7e8f4" stroke-width="7"/></svg>`)}`
}

export const VEHICLE_ICON_PRESETS = [
  { id: 'default', label: 'Vehículo genérico', src: DEFAULT_VEHICLE_ICON },
  { id: 'sedan', label: 'Sedán', src: vehicleSvg('M20 82l13-31c3-7 9-11 17-11h28c8 0 14 4 17 11l13 31v15H20z', '#35d5ff') },
  { id: 'suv', label: 'SUV', src: vehicleSvg('M17 84l15-35c3-6 9-10 16-10h32c7 0 13 4 16 10l15 35v13H17z', '#8b58ff') },
  { id: 'van', label: 'Van', src: vehicleSvg('M18 85V57c0-10 8-18 18-18h37c9 0 17 5 21 13l13 33v12H18z', '#ff8a3d') },
]

export function isVehicleIcon(value) {
  if (value === DEFAULT_VEHICLE_ICON || VEHICLE_ICON_PRESETS.some((preset) => preset.src === value)) return true
  return typeof value === 'string'
    && value.length <= MAX_STORED_CHARS
    && /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[a-z0-9+/=]+$/i.test(value)
}

export function safeVehicleIcon(value) {
  return isVehicleIcon(value) ? value : DEFAULT_VEHICLE_ICON
}

export async function normalizeVehicleImage(file) {
  if (!file) throw new Error('Selecciona una imagen para el icono.')
  if (!/^image\/(?:png|jpeg|webp|svg\+xml)$/i.test(file.type)) {
    throw new Error('Usa una imagen PNG, JPG, WebP o SVG.')
  }
  if (file.size > MAX_SOURCE_BYTES) throw new Error('La imagen debe pesar menos de 8 MB.')

  if (file.type === 'image/svg+xml') {
    const encoded = await fileToBase64(file)
    const value = `data:image/svg+xml;base64,${encoded}`
    if (value.length > MAX_STORED_CHARS) throw new Error('El SVG es demasiado grande para guardarlo en este dispositivo.')
    return value
  }

  const image = await loadImage(URL.createObjectURL(file))
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No pude preparar la imagen.')
    const scale = Math.min(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight)
    const width = image.naturalWidth * scale
    const height = image.naturalHeight * scale
    context.drawImage(image, (256 - width) / 2, (256 - height) / 2, width, height)
    const value = canvas.toDataURL('image/webp', 0.86)
    if (value.length > MAX_STORED_CHARS) throw new Error('La imagen sigue siendo demasiado grande después de optimizarla.')
    return value
  } finally {
    URL.revokeObjectURL(image.src)
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '')
    reader.onerror = () => reject(new Error('No pude leer el archivo seleccionado.'))
    reader.readAsDataURL(file)
  })
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('No pude abrir esa imagen.'))
    image.src = src
  })
}
