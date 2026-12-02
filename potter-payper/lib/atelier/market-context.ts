import 'server-only'
import { z } from 'zod'
import { ollamaJSON } from '@/lib/ollama'
import { fetchPageText, webSearch, type SearchHit } from '@/lib/web-search'
import { AXES, getBase } from '@/lib/base/store'
import type { ContextPoint, FilterValues, MarketContext, StyleAxis } from './types'

/**
 * Recherche web sourcée, ciblée sur le produit recommandé.
 *
 * 1. Requêtes construites par le code (notes citées, profil du produit, catégorie, pays) : le compte rendu ne sort jamais.
 * 2. Les pages trouvées sont découpées en phrases, classées par pertinence.
 * 3. Le modèle local choisit des NUMÉROS de phrases (il ne recopie rien) : aucune phrase ne peut être inventée.
 * 4. Au moins 3 sources sont renvoyées dès que le web en contient ; sinon une 2e vague de requêtes plus larges part.
 */

const COUNTRY_EN: Record<string, string> = {
  France: 'France',
  Allemagne: 'Germany',
  'Royaume-Uni': 'UK',
  Espagne: 'Spain',
  Italie: 'Italy',
  'États-Unis': 'US',
  Brésil: 'Brazil',
  Mexique: 'Mexico',
  Chine: 'China',
  Japon: 'Japan',
  Inde: 'India',
  'Émirats arabes unis': 'UAE Middle East',
}

const CATEGORY_EN: Record<string, string> = {
  'Eau de parfum': 'eau de parfum fine fragrance',
  'Eau de toilette': 'eau de toilette',
  'Bougie parfumée': 'scented candle',
  'Lessive et entretien': 'laundry detergent fragrance',
  Capillaire: 'hair care shampoo',
  'Soin corps': 'body care',
  'Soin visage': 'skincare',
  Maquillage: 'makeup cosmetics',
  Boisson: 'beverage',
  Confiserie: 'confectionery',
  'Produit laitier': 'dairy',
  Snacking: 'snacks',
}

const AXIS_EN: Record<StyleAxis, string> = { frais: 'fresh', floral: 'floral', boise: 'woody', gourmand: 'gourmand', oriental: 'oriental spicy' }

export interface ContextRequest {
  filters: FilterValues
  product: string | null
  productEn: string | null
  company: string | null
  productId?: string | null
  /** Notes citées par le client, recopiées du compte rendu (« fleur de cerisier »). */
  notes?: string[]
}

// ── Notes en anglais (les sources sectorielles sont surtout anglophones) ──────────────

const notesCache = new Map<string, string[]>()

async function notesInEnglish(fr: string[]): Promise<string[]> {
  if (!fr.length) return []
  const key = fr.join('|')
  const cached = notesCache.get(key)
  if (cached) return cached
  try {
    const { notes } = await ollamaJSON({
      schema: z.object({ notes: z.array(z.string().max(40)).max(4) }),
      system: 'Traduis ces notes olfactives ou gustatives en anglais, une par une, dans le même ordre. Réponds en JSON.',
      prompt: JSON.stringify(fr),
      timeoutMs: 20_000,
    })
    const en = notes.map((n) => n.toLowerCase().trim()).filter(Boolean)
    notesCache.set(key, en.length ? en : fr)
  } catch {
    notesCache.set(key, fr)
  }
  return notesCache.get(key)!
}

interface QueryPlan {
  primary: string[]
  fallback: string[]
  terms: { strong: string[]; medium: string[] }
  project: string
}

/** Les mots de style génériques (« frais », « gourmand ») n'aident pas la recherche : on garde les vraies notes. */
const GENERIC_STYLE = /^(?:frais|fraiche|fraicheur|floral|florale|boise|boisee|gourmand|gourmande|oriental|orientale|chaleureux|chaleureuse|doux|douce|sucre|peu sucre|leger|legere|propre|epice|epicee)$/

