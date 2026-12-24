import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ isNative: true }))
const geolocation = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  getCurrentPosition: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native.isNative },
}))
vi.mock('@capacitor/geolocation', () => ({ Geolocation: geolocation }))

import { getContextualPosition, locationPermissionMessage, requestLocationPermission } from './locationPermission'

describe('permisos nativos de ubicación', () => {
  beforeEach(() => {
    native.isNative = true
    vi.clearAllMocks()
  })

  it('consulta y solicita When In Use antes de leer GPS en iOS', async () => {
    geolocation.checkPermissions.mockResolvedValue({ location: 'prompt' })
    geolocation.requestPermissions.mockResolvedValue({ location: 'granted' })
    geolocation.getCurrentPosition.mockResolvedValue({ coords: { latitude: 13, longitude: -89 } })

    await getContextualPosition({ enableHighAccuracy: true })

    expect(geolocation.checkPermissions).toHaveBeenCalledOnce()
    expect(geolocation.requestPermissions).toHaveBeenCalledWith({ permissions: ['location'] })
    expect(geolocation.getCurrentPosition).toHaveBeenCalledWith({ enableHighAccuracy: true })
  })

  it('no abre GPS cuando el permiso nativo fue denegado', async () => {
    geolocation.checkPermissions.mockResolvedValue({ location: 'denied' })

    await expect(requestLocationPermission()).rejects.toMatchObject({ code: 1 })
    expect(geolocation.requestPermissions).not.toHaveBeenCalled()
  })

  it('guía a Ajustes cuando los servicios de ubicación del sistema están desactivados', () => {
    expect(locationPermissionMessage(new Error('Location services are disabled'))).toContain('Ajustes')
  })
})
