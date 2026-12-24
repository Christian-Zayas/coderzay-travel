import { apiUrl } from './api'

let runtimeConfigPromise = null

export async function getRuntimeConfig() {
  if (!runtimeConfigPromise) {
    runtimeConfigPromise = fetch(apiUrl('/api/runtime-config'))
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
  }
  return runtimeConfigPromise
}

export async function hasApiProxy(feature) {
  const config = await getRuntimeConfig()
  if (!config?.apiProxy) return false
  return feature ? !!config[feature] : true
}
