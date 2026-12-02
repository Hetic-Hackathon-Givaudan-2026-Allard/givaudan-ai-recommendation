import { z } from 'zod'
import { recommend } from '@/lib/atelier/recommend'
import { filtersSchema } from '@/lib/atelier/schemas'
import type { FilterValues } from '@/lib/atelier/types'
import { recordDemand } from '@/lib/history'

export const runtime = 'nodejs'

const bodySchema = z.object({
  text: z.string().max(20_000).default(''),
  filters: filtersSchema,
  /** Notes citées par le client (« fleur de cerisier »), recopiées du texte. */
  notes: z.array(z.string().max(40)).max(8).default([]),
  /** Type de produit générique (« gel douche ») détecté par l'IA, pour l'historique. */
  productType: z.string().trim().max(40).nullable().default(null),
  /** false pour les aperçus de démonstration : rien n'est enregistré. */
  record: z.boolean().default(true),
})

/** Choisit le meilleur produit de la base (probabilité de gain) et enregistre la demande. */
export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Requête invalide' }, { status: 400 })

  const { text, productType, record, notes } = parsed.data
  const filters = parsed.data.filters as FilterValues
  const outcome = await recommend(filters, text, notes)

  let demandId: number | undefined
  if (record && text.trim()) {
    try {
      demandId = recordDemand({ text, filters, productType, signals: outcome.signals, result: outcome.ok ? outcome.result : null })
    } catch (error) {
      console.error('[recommend] historique non enregistré :', error instanceof Error ? error.message : error)
    }
  }

  return Response.json(outcome.ok ? { ok: true, result: { ...outcome.result, demandId } } : { ok: false, kind: outcome.kind })
}
