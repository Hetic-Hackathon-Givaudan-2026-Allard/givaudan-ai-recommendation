import 'server-only'

/**
 * Recherche web via une instance SearXNG locale (voir docker-compose.yml),
 * et lecture simplifiée des pages trouvées.
 */

export const SEARXNG_URL = process.env.SEARXNG_URL ?? 'http://localhost:8888'

export class WebSearchError extends Error {}

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

// Les moteurs bloquent les rafales de requêtes : 2 recherches à la fois au plus, et un cache de 12 h.
const MAX_CONCURRENT = 2
const CACHE_MS = 12 * 60 * 60 * 1000
let running = 0
const waiting: (() => void)[] = []
const cache = new Map<string, { at: number; hits: SearchHit[] }>()

async function throttled<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve))
  running++
  try {
    return await task()
  } finally {
    running--
    waiting.shift()?.()
  }
}

async function searchOnce(query: string): Promise<SearchHit[]> {
  // language=auto : la langue suit la requête (les requêtes anglaises trouvent des sources anglaises).
  const url = `${SEARXNG_URL}/search?${new URLSearchParams({ q: query, format: 'json', language: 'auto', safesearch: '1' })}`
  let res: Response
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } })
  } catch (error) {
    throw new WebSearchError(`SearXNG injoignable sur ${SEARXNG_URL} (${error instanceof Error ? error.message : error})`)
  }
  if (!res.ok) throw new WebSearchError(`SearXNG a répondu ${res.status}`)
  const data = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] }
  return (data.results ?? [])
    .filter((r) => r.url && r.title && isPublicUrl(r.url) && !/\.(?:pdf|zip|docx?|xlsx?)$|\/(?:svn|repos|trunk)\//i.test(r.url))
    .map((r) => ({ title: decodeEntities(r.title!.trim()), url: r.url!, snippet: decodeEntities((r.content ?? '').trim()) }))
}

export async function webSearch(query: string, limit = 5): Promise<SearchHit[]> {
  const key = query.toLowerCase()
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.hits.slice(0, limit)

  const hits = await throttled(async () => {
    let results = await searchOnce(query)
    if (!results.length) {
      // Un moteur peut être momentanément suspendu : on réessaie une fois après une courte pause.
      await new Promise((r) => setTimeout(r, 1500))
      results = await searchOnce(query)
    }
    return results
  })
  if (hits.length) cache.set(key, { at: Date.now(), hits })
  return hits.slice(0, limit)
}

/** Refuse les adresses locales ou privées : on ne lit que des pages publiques. */
function isPublicUrl(raw: string) {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    const host = u.hostname
    return !(
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) ||
      host.includes(':') // IPv6 littérale
    )
  } catch {
    return false
  }
}

const MAX_HTML_BYTES = 1_500_000

/** Récupère le texte principal d'une page (sans scripts, menus, pieds de page). Renvoie '' en cas d'échec. */
export async function fetchPageText(url: string, maxChars = 1500): Promise<string> {
  if (!isPublicUrl(url)) return ''
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(6_000),
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PotterPayper/1.0)', Accept: 'text/html' },
    })
    if (!res.ok || !isPublicUrl(res.url) || !(res.headers.get('content-type') ?? '').includes('text/html')) return ''
    const html = (await res.text()).slice(0, MAX_HTML_BYTES)
    return htmlToText(html).slice(0, maxChars)
  } catch {
    return ''
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
  laquo: '«', raquo: '»', hellip: '…', mdash: '—', ndash: '–', euro: '€', deg: '°', middot: '·',
  eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â', ccedil: 'ç', icirc: 'î', iuml: 'ï',
  ocirc: 'ô', ucirc: 'û', ugrave: 'ù', uuml: 'ü', oelig: 'œ', Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç',
}

/** Décode les entités HTML (&eacute;, &#233;…), y compris dans les extraits des moteurs. */
export function decodeEntities(text: string) {
  return text.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(parseInt(e[1] === 'x' || e[1] === 'X' ? e.slice(2) : e.slice(1), e[1] === 'x' || e[1] === 'X' ? 16 : 10)) : (ENTITIES[e] ?? m),
  )
}

function htmlToText(html: string) {
  const body = html.match(/<(article|main)[\s\S]*?<\/\1>/i)?.[0] ?? html
  return decodeEntities(body
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|br|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))

    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 60) // garde les vrais paragraphes, écarte menus et boutons
    .join('\n')
}
