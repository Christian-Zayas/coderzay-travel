import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getMicrophonePermissionState,
  microphonePermissionMessage,
  requestMicrophoneAccess,
} from './audio'

describe('permisos de micrófono', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('solicita y libera un stream temporal desde la acción Hablar', async () => {
    const stop = vi.fn()
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }))
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })

    await expect(requestMicrophoneAccess()).resolves.toBe('granted')
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(stop).toHaveBeenCalledOnce()
  })

  it('solicita getUserMedia directamente aunque Permissions API informe denegado', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new DOMException('denied', 'NotAllowedError')
    })
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia },
      permissions: { query: vi.fn(async () => ({ state: 'denied' })) },
    })

    await expect(requestMicrophoneAccess()).rejects.toMatchObject({ name: 'NotAllowedError' })
    expect(getUserMedia).toHaveBeenCalledOnce()
    expect(await getMicrophonePermissionState()).toBe('denied')
  })

  it('explica cómo recuperar un permiso bloqueado', () => {
    expect(microphonePermissionMessage({ name: 'NotAllowedError' })).toContain('Ajustes')
  })
})
