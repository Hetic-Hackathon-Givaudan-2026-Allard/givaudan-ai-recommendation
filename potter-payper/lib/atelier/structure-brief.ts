import 'server-only'
import { z } from 'zod'
import { ollamaJSON } from '@/lib/ollama'

/** Reformulation du compte rendu en fiche structurée, par le modèle local, avec garde-fou sur les chiffres. */

const SECTIONS = ['contexte', 'besoins', 'contraintes', 'echeances', 'prochainesEtapes'] as const
export type SectionKey = (typeof SECTIONS)[number]

export const SECTION_LABELS: Record<SectionKey, string> = {
  contexte: 'Contexte',
  besoins: 'Besoins exprimés',
  contraintes: 'Contraintes',
  echeances: 'Échéances',
  prochainesEtapes: 'Prochaines étapes',
}

const item = z.string().max(220)
const schema = z.object({
  contexte: z.array(item).max(4),
  besoins: z.array(item).max(6),
  contraintes: z.array(item).max(6),
  echeances: z.array(item).max(4),
  prochainesEtapes: z.array(item).max(5),
})

export type StructuredBrief = Record<SectionKey, string[]>

const SYSTEM = `Tu remets au propre le compte rendu d'un rendez-vous commercial (parfums et arômes).
Range les informations du texte dans les rubriques demandées, en phrases courtes et factuelles (une idée par ligne).
- contexte : qui est le client, son projet, sa situation.
- besoins : ce que le client attend du produit (goût, odeur, effet, image).
- contraintes : budget, prix, réglementation, technique, format.
- echeances : dates et délais.
- prochainesEtapes : actions convenues.
Règles strictes : n'ajoute AUCUNE information absente du texte, ne déduis rien, ne commente pas.
Garde les chiffres exactement comme dans le texte. Une rubrique sans information reste vide.`

const numbers = (s: string) => Array.from(s.matchAll(/\d+(?:[.,]\d+)?/g), (m) => m[0].replace(',', '.'))

export async function structureBrief(text: string): Promise<{ brief: StructuredBrief; dropped: number }> {
  const out = await ollamaJSON({ schema, system: SYSTEM, prompt: text, timeoutMs: 90_000 })
  const allowed = new Set(numbers(text))
  let dropped = 0
  const brief = Object.fromEntries(
    SECTIONS.map((key) => {
      const kept = out[key]
        .map((line) => line.trim().replace(/^[-•]\s*/, ''))
        .filter((line) => {
          // Une ligne qui contient un chiffre absent du compte rendu est écartée.
          const ok = line.length > 0 && numbers(line).every((n) => allowed.has(n))
          if (!ok && line) dropped++
          return ok
        })
      return [key, kept]
    }),
  ) as StructuredBrief
  return { brief, dropped }
}
