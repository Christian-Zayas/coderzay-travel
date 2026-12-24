import { describe, expect, it, vi } from 'vitest'
import { MusicService } from './music'
import { runMusicAction } from './assistantActions'

function service({ available = true, bridge = {} } = {}) {
  return new MusicService({ bridge, isAvailable: () => available })
}

describe('MusicService', () => {
  it('normaliza una búsqueda antes de enviarla al plugin', async () => {
    const play = vi.fn().mockResolvedValue({ success: true, title: 'Numb', artist: 'Linkin Park' })
    const authorizationStatus = vi.fn().mockResolvedValue({ authorized: true, status: 'authorized' })
    const result = await service({ bridge: { play, authorizationStatus } }).play('  Linkin   Park ')
    expect(play).toHaveBeenCalledWith({ query: 'Linkin Park' })
    expect(result).toMatchObject({ success: true, title: 'Numb' })
  })

  it('solicita autorización únicamente desde una petición explícita de reproducción', async () => {
    const requestAuthorization = vi.fn().mockResolvedValue({ authorized: true, status: 'authorized' })
    const play = vi.fn().mockResolvedValue({ success: true })
    const result = await service({
      bridge: {
        authorizationStatus: vi.fn().mockResolvedValue({ authorized: false, status: 'notDetermined' }),
        requestAuthorization,
        play,
      },
    }).play('Numb')
    expect(requestAuthorization).toHaveBeenCalledOnce()
    expect(play).toHaveBeenCalledWith({ query: 'Numb' })
    expect(result.success).toBe(true)
  })

  it('rechaza una búsqueda vacía sin llamar al plugin', async () => {
    const play = vi.fn()
    const result = await service({ bridge: { play } }).play('   ')
    expect(result.code).toBe('music_query_required')
    expect(play).not.toHaveBeenCalled()
  })

  it('no falla en web cuando el plugin no está disponible', async () => {
    const result = await service({ available: false }).pause()
    expect(result).toMatchObject({ success: false, code: 'music_unavailable' })
  })

  it('convierte un rechazo de autorización en un mensaje seguro', async () => {
    const result = await service({
      bridge: { pause: vi.fn().mockRejectedValue({ code: 'music_authorization_denied' }) },
    }).pause()
    expect(result).toMatchObject({ success: false, code: 'music_authorization_denied' })
    expect(result.message).toContain('permiso')
  })

  it('interpreta como denegada una respuesta de autorización sin acceso', async () => {
    const result = await service({
      bridge: { requestAuthorization: vi.fn().mockResolvedValue({ status: 'denied', authorized: false }) },
    }).requestAuthorization()
    expect(result).toMatchObject({ success: false, code: 'music_authorization_denied' })
  })

  it('convierte un error de reproducción del plugin', async () => {
    const result = await service({
      bridge: {
        authorizationStatus: vi.fn().mockResolvedValue({ authorized: true, status: 'authorized' }),
        play: vi.fn().mockResolvedValue({ success: false, code: 'music_no_results' }),
      },
    }).play('Nada')
    expect(result).toMatchObject({ success: false, code: 'music_no_results' })
  })
})

describe('runMusicAction', () => {
  it('no intenta reproducir cuando la intención no trae una consulta', async () => {
    const music = { play: vi.fn(), pause: vi.fn(), resume: vi.fn(), next: vi.fn() }
    const result = await runMusicAction('play_music', { query: '   ' }, music)
    expect(result.code).toBe('music_query_required')
    expect(music.play).not.toHaveBeenCalled()
  })

  it.each([
    ['play_music', { query: 'Numb' }, 'play'],
    ['pause_music', {}, 'pause'],
    ['resume_music', {}, 'resume'],
    ['next_track', {}, 'next'],
  ])('ejecuta %s', async (name, args, method) => {
    const music = { play: vi.fn(), pause: vi.fn(), resume: vi.fn(), next: vi.fn() }
    music[method].mockResolvedValue({ success: true })
    await runMusicAction(name, args, music)
    expect(music[method]).toHaveBeenCalledWith(...(method === 'play' ? ['Numb'] : []))
  })
})
