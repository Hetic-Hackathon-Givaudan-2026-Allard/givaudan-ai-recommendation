import 'server-only'
import { z } from 'zod'

/**
 * Client minimal pour Ollama (API native /api/chat).
 * Les données restent sur la machine : aucun appel vers un service externe.
 * Configurable via OLLAMA_URL et OLLAMA_MODEL dans .env.local.
 */

export const OLLAMA_URL = process.env.OLLAMA_URL ?? 'http://localhost:11434'
export const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? 'qwen2.5:7b'

export class OllamaError extends Error {}

interface ChatOptions<T extends z.ZodType> {
  schema: T
  system: string
  prompt: string
  timeoutMs?: number
  /** Longueur maximale de la réponse, en tokens (600 par défaut). */
  numPredict?: number
}

/** Envoie une requête au modèle et force une réponse JSON conforme au schéma zod. */
export async function ollamaJSON<T extends z.ZodType>({ schema, system, prompt, timeoutMs = 45_000, numPredict = 600 }: ChatOptions<T>): Promise<z.infer<T>> {
  let res: Response
  try {
    res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: false,
        format: z.toJSONSchema(schema),
        options: { temperature: 0, num_ctx: 8192, num_predict: numPredict },
        keep_alive: '30m',
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
      }),
    })
  } catch (error) {
    throw new OllamaError(`Ollama injoignable sur ${OLLAMA_URL} (${error instanceof Error ? error.message : error})`)
  }

  if (!res.ok) throw new OllamaError(`Ollama a répondu ${res.status} : ${(await res.text()).slice(0, 200)}`)

  const data = (await res.json()) as { message?: { content?: string } }
  const content = data.message?.content ?? ''
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new OllamaError('Réponse du modèle illisible (JSON invalide)')
  }
  const result = schema.safeParse(parsed)
  if (!result.success) throw new OllamaError(`Réponse du modèle hors schéma : ${result.error.message.slice(0, 200)}`)
  return result.data
}
