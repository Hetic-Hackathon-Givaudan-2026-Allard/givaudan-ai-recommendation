/**
 * Lecture par règles du budget (€/kg) et de la tenue (heures) dans un compte rendu.
 * Sans IA : instantané, déterministe, testé par scripts/eval.
 */

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[’']/g, ' ')

const NUMBER_WORDS: Record<string, number> = {
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10,
  onze: 11, douze: 12, quinze: 15, vingt: 20, 'vingt quatre': 24, trente: 30, 'trente six': 36,
  'quarante huit': 48, 'soixante douze': 72,
}
const WORDS = Object.keys(NUMBER_WORDS)
  .sort((a, b) => b.length - a.length)
  .join('|')

const toNumber = (s: string) => NUMBER_WORDS[s.replace(/-/g, ' ')] ?? parseFloat(s.replace(',', '.'))

const NUM = `(\\d+(?:[.,]\\d+)?|${WORDS})`
/** « €/kg », « € le kilo », « euros par kg », « eur/kg ». */
const PER_KG = `\\s?(?:€|eur(?:os?)?)\\s?(?:\\/|le|par|du|au)?\\s?(?:kg|kilo(?:gramme)?s?)\\b`

/** Prix actuel ou concurrent : ce n'est pas le budget. */
const CURRENT = /\b(?:actuel\w*|aujourd hui|fournisseur|concurren\w*|paient|payent|payaient|actuellement|ancien\w*)\b/
/** Formulations d'un budget visé. */
const TARGET = /\b(?:budget|plafond|maximum|max|vis\w*|cibl\w*|objectif|enveloppe|au plus|pas plus|ne pas depasser|jusqu a)\b/

interface Match {
  value: number
  index: number
  end: number
}

/** Budget formule en €/kg : une fourchette compte pour sa borne haute, un prix actuel est ignoré. */
export function parseBudgetText(text: string): number | null {
  let t = normalize(text)
  const original = t
  const matches: Match[] = []

  const range = new RegExp(`(?:entre\\s)?${NUM}(?:${PER_KG})?\\s?(?:et|a|-|–)\\s?${NUM}${PER_KG}`, 'g')
  t = t.replace(range, (m, a: string, b: string, index: number) => {
    matches.push({ value: Math.max(toNumber(a), toNumber(b)), index, end: index + m.length })
    return ' '.repeat(m.length)
  })
  for (const m of t.matchAll(new RegExp(`${NUM}${PER_KG}`, 'g'))) matches.push({ value: toNumber(m[1]), index: m.index, end: m.index + m[0].length })
  matches.sort((x, y) => x.index - y.index)

  // Contexte d'un montant : depuis le début de sa phrase, ou depuis le montant précédent s'il est plus proche.
  const amounts = matches
    .filter((m) => Number.isFinite(m.value) && m.value > 0)
    .map((m, i, list) => {
      const sentence = Math.max(original.lastIndexOf('.', m.index - 1), original.lastIndexOf(';', m.index - 1), original.lastIndexOf('\n', m.index - 1))
      const start = Math.max(sentence + 1, i > 0 ? list[i - 1].end : 0, m.index - 80)
      const ctx = original.slice(start, m.index)
      return { value: m.value, target: TARGET.test(ctx), current: CURRENT.test(ctx) }
    })

  const targets = amounts.filter((a) => a.target && !a.current)
  const pool = targets.length ? targets : amounts.filter((a) => !a.current)
  return pool.length ? Math.min(...pool.map((a) => a.value)) : null
}

/** Tenue minimale en heures (« tenue d'au moins 8 heures », « tenir six heures », « 48 h »). */
export function parseTenueText(text: string): number | null {
  const t = normalize(text)
  const re = new RegExp(`\\b(?:tenue|tenir|tient|tiennent|rester|reste|dure|durer|duree|longevite)\\b[^.;]{0,45}?\\b${NUM}\\s?(?:h|heures?)\\b`, 'g')
  const values = Array.from(t.matchAll(re), (m) => toNumber(m[1])).filter((n) => Number.isFinite(n) && n > 0 && n <= 200)
  return values.length ? Math.max(...values) : null
}