async function planQueries({ filters, product, productEn, company, productId, notes = [] }: ContextRequest): Promise<QueryPlan> {
  const year = new Date().getFullYear()
  const base = await getBase()
  const p = productId ? base.byId.get(productId) : undefined
  const categorie = p?.categorie ?? filters.categorie
  const isFlavor = (categorie && base.divisionOf.get(categorie)) === 'Food'
  const itemFr = product ?? categorie?.toLowerCase() ?? (isFlavor ? 'arômes alimentaires' : 'parfums')
  const itemEn = productEn ?? (categorie ? CATEGORY_EN[categorie] ?? categorie : isFlavor ? 'food flavor' : 'fragrance')
  const marketFr = filters.marche ?? ''
  const marketEn = COUNTRY_EN[marketFr] ?? marketFr
  const notesFr = notes.filter((n) => !GENERIC_STYLE.test(normalize(n))).slice(0, 3)
  const notesEn = (await notesInEnglish(notesFr)).slice(0, 2)
  const axesEn = p ? AXES.slice().sort((a, b) => p.profil[b] - p.profil[a]).slice(0, 2).map((a) => AXIS_EN[a]) : []
  const kind = isFlavor ? 'flavor' : 'scent'

  const primary = [
    notesEn.length && `${notesEn.join(' ')} ${kind} trend ${marketEn} ${year}`,
    axesEn.length && `${axesEn.join(' ')} ${itemEn} trend ${marketEn} ${year}`,
    `${itemEn} ${kind} trends ${marketEn} ${year}`,
    `${itemEn} consumer preferences ${marketEn}`,
    notesEn.length && `${notesEn[0]} ${itemEn} new launch ${year}`,
    `tendances ${notesFr[0] ?? ''} ${itemFr} ${marketFr} ${year}`,
    isFlavor
      ? `${marketFr === 'Émirats arabes unis' ? 'halal ' : ''}flavouring regulation ${itemEn} ${marketEn}`
      : `IFRA fragrance allergen labelling ${marketEn} ${year}`,
  ]
  if (company) primary.unshift(`"${company}" actualités`, `"${company}" ${itemFr}`)

  const fallback = [
    notesEn.length && `${notesEn[0]} ${kind} trend`,
    axesEn.length && `${axesEn[0]} ${kind} trend ${year}`,
    `${itemEn} trends ${year}`,
    `${itemEn} market ${marketEn}`,
    `tendance ${itemFr} ${year}`,
  ]

  const words = (s: string) =>
    normalize(s)
      .split(' ')
      .filter((w) => w.length >= 4)
  return {
    primary: clean(primary),
    fallback: clean(fallback),
    terms: {
      strong: [...notesEn, ...notesFr].flatMap(words),
      medium: [...words(itemEn), ...words(itemFr), ...words(marketEn), ...words(marketFr), ...axesEn.flatMap(words)],
    },
    project: [
      p ? `${p.nom} (${axesEn.join(', ')})` : null,
      itemFr,
      notesFr.length && `notes demandées : ${notesFr.join(', ')}`,
      marketFr && `pays ${marketFr}`,
      company && `client ${company}`,
    ]
      .filter(Boolean)
      .join(', '),
  }
}

const clean = (qs: (string | false | 0 | null | undefined)[]) =>
  Array.from(new Set(qs.filter((q): q is string => Boolean(q)).map((q) => q.replace(/\s+/g, ' ').trim())))

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim()

/** Sites de « rapports de marché » génériques : beaucoup de mots-clés, peu d'information exploitable. */
const LOW_VALUE =
  /mordorintelligence|fortunebusinessinsights|theinsightpartners|marketsandmarkets|grandviewresearch|businessresearchinsights|marketresearchfuture|imarcgroup|precedenceresearch|alliedmarketresearch|linkedin\.com\/pulse|pinterest|facebook|instagram|tiktok|youtube|amazon\.|aliexpress|ebay\.|etsy\.|walmart\.|shopee|lazada|tokopedia|accio\.com|wikipedia\.org|wiktionary|larousse\.fr|lerobert|cnrtl|dictionary|dictionnaire|reddit\.com|quora\.com|cherrypicksreviews/i

// ── Collecte : recherche + lecture des pages ──────────────────────────────────────────

interface Doc {
  title: string
  url: string
  text: string
}

async function gather(queries: string[], seen: Set<string>, maxDocs: number): Promise<Doc[]> {
  const batches = await Promise.all(queries.map((q) => webSearch(q, 8).catch(() => [] as SearchHit[])))
  const hits: SearchHit[] = []
  for (let i = 0; i < 8; i++) {
    for (const batch of batches) {
      const hit = batch[i]
      if (!hit) continue
      const domain = new URL(hit.url).hostname.replace(/^www\./, '')
      if (seen.has(hit.url) || seen.has(domain) || LOW_VALUE.test(hit.url)) continue
      seen.add(hit.url).add(domain)
      hits.push(hit)
    }
  }
  const top = hits.slice(0, maxDocs)
  const pages = await Promise.all(top.map((h) => fetchPageText(h.url, 5000)))
  // Si la page n'est pas lisible, on garde au moins l'extrait du moteur de recherche.
  return top.map((h, i) => ({ title: h.title, url: h.url, text: [pages[i], h.snippet].filter(Boolean).join('\n') }))
}

