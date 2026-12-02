import vocabulary from '@/data/vocabulary.json'

export type DimensionKey = 'd1' | 'd2' | 'd3' | 'd4' | 'd5'
export type Dimensions = Record<DimensionKey, number>

export interface VocabularyTerm {
  id: string
  term: string
  variants: string[]
  dimension: DimensionKey
  weights: Partial<Record<DimensionKey, number>>
}

export interface BriefExpression {
  text: string
  start: number
  end: number
  dimension: DimensionKey
  termId: string
  reasonIndex?: number
}

export interface BriefAnalysis {
  expressions: BriefExpression[]
  dimensions: Dimensions
  source: 'model' | 'rules'
}

export interface Span {
  start: number
  end: number
}

export const DIMENSION_KEYS: DimensionKey[] = ['d1', 'd2', 'd3', 'd4', 'd5']
export const DIMENSIONS = vocabulary.dimensions as Record<DimensionKey, string>
export const TERMS = vocabulary.terms as VocabularyTerm[]

const TERM_BY_ID = new Map(TERMS.map((t) => [t.id, t]))

export function getTerm(id: string) {
  return TERM_BY_ID.get(id)
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function wordPattern(phrase: string) {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(phrase)}(?![\\p{L}\\p{N}])`, 'giu')
}

function findOccurrences(text: string, phrase: string): Span[] {
  return Array.from(text.matchAll(wordPattern(phrase)), (m) => ({ start: m.index, end: m.index + m[0].length }))
}

const overlaps = (a: Span, list: Span[]) => list.some((b) => a.start < b.end && b.start < a.end)

function termMatches(term: VocabularyTerm, phrase: string) {
  return term.variants.some((v) => wordPattern(v).test(phrase))
}

export function computeDimensions(expressions: Pick<BriefExpression, 'termId'>[]): Dimensions {
  const sums: Dimensions = { d1: 0, d2: 0, d3: 0, d4: 0, d5: 0 }
  for (const e of expressions) {
    const term = getTerm(e.termId)
    if (!term) continue
    for (const key of DIMENSION_KEYS) sums[key] += term.weights[key] ?? 0
  }
  const result = { ...sums }
  for (const key of DIMENSION_KEYS) result[key] = Math.round(100 * (1 - Math.exp(-0.8 * sums[key])))
  return result
}

function linkReason(term: VocabularyTerm, reasons: string[]) {
  const index = reasons.findIndex((r) => termMatches(term, r))
  return index >= 0 ? index : undefined
}

export function extractByRules(text: string, reasons: string[]): BriefAnalysis {
  const candidates = TERMS.flatMap((term) =>
    term.variants.flatMap((variant) => findOccurrences(text, variant).map((span) => ({ ...span, term }))),
  ).sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)

  const kept: typeof candidates = []
  for (const c of candidates) if (!overlaps(c, kept)) kept.push(c)
  kept.sort((a, b) => a.start - b.start)

  const expressions = kept.map<BriefExpression>((c) => ({
    text: text.slice(c.start, c.end),
    start: c.start,
    end: c.end,
    dimension: c.term.dimension,
    termId: c.term.id,
    reasonIndex: linkReason(c.term, reasons),
  }))

  return { expressions, dimensions: computeDimensions(expressions), source: 'rules' }
}

export interface ModelMapping {
  text: string
  termId: string | null
  reasonIndex: number | null
}

/** Keeps only expressions that belong to the closed vocabulary and literally appear in the brief. */
export function placeModelExpressions(text: string, mappings: ModelMapping[], reasonCount: number): BriefExpression[] {
  const placed: BriefExpression[] = []
  for (const m of mappings) {
    const phrase = m.text.trim()
    const term = m.termId ? getTerm(m.termId) : undefined
    if (!term || !phrase || /[.!?\n]/.test(phrase) || !termMatches(term, phrase)) continue
    const span = findOccurrences(text, phrase).find((s) => !overlaps(s, placed))
    if (!span) continue
    const reasonIndex =
      m.reasonIndex !== null && Number.isInteger(m.reasonIndex) && m.reasonIndex >= 0 && m.reasonIndex < reasonCount
        ? m.reasonIndex
        : undefined
    placed.push({ text: text.slice(span.start, span.end), ...span, dimension: term.dimension, termId: term.id, reasonIndex })
  }
  return placed.sort((a, b) => a.start - b.start)
}

const HONORIFIC_NAME =
  /\b(?:M\.|Mme|Mlle|Mr|Mrs|Ms|Dr|Madame|Monsieur|Mademoiselle)\s+\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)*/gu
const CAPITALIZED_SEQUENCE = /\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+)+/gu

/** Replaces client and contact names before any text leaves the server for the model. */
export function redactClientNames(text: string, knownNames: string[] = []) {
  let out = text
  for (const name of knownNames.map((n) => n.trim()).filter((n) => n.length > 1)) {
    out = out.replace(new RegExp(escapeRegExp(name), 'giu'), '[client]')
  }
  return out.replace(HONORIFIC_NAME, '[client]').replace(CAPITALIZED_SEQUENCE, '[client]')
}

export function splitSentences(text: string): Span[] {
  const spans: Span[] = []
  const re = /[^.!?…\n]+(?:[.!?…]+[»”"]?|\n|$)/g
  for (const m of text.matchAll(re)) {
    if (!m[0].trim()) continue
    spans.push({ start: m.index, end: m.index + m[0].length })
  }
  return spans
}

const STOPWORDS = new Set([
  'pour', 'dans', 'avec', 'sous', 'plus', 'moins', 'cette', 'notre', 'votre', 'leur', 'leurs', 'client', 'test',
  'fictif', 'fictive', 'fictifs', 'donnees', 'demande', 'demandee', 'par', 'des', 'les', 'une', 'est',
])

function tokens(s: string) {
  return new Set(
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => (t.length >= 4 || /^\d+$/.test(t)) && !STOPWORDS.has(t)),
  )
}

/** Finds the brief sentence a reason most likely came from. Returns -1 when nothing matches. */
export function findReasonSentence(
  text: string,
  sentences: Span[],
  reasonIndex: number,
  reason: string,
  expressions: BriefExpression[],
) {
  const linked = expressions.find((e) => e.reasonIndex === reasonIndex)
  if (linked) return sentences.findIndex((s) => linked.start >= s.start && linked.start < s.end)

  const reasonTokens = tokens(reason)
  let best = -1
  let bestScore = 0
  sentences.forEach((s, i) => {
    let score = 0
    for (const t of tokens(text.slice(s.start, s.end))) if (reasonTokens.has(t)) score++
    if (score > bestScore) {
      best = i
      bestScore = score
    }
  })
  return best
}
