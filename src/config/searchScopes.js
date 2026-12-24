export const EL_SALVADOR_DEPARTMENTS = [
  { name: 'Ahuachapán', bbox: [-90.16, 14.45, -89.62, 13.68] },
  { name: 'Cabañas', bbox: [-89.18, 14.06, -88.48, 13.62] },
  { name: 'Chalatenango', bbox: [-89.38, 14.45, -88.62, 13.86] },
  { name: 'Cuscatlán', bbox: [-89.12, 14.02, -88.72, 13.58] },
  { name: 'La Libertad', bbox: [-89.72, 14.02, -89.05, 13.42] },
  { name: 'La Paz', bbox: [-89.15, 13.82, -88.62, 13.24] },
  { name: 'La Unión', bbox: [-88.2, 13.98, -87.64, 13.14] },
  { name: 'Morazán', bbox: [-88.3, 13.98, -87.72, 13.52] },
  { name: 'San Miguel', bbox: [-88.42, 13.9, -87.72, 13.18] },
  { name: 'San Salvador', bbox: [-89.38, 14.0, -89.02, 13.55] },
  { name: 'San Vicente', bbox: [-88.92, 13.9, -88.36, 13.3] },
  { name: 'Santa Ana', bbox: [-90.13, 14.52, -89.36, 13.78] },
  { name: 'Sonsonate', bbox: [-90.18, 14.14, -89.46, 13.45] },
  { name: 'Usulután', bbox: [-88.95, 13.75, -88.1, 13.08] },
]

export const SEARCH_COUNTRIES = [
  { name: 'El Salvador', code: 'sv' },
  { name: 'Guatemala', code: 'gt' },
  { name: 'Honduras', code: 'hn' },
  { name: 'Nicaragua', code: 'ni' },
  { name: 'Costa Rica', code: 'cr' },
  { name: 'Panamá', code: 'pa' },
  { name: 'México', code: 'mx' },
  { name: 'Estados Unidos', code: 'us' },
]

export const DEFAULT_COUNTRY = SEARCH_COUNTRIES[0]

// left, top, right, bottom. Se usa como defensa final cuando un proveedor
// devuelve un POI fuera del país solicitado.
export const COUNTRY_BOUNDS = {
  sv: [-90.13, 14.45, -87.64, 13.05],
}

export function countryBounds(countryCode) {
  return COUNTRY_BOUNDS[normalizeScopeText(countryCode)] || null
}

export function findDepartment(name) {
  const normalized = normalizeScopeText(name)
  if (!normalized) return null
  return EL_SALVADOR_DEPARTMENTS.find((department) => {
    const departmentName = normalizeScopeText(department.name)
    return normalized === departmentName || normalized.includes(departmentName)
  }) || null
}

export function findCountry(nameOrCode) {
  const normalized = normalizeScopeText(nameOrCode)
  return SEARCH_COUNTRIES.find(
    (country) => normalizeScopeText(country.name) === normalized || normalizeScopeText(country.code) === normalized,
  ) || null
}

export function normalizeScopeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}
