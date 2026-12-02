import type { FilterValues } from './types'

/**
 * Check-list des informations utiles à une proposition, vérifiée par règles (instantané, sans IA).
 * Renvoie ce qui manque dans le compte rendu, pour savoir quoi demander au prochain appel.
 */

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')

interface Check {
  id: string
  label: string
  question: string
  present: (t: string, f: FilterValues) => boolean
}

const CHECKS: Check[] = [
  {
    id: 'budget',
    label: 'Budget',
    question: 'Quel budget formule (€/kg) ou prix de vente visé ?',
    present: (t, f) => Boolean(f.budget) || /\d\s?(?:€|eur|euros?|\$|usd|wons?|yens?)|budget|plafond/.test(t),
  },
  {
    id: 'volume',
    label: 'Volume',
    question: 'Quel volume annuel (tonnes, unités) ?',
    present: (t) => /\d+\s?(?:t|tonnes?|kg|litres?|l|unites|pieces|millions?)\b|volume/.test(t),
  },
  {
    id: 'echeance',
    label: 'Échéances',
    question: 'Quand faut-il les échantillons, et quand est le lancement ?',
    present: (t) =>
      /janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|trimestre|semaine|printemps|ete|automne|hiver|noel|\b20\d\d\b|\d{1,2}\/\d{1,2}/.test(t),
  },
  { id: 'marche', label: 'Pays', question: 'Dans quels pays le produit sera-t-il vendu ?', present: (_, f) => Boolean(f.marche) },
  { id: 'categorie', label: 'Type de produit', question: 'Quel produit exactement (format, application) ?', present: (_, f) => Boolean(f.categorie) },
  {
    id: 'profil',
    label: 'Profil olfactif',
    question: 'Quelles notes ou quelle référence olfactive (frais, floral, boisé, gourmand, oriental) ?',
    present: (_, f) => Boolean(f.style),
  },
  {
    id: 'reglementation',
    label: 'Réglementation',
    question: 'Quelles certifications ou contraintes réglementaires (halal, IFRA, naturel, vegan…) ?',
    present: (t) => /reglement|certif|halal|ifra|allergen|\bbio\b|naturel|vegan|mfds|conformite|sans sulfate/.test(t),
  },
  {
    id: 'decideur',
    label: 'Décision',
    question: 'Qui décide, et selon quel calendrier ?',
    present: (t) => /decid|decision|valid|comite|directeur|directrice|responsable|acheteur|chef de produit/.test(t),
  },
  {
    id: 'reference',
    label: 'Référence actuelle',
    question: 'Quel produit actuel ou concurrent faut-il battre ?',
    present: (t) => /concurren|reference actuelle|actuel|remplac|relanc|gamme actuelle/.test(t),
  },
]

export interface MissingInfo {
  total: number
  present: number
  missing: { id: string; label: string; question: string }[]
}

export function findMissingInfo(text: string, filters: FilterValues): MissingInfo {
  const t = normalize(text)
  const missing = CHECKS.filter((c) => !c.present(t, filters)).map(({ id, label, question }) => ({ id, label, question }))
  return { total: CHECKS.length, present: CHECKS.length - missing.length, missing }
}
