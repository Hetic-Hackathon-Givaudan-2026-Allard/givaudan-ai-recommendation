/**
 * Garde-fou commun (argumentaire, email) : la base ne liste aucun ingrédient,
 * donc une note citée par le client ne peut pas être attribuée au produit.
 */

const normalizeText = (s: string) =>
  ` ${s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')} `

/** La phrase reprend le souhait du client (« vous cherchez… ») plutôt qu'une affirmation sur le produit. */
const CLIENT_WISH = /\b(?:vous|votre|vos|souhait\w*|demand\w*|cherch\w*|attend\w*|mentionn\w*|evoqu\w*|recherch\w*|envie)\b/

export function claimsClientNote(sentence: string, notes: string[], hasSource = false) {
  if (hasSource) return false
  const t = normalizeText(sentence)
  const words = notes.map((n) => normalizeText(n).trim()).filter((n) => n.length >= 3)
  return words.some((n) => t.includes(` ${n} `)) && !CLIENT_WISH.test(t)
}

/** Retire les phrases qui attribuent au produit une note du client ; renvoie le texte et le nombre de phrases retirées. */
export function dropNoteClaims(text: string, notes: string[]) {
  let dropped = 0
  const kept = text
    .split(/(?<=[.!?…])\s+/u)
    .filter((s) => {
      const bad = claimsClientNote(s, notes)
      if (bad) dropped++
      return !bad
    })
    .join(' ')
    .trim()
  return { text: kept, dropped }
}
