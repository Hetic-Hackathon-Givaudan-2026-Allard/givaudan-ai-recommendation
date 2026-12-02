import { ImportError } from '@/lib/base/import'
import { replaceWorkbook } from '@/lib/base/store'

export const runtime = 'nodejs'
export const maxDuration = 120

const MAX_BYTES = 30 * 1024 * 1024

/** Remplace la base (catalogue, conformité, projets passés) par un nouveau classeur Excel. */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) return Response.json({ error: 'Fichier manquant' }, { status: 400 })
  if (!file.name.toLowerCase().endsWith('.xlsx')) return Response.json({ error: 'Format .xlsx attendu' }, { status: 415 })
  if (file.size > MAX_BYTES) return Response.json({ error: 'Fichier trop volumineux (30 Mo max)' }, { status: 413 })
  try {
    const summary = await replaceWorkbook(Buffer.from(await file.arrayBuffer()), file.name)
    return Response.json({ ok: true, ...summary })
  } catch (error) {
    if (error instanceof ImportError) return Response.json({ error: error.message }, { status: 422 })
    throw error
  }
}