// ── Phrases candidates, classées par pertinence ───────────────────────────────────────

interface Candidate {
  id: number
  doc: Doc
  sentence: string
  score: number
  /** Nombre de mots des notes du produit présents dans la phrase. */
  notesHit: number
}

const TREND_WORDS = ['trend', 'tendance', 'growth', 'croissance', 'demand', 'demande', 'popular', 'populaire', 'launch', 'lancement', 'consumer', 'consommateur', 'rising', 'hausse', 'preference', 'regulation', 'reglementation', 'label', 'market', 'marche', 'sales', 'ventes', 'survey', 'etude', 'shopper']
/** « Jun 18, 2026 · », « 12 nov. 2026 ... » : dates ajoutées par les moteurs en tête d'extrait. */
const DATE_PREFIX = /^(?:[A-Za-zéû.]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[a-zéû.]{3,9}\s+\d{4})\s*(?:·|\.\.\.|—|-)\s*/u

/** Fiches produit et pages de vente : prix, notes d'avis, séparateurs « | », contenances. */
function looksLikeListing(s: string) {
  const prices = s.match(/(?:[$€£¥₩]\s?\d|\d+(?:[.,]\d+)?\s?(?:\$|€|£|usd|eur)\b)/gi)?.length ?? 0
  const pipes = s.split('|').length - 1
  const specs = /\b\d+(?:[.,]\d+)?\s?(?:ml|oz|fl oz|g|hour burn|pack)\b|\b[1-5][.,]\d\s?(?:\/\s?5|stars?|étoiles)/i.test(s)
  return prices >= 2 || pipes >= 2 || (specs && prices >= 1)
}

/** Dates d'extrait au milieu d'une phrase : « …it's a Jun 18, 2026 · Whether… ». */
const DATE_INLINE = /\b[A-Z][a-z]{2}\s+\d{1,2},\s+\d{4}\s*·\s*/g

const BOILERPLATE = /cookie|subscribe|newsletter|sign up|inscri|javascript|copyright|all rights reserved|tous droits|privacy|confidentialit|click here|cliquez|read more|read the post|learn more|if you are interested|lisez|en savoir plus|shop now|buy now|add to cart|see how|book a demo|request a demo|this (?:consumer )?report|report (?:offers|include)|detailed report/i

