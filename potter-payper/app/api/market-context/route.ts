import { z } from 'zod'
import { buildMarketContext } from '@/lib/atelier/market-context'
import { OllamaError } from '@/lib/ollama'
import { WebSearchError } from '@/lib/web-search'
import type { FilterValues } from '@/lib/atelier/types'
import { filtersSchema } from '@/lib/atelier/schemas'

export const runtime = 'nodejs'
export const maxDuration = 120

const bodySchema = z.object({
  filters: filtersSchema,
  notes: z.array(z.string().max(40)).max(8).default([]),
  product: z.string().trim().max(40).nullable().default(null),
  productEn: z.string().trim().max(40).nullable().default(null),
  company: z.string().trim().min(2).max(60).nullable().default(null),
  productId: z.string().max(80).nullable().default(null),
})

/** Contexte marché sourcé : recherche web (SearXNG local) + synthèse par le modèle local (Ollama). */
export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Requête invalide' }, { status: 400 })

  try {
    const { filters, product, productEn, company, productId, notes } = parsed.data
    return Response.json(await buildMarketContext({ filters: filters as FilterValues, product, productEn, company, productId, notes }))
  } catch (error) {
    if (error instanceof WebSearchError || error instanceof OllamaError) {
      console.error('[market-context]', error.message)
      const what = error instanceof WebSearchError ? 'Recherche web indisponible (SearXNG)' : 'IA locale indisponible (Ollama)'
      return Response.json({ error: what }, { status: 503 })
    }
    throw error
  }
}
