import { Capacitor } from '@capacitor/core'
import { Geolocation } from '@capacitor/geolocation'

export const LOCATION_SETTINGS_MESSAGE =
  'El acceso a tu ubicación está desactivado. Puedes habilitarlo desde Ajustes > Privacidad y seguridad > Localización.'

function deniedError() {
  const error = new Error(LOCATION_SETTINGS_MESSAGE)
  error.code = 1
  error.name = 'PermissionDeniedError'
  return error
}

export function locationPermissionMessage(error) {
  if (error?.code === 1 || error?.name === 'PermissionDeniedError') return LOCATION_SETTINGS_MESSAGE
  if (/permission|denied|location services.*(?:disabled|enabled)/i.test(error?.message || '')) {
    return LOCATION_SETTINGS_MESSAGE
  }
  return error?.message || 'No pude determinar tu ubicación.'
}

export function usesNativeGeolocation() {
  return Capacitor.isNativePlatform()
}

/**
 * En iOS delega la comprobación y solicitud al plugin nativo de Capacitor.
 * En web, getCurrentPosition es la solicitud contextual estándar del navegador.
 */
export async function requestLocationPermission() {
  if (!usesNativeGeolocation()) return 'prompt'
  let permission = await Geolocation.checkPermissions()
  if (permission.location === 'prompt') permission = await Geolocation.requestPermissions({ permissions: ['location'] })
  if (permission.location !== 'granted') throw deniedError()
  return 'granted'
}

export async function getContextualPosition(options) {
  await requestLocationPermission()
  if (usesNativeGeolocation()) return Geolocation.getCurrentPosition(options)
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('Tu navegador no soporta geolocalización.')
  }
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, options))
}