function candidates(docs: Doc[], terms: QueryPlan['terms']): Candidate[] {
  const out: Omit<Candidate, 'id'>[] = []
  for (const doc of docs) {
    const sentences = doc.text
      .replace(/\s+/g, ' ')
      .split(/(?<=[.!?])\s+(?=[A-ZÀ-Ý«"“])/u)
      .map((s) => s.trim().replace(DATE_PREFIX, '').replace(DATE_INLINE, ' ').replace(/\s+/g, ' ').trim())
      .filter((s) => s.length >= 60 && s.length <= 360 && s.split(' ').length >= 8 && !BOILERPLATE.test(s) && !looksLikeListing(s))
    const scored = sentences
      .map((sentence) => {
        const t = ` ${normalize(sentence)} `
        let score = 0
        let notesHit = 0
        for (const w of terms.strong) if (t.includes(` ${w}`)) {
          score += 3
          notesHit++
        }
        for (const w of terms.medium) if (t.includes(` ${w}`)) score += 1.5
        let signal = false
        for (const w of TREND_WORDS) if (t.includes(w)) {
          score += 1
          signal = true
        }
        if (/\d/.test(sentence)) {
          score += 1
          signal = true
        }
        // Une description de produit (boutique, marque) sans tendance ni chiffre passe après les faits de marché.
        if (!signal) score -= 2
        return { doc, sentence, score, notesHit }
      })
      .filter((c) => c.score >= 2.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
    out.push(...scored)
  }
  return out
    .sort((a, b) => b.score - a.score)
    .slice(0, 30)
    .map((c, i) => ({ ...c, id: i + 1 }))
}

// ── Sélection par le modèle local (par numéro) ────────────────────────────────────────

const THEMES = ['tendance', 'consommateurs', 'reglementation', 'concurrence', 'client'] as const
const THEME_LABEL: Record<(typeof THEMES)[number], string> = {
  tendance: 'Tendance',
  consommateurs: 'Consommateurs',
  reglementation: 'Réglementation',
  concurrence: 'Concurrence',
  client: 'Client',
}

const selectionSchema = z.object({
  choix: z.array(z.object({ numero: z.number().int(), theme: z.enum(THEMES) })).max(7),
})

const SYSTEM = `Tu aides un commercial d'une maison de parfums et d'arômes à préparer l'appel de son client.
On te donne le projet, puis une liste de phrases numérotées tirées de pages web.
Choisis de 4 à 6 phrases, les plus utiles pour convaincre le client sur ce produit et ce marché :
tendances, attentes des consommateurs, lancements concurrents, contraintes réglementaires.
Préfère les phrases concrètes (chiffres, noms, exemples) et variées (évite deux phrases qui disent la même chose).
Écarte ce qui ne concerne ni ce type de produit, ni ses notes, ni ce marché.
Réponds uniquement avec les numéros choisis et un thème pour chacun.`

const MIN_POINTS = 3
const MAX_POINTS = 6

function toPoint(c: Candidate, theme: (typeof THEMES)[number]): ContextPoint {
  return { title: THEME_LABEL[theme], detail: c.sentence, relevance: c.notesHit, sources: [{ title: c.doc.title, url: c.doc.url }] }
}

function guessTheme(sentence: string): (typeof THEMES)[number] {
  const t = normalize(sentence)
  if (/regulat|reglement|label|ifra|halal|allergen|compliance|conformit/.test(t)) return 'reglementation'
  if (/consumer|consommat|shopper|prefer/.test(t)) return 'consommateurs'
  if (/launch|lance|brand|marque/.test(t)) return 'concurrence'
  return 'tendance'
}

async function select(cands: Candidate[], project: string, company: string | null): Promise<ContextPoint[]> {
  let picked: { c: Candidate; theme: (typeof THEMES)[number] }[] = []
  try {
    const prompt = `Projet : ${project}\n\n` + cands.map((c) => `[${c.id}] (${new URL(c.doc.url).hostname}) ${c.sentence}`).join('\n')
    const { choix } = await ollamaJSON({ schema: selectionSchema, system: SYSTEM, prompt, timeoutMs: 90_000 })
    const byId = new Map(cands.map((c) => [c.id, c]))
    picked = choix
      .map((x) => ({ c: byId.get(x.numero)!, theme: x.theme }))
      .filter((x) => x.c && (x.theme !== 'client' || company))
  } catch {
    // modèle indisponible : on garde le classement par pertinence
  }

  // Garantie : on complète avec les phrases les mieux classées, une par source de préférence.
  const used = new Set(picked.map((x) => x.c.id))
  const usedDocs = new Set(picked.map((x) => x.c.doc.url))
  for (const pass of [true, false]) {
    for (const c of cands) {
      if (picked.length >= MIN_POINTS + 1) break
      if (used.has(c.id) || (pass && usedDocs.has(c.doc.url))) continue
      picked.push({ c, theme: guessTheme(c.sentence) })
      used.add(c.id)
      usedDocs.add(c.doc.url)
    }
  }

  const seenText = new Set<string>()
  return picked
    .filter(({ c }) => {
      const k = normalize(c.sentence)
      if (seenText.has(k)) return false
      seenText.add(k)
      return true
    })
    .slice(0, MAX_POINTS)
    .map(({ c, theme }) => toPoint(c, theme))
}

export async function buildMarketContext(request: ContextRequest): Promise<MarketContext> {
  const plan = await planQueries(request)
  const seen = new Set<string>()
  const queries = [...plan.primary]
  let docs = await gather(plan.primary, seen, 10)
  let cands = candidates(docs, plan.terms)

  // Pas assez de matière : 2e vague de requêtes plus larges.
  if (cands.length < 8) {
    queries.push(...plan.fallback)
    docs = [...docs, ...(await gather(plan.fallback, seen, 8))]
    cands = candidates(docs, plan.terms)
  }

  const scope = request.company ? 'market+client' : 'market'
  if (!cands.length) return { points: [], queries, scope }
  const points = await select(cands, plan.project, request.company)
  return { points, queries, scope }
}
