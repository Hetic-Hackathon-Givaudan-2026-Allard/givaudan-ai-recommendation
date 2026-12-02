import { z } from 'zod'
import { ollamaJSON, OllamaError } from '@/lib/ollama'
import {
  computeDimensions,
  DIMENSIONS,
  extractByRules,
  placeModelExpressions,
  redactClientNames,
  TERMS,
  type BriefAnalysis,
} from '@/lib/atelier/sensory'

export const runtime = 'nodejs'
export const maxDuration = 60

const bodySchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  clientNames: z.array(z.string().max(120)).max(10).default([]),
  reasons: z.array(z.string().max(600)).max(6).default([]),
})

const VOCABULARY = TERMS.map((t) => ({ termId: t.id, term: t.term, variants: t.variants, dimension: DIMENSIONS[t.dimension] }))

const mappingSchema = z.object({
  mappings: z
    .array(
      z.object({
        text: z.string(),
        termId: z.enum(TERMS.map((t) => t.id) as [string, ...string[]]).nullable(),
        reasonIndex: z.number().int().nullable(),
      }),
    )
    .max(40),
})

/**
 * Un seul appel au modèle local : il relève les expressions sensorielles du client
 * et les rattache au vocabulaire fermé. Le code vérifie ensuite que chaque expression
 * existe mot pour mot dans le texte (placeModelExpressions) : le modèle ne peut rien inventer.
 */
async function extractWithModel(text: string, clientNames: string[], reasons: string[]): Promise<BriefAnalysis> {
  const redacted = redactClientNames(text, clientNames)
  const safeReasons = reasons.map((r) => redactClientNames(r, clientNames))

  const { mappings } = await ollamaJSON({
    schema: mappingSchema,
    system:
      'Tu lis des comptes rendus de rendez-vous commerciaux (parfums et arômes). ' +
      'Relève, mot pour mot, les expressions courtes (1 à 4 mots) par lesquelles le client décrit le ressenti sensoriel attendu. ' +
      'Une expression par idée : « gourmand » et « peu sucré » sont deux expressions distinctes. ' +
      'Copie chaque expression exactement comme dans le texte, sans la reformuler. Ignore les noms, budgets et dates. ' +
      'Rattache chaque expression au termId du vocabulaire fourni qui correspond, ou null. ' +
      'Indique aussi l’index (à partir de 0) de la raison du produit qu’elle justifie, ou null.',
    prompt: JSON.stringify({ texte: redacted, vocabulaire: VOCABULARY, raisons: safeReasons }),
  })

  // Les règles servent de base (fiables) ; le modèle complète avec ce qu'elles ont manqué.
  const rules = extractByRules(text, reasons)
  const fromModel = placeModelExpressions(text, mappings, reasons.length)
  const merged = [...rules.expressions]
  let added = 0
  for (const e of fromModel) {
    const overlap = merged.find((m) => e.start < m.end && m.start < e.end)
    if (!overlap) {
      merged.push(e)
      added++
    } else if (overlap.reasonIndex === undefined && e.reasonIndex !== undefined) {
      overlap.reasonIndex = e.reasonIndex
    }
  }
  merged.sort((a, b) => a.start - b.start)
  return { expressions: merged, dimensions: computeDimensions(merged), source: added > 0 ? 'model' : 'rules' }
}

export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return Response.json({ error: 'Requête invalide' }, { status: 400 })
  }

  const { text, clientNames, reasons } = parsed.data

  try {
    return Response.json(await extractWithModel(text, clientNames, reasons))
  } catch (error) {
    if (!(error instanceof OllamaError)) throw error
    console.error('[analyze-brief] modèle local indisponible, lecture par règles :', error.message)
    return Response.json(extractByRules(text, reasons))
  }
}
