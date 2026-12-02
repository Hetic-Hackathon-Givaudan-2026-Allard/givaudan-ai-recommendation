import { z } from 'zod'
import { LOSS_REASONS } from '@/lib/atelier/types'
import { updateDeal } from '@/lib/history'

export const runtime = 'nodejs'

const bodySchema = z.object({
  statut: z.enum(['propose', 'echantillon', 'gagne', 'perdu']),
  motif: z.enum(LOSS_REASONS).nullable().default(null),
})

/** Met à jour le suivi d'une affaire. Une issue gagnée / perdue réentraîne le modèle à la prochaine recherche. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id)
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!Number.isInteger(id) || !parsed.success) return Response.json({ error: 'Requête invalide' }, { status: 400 })
  const ok = updateDeal(id, parsed.data.statut, parsed.data.motif)
  return ok ? Response.json({ ok: true }) : Response.json({ error: 'Affaire introuvable' }, { status: 404 })
}
