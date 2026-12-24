import { describe, expect, it, vi } from 'vitest'
import { externalActionUrl, MediaActionService, prepareExternalAction } from './mediaActions'

describe('acciones externas confirmables', () => {
  it('prepara una acción sin abrirla', () => {
    const result = prepareExternalAction('youtube', '  música para manejar  ')
    expect(result).toMatchObject({ success: true, pending: true })
    expect(result.action).toEqual({ kind: 'youtube', query: 'música para manejar' })
  })

  it('permite abrir aplicaciones nativas sin obligar una búsqueda', () => {
    expect(prepareExternalAction('music')).toMatchObject({ success: true, action: { kind: 'music', query: '' } })
    expect(prepareExternalAction('podcast')).toMatchObject({ success: true, action: { kind: 'podcast', query: '' } })
    expect(prepareExternalAction('youtube')).toMatchObject({ success: true, action: { kind: 'youtube', query: '' } })
  })

  it('construye URLs codificadas y seguras', () => {
    expect(externalActionUrl({ kind: 'web', query: 'clima & tráfico' }))
      .toBe('https://www.google.com/search?q=clima%20%26%20tr%C3%A1fico')
  })

  it('abre YouTube únicamente cuando se ejecuta la acción confirmada', async () => {
    const open = vi.fn().mockResolvedValue(undefined)
    const service = new MediaActionService({ browser: { open }, camera: {} })
    const result = await service.execute({ kind: 'youtube', query: 'Soda Stereo' })
    expect(result.success).toBe(true)
    expect(open).toHaveBeenCalledWith({
      url: 'https://www.youtube.com/results?search_query=Soda%20Stereo',
    })
  })

  it('entrega YouTube al sistema para abrir la app nativa en iPhone', async () => {
    const open = vi.fn()
    const nativeOpen = vi.fn().mockResolvedValue({ opened: true, nativeApp: true, url: 'youtube://www.youtube.com/results' })
    const service = new MediaActionService({
      browser: { open },
      camera: {},
      externalApps: { open: nativeOpen },
      isNativePlatform: () => true,
    })
    const result = await service.execute({ kind: 'youtube', query: 'Soda Stereo' })
    expect(result).toMatchObject({ success: true, nativeApp: true })
    expect(nativeOpen).toHaveBeenCalledWith({ app: 'youtube', query: 'Soda Stereo' })
    expect(open).not.toHaveBeenCalled()
  })

  it('intenta el bridge nativo aunque Capacitor no lo anuncie todavía', async () => {
    const nativeOpen = vi.fn().mockResolvedValue({ opened: true, nativeApp: true })
    const service = new MediaActionService({
      browser: { open: vi.fn() },
      camera: {},
      externalApps: { open: nativeOpen },
      isNativePlatform: () => true,
    })
    await service.execute({ kind: 'music' })
    expect(nativeOpen).toHaveBeenCalledWith({ app: 'music', query: '' })
  })

  it('usa el navegador como respaldo si la app nativa no está instalada', async () => {
    const open = vi.fn().mockResolvedValue(undefined)
    const service = new MediaActionService({
      browser: { open },
      camera: {},
      externalApps: { open: vi.fn().mockRejectedValue(new Error('No app')) },
      isNativePlatform: () => true,
    })
    const result = await service.execute({ kind: 'podcast', query: 'tecnología' })
    expect(result).toMatchObject({ success: true, nativeApp: false })
    expect(open).toHaveBeenCalledWith({ url: 'https://podcasts.apple.com/us/search?term=tecnolog%C3%ADa' })
  })

  it('solicita permiso de cámara antes de mostrar el capturador', async () => {
    const requestPermissions = vi.fn().mockResolvedValue({ camera: 'granted' })
    const getPhoto = vi.fn().mockResolvedValue({ webPath: 'blob:photo', format: 'jpeg' })
    const service = new MediaActionService({
      browser: {},
      camera: { checkPermissions: vi.fn().mockResolvedValue({ camera: 'prompt' }), requestPermissions, getPhoto },
    })
    await service.execute({ kind: 'camera' })
    expect(requestPermissions).toHaveBeenCalledWith({ permissions: ['camera'] })
    expect(getPhoto).toHaveBeenCalled()
  })

  it('devuelve la foto capturada por el adaptador', async () => {
    const getPhoto = vi.fn().mockResolvedValue({ webPath: 'blob:photo', format: 'jpeg' })
    const service = new MediaActionService({ browser: {}, camera: { getPhoto } })
    const result = await service.execute({ kind: 'camera' })
    expect(result).toMatchObject({ success: true, webPath: 'blob:photo', format: 'jpeg' })
  })

  it('informa permisos denegados de cámara', async () => {
    const service = new MediaActionService({
      browser: {},
      camera: { getPhoto: vi.fn().mockRejectedValue({ message: 'Permission denied' }) },
    })
    const result = await service.execute({ kind: 'camera' })
    expect(result).toMatchObject({ success: false, code: 'camera_permission_denied' })
    expect(result.message).toContain('cámara')
  })

  it('informa permisos denegados con mensaje específico cuando se pide música', async () => {
    const service = new MediaActionService({
      browser: { open: vi.fn().mockRejectedValue({ message: 'permission denied' }) },
      camera: {},
      externalApps: { open: vi.fn().mockRejectedValue(new Error('No app')) },
      isNativePlatform: () => true,
    })
    const result = await service.execute({ kind: 'music' })
    expect(result).toMatchObject({ success: false, code: 'music_authorization_denied' })
    expect(result.message).toContain('Apple Music')
    expect(result.message).not.toContain('cámara')
  })

  it('informa permisos denegados con mensaje específico cuando se piden podcasts', async () => {
    const service = new MediaActionService({
      browser: { open: vi.fn().mockRejectedValue({ message: 'permission denied' }) },
      camera: {},
      externalApps: { open: vi.fn().mockRejectedValue(new Error('No app')) },
      isNativePlatform: () => true,
    })
    const result = await service.execute({ kind: 'podcast' })
    expect(result).toMatchObject({ success: false, code: 'podcast_authorization_denied' })
    expect(result.message).toContain('Apple Podcasts')
    expect(result.message).not.toContain('cámara')
  })

  it('informa permisos denegados con mensaje específico cuando se pide YouTube', async () => {
    const service = new MediaActionService({
      browser: { open: vi.fn().mockRejectedValue({ message: 'permission denied' }) },
      camera: {},
      externalApps: { open: vi.fn().mockRejectedValue(new Error('No app')) },
      isNativePlatform: () => true,
    })
    const result = await service.execute({ kind: 'youtube' })
    expect(result).toMatchObject({ success: false, code: 'youtube_open_denied' })
    expect(result.message).toContain('YouTube')
    expect(result.message).not.toContain('cámara')
  })

  it('informa error genérico con el nombre correcto de la app cuando falla la apertura', async () => {
    const service = new MediaActionService({
      browser: { open: vi.fn().mockRejectedValue({ message: 'something exploded' }) },
      camera: {},
      externalApps: { open: vi.fn().mockRejectedValue(new Error('No app')) },
      isNativePlatform: () => true,
    })
    const result = await service.execute({ kind: 'music' })
    expect(result).toMatchObject({ success: false, code: 'external_open_failed' })
    expect(result.message).toContain('Apple Music')
    expect(result.message).not.toContain('cámara')
  })
})
