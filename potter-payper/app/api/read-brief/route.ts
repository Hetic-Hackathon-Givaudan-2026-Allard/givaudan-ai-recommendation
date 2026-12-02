import { extractFileText, MAX_FILE_BYTES, MAX_TEXT_CHARS, readBrief, UnreadableError } from '@/lib/atelier/brief-reader'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * Lit un compte rendu (fichier en multipart, ou texte en JSON) et renvoie :
 * - le texte extrait,
 * - les filtres déduits par le modèle local (Ollama),
 * - quelques mots-clés pour l'animation d'analyse.
 * Si Ollama est indisponible, les critères explicites sont lus par règles (ai: false).
 */
export async function POST(request: Request) {
  let text: string

  try {
    const type = request.headers.get('content-type') ?? ''
    if (type.includes('multipart/form-data')) {
      const form = await request.formData()
      const file = form.get('file')
      if (!(file instanceof File)) return Response.json({ error: 'Fichier manquant' }, { status: 400 })
      if (file.size > MAX_FILE_BYTES) return Response.json({ error: 'Fichier trop volumineux (10 Mo max)' }, { status: 413 })
      text = await extractFileText(file)
    } else {
      const body = (await request.json().catch(() => null)) as { text?: unknown } | null
      if (typeof body?.text !== 'string' || !body.text.trim()) {
        return Response.json({ error: 'Texte manquant' }, { status: 400 })
      }
      text = body.text.trim().slice(0, MAX_TEXT_CHARS)
    }
  } catch (error) {
    if (error instanceof UnreadableError) return Response.json({ error: error.message }, { status: 422 })
    throw error
  }

  const { ai, filters, keywords, notes, company, product, productEn } = await readBrief(text)
  return Response.json({
    text,
    filters,
    keywords,
    notes,
    company,
    product,
    productEn,
    ai,
    ...(ai ? {} : { warning: 'IA locale indisponible : critères lus par règles uniquement' }),
  })
}
