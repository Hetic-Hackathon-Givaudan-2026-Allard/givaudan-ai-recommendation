import { z } from 'zod'
import { structureBrief } from '@/lib/atelier/structure-brief'
import { OllamaError } from '@/lib/ollama'

export const runtime = 'nodejs'
export const maxDuration = 120

const bodySchema = z.object({ text: z.string().trim().min(20).max(20_000) })

/** Compte rendu remis au propre par l'IA locale (rubriques fixes, chiffres vérifiés). */
export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Compte rendu trop court ou absent' }, { status: 400 })
  try {
    return Response.json(await structureBrief(parsed.data.text))
  } catch (error) {
    if (!(error instanceof OllamaError)) throw error
    console.error('[structure-brief]', error.message)
    return Response.json({ error: 'IA locale indisponible (Ollama)' }, { status: 503 })
  }
}
