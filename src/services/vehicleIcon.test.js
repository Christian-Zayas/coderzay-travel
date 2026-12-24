import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VEHICLE_ICON,
  isVehicleIcon,
  normalizeVehicleImage,
  safeVehicleIcon,
  VEHICLE_ICON_PRESETS,
} from './vehicleIcon'

describe('vehicle icon storage', () => {
  it('acepta presets y restaura el icono original para valores no válidos', () => {
    expect(DEFAULT_VEHICLE_ICON).toBe('/car-icon.svg')
    expect(isVehicleIcon(VEHICLE_ICON_PRESETS[1].src)).toBe(true)
    expect(safeVehicleIcon('https://untrusted.example/car.png')).toBe(DEFAULT_VEHICLE_ICON)
  })

  it('rechaza archivos que no son imágenes', async () => {
    const file = new File(['texto'], 'nota.txt', { type: 'text/plain' })
    await expect(normalizeVehicleImage(file)).rejects.toThrow('PNG, JPG, WebP o SVG')
  })
})
