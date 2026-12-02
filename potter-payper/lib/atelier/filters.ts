import type { FilterKey, FilterOptions, FilterValues, StyleAxis, StyleValue } from './types'

export interface FilterDef {
  key: FilterKey
  label: string
  /** Liste de choix tirée de la base (catégories, pays). */
  list?: keyof FilterOptions
  searchable?: boolean
}

export const FILTER_DEFS: FilterDef[] = [
  { key: 'categorie', label: 'Catégorie', list: 'categorie', searchable: true },
  { key: 'marche', label: 'Pays', list: 'marche', searchable: true },
  { key: 'budget', label: 'Budget' },
  { key: 'tenue', label: 'Tenue' },
  { key: 'style', label: 'Profil' },
]

export const STYLE_AXES: { key: StyleAxis; label: string }[] = [
  { key: 'frais', label: 'Frais' },
  { key: 'floral', label: 'Floral' },
  { key: 'boise', label: 'Boisé' },
  { key: 'gourmand', label: 'Gourmand' },
  { key: 'oriental', label: 'Oriental' },
]

export const DEFAULT_STYLE: StyleValue = { frais: 50, floral: 50, boise: 50, gourmand: 50, oriental: 50 }

export function getFilterDef(key: FilterKey) {
  return FILTER_DEFS.find((d) => d.key === key)!
}

export function formatStyle(style: StyleValue) {
  const dominant = STYLE_AXES.filter((a) => style[a.key] >= 60)
    .sort((a, b) => style[b.key] - style[a.key])
    .slice(0, 2)
    .map((a) => a.label)
  return dominant.length ? dominant.join(', ') : 'Équilibré'
}

/** « 45 », « 45,5 » → 45.5 ; null si ce n'est pas un nombre positif. */
export function parseBudget(value: string | undefined) {
  if (!value) return null
  const n = Number(value.replace(',', '.').replace(/[^\d.]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

export const formatNumber = (n: number) => String(Math.round(n * 10) / 10).replace('.', ',')

export function formatFilterValue(key: FilterKey, values: FilterValues) {
  if (key === 'style') return values.style ? formatStyle(values.style) : ''
  if (key === 'budget') {
    const b = parseBudget(values.budget)
    return b === null ? '' : `${formatNumber(b)} €/kg`
  }
  if (key === 'tenue') {
    const h = parseBudget(values.tenue)
    return h === null ? '' : `≥ ${formatNumber(h)} h`
  }
  return values[key] ?? ''
}

export const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.txt']
