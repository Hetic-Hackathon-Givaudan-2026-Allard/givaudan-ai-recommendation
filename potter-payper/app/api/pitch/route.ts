import { z } from 'zod'
import { writePitch } from '@/lib/atelier/recommend'
import { OllamaError } from '@/lib/ollama'
import type { Reason } from '@/lib/atelier/types'

export const runtime = 'nodejs'
export const maxDuration = 120

const bodySchema = z.object({
  productId: z.string().max(80),
  text: z.string().max(20_000).default(''),
  reasons: z.array(z.object({ icon: z.string(), title: z.string().max(120), detail: z.string().max(600) })).max(6),
  sources: z
    .array(
      z.object({ quote: z.string().max(400), title: z.string().max(300), url: z.string().url().max(600), theme: z.string().max(40).optional(), relevance: z.number().optional() }),
    )
    .max(6)
    .default([]),
  notes: z.array(z.string().max(40)).max(8).default([]),
})

/** Argumentaire rédigé par l'IA locale à partir de la fiche produit. 204 si indisponible ou non fiable. */
export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Requête invalide' }, { status: 400 })
  try {
    const { productId, reasons, text, sources, notes } = parsed.data
    const pitch = await writePitch(productId, reasons as Reason[], text, sources, notes)
    return pitch ? Response.json(pitch) : new Response(null, { status: 204 })
  } catch (error) {
    if (!(error instanceof OllamaError)) throw error
    console.error('[pitch]', error.message)
    return new Response(null, { status: 204 })
  }
}
