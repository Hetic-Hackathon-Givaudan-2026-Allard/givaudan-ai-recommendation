import { z } from 'zod'
import { writeEmail } from '@/lib/atelier/email'
import { EMAIL_LANGUAGES, type EmailLang } from '@/lib/atelier/languages'
import { OllamaError } from '@/lib/ollama'

export const runtime = 'nodejs'
export const maxDuration = 150

const bodySchema = z.object({
  productId: z.string().max(80),
  lang: z.enum(Object.keys(EMAIL_LANGUAGES) as [EmailLang, ...EmailLang[]]),
  text: z.string().max(20_000).default(''),
  company: z.string().trim().max(60).nullable().default(null),
  pitch: z.string().max(1500).default(''),
  marketArguments: z.array(z.object({ original: z.string().max(600), url: z.string().url().max(600) })).max(3).default([]),
  questions: z.array(z.string().max(200)).max(10).default([]),
  withinBudget: z.boolean().nullable().default(null),
  notes: z.array(z.string().max(40)).max(8).default([]),
})

/** Email de suivi au client, dans sa langue (IA locale). */
export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Requête invalide' }, { status: 400 })
  try {
    const email = await writeEmail(parsed.data)
    if (!email) return Response.json({ error: 'Produit introuvable' }, { status: 404 })
    return Response.json(email)
  } catch (error) {
    if (!(error instanceof OllamaError)) throw error
    console.error('[email]', error.message)
    return Response.json({ error: 'IA locale indisponible (Ollama)' }, { status: 503 })
  }
}
