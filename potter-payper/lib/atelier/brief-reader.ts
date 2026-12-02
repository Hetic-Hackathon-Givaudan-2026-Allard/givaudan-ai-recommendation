import 'server-only'
import { z } from 'zod'
import { OllamaError, ollamaJSON } from '@/lib/ollama'
import { parseBudgetText, parseTenueText } from './amounts'
import { getBase } from '@/lib/base/store'
import { STYLE_AXES } from './filters'
import type { FilterValues, StyleAxis, StyleValue } from './types'

export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_TEXT_CHARS = 20_000

export class UnreadableError extends Error {}

/** Extrait le texte brut d'un fichier de compte rendu (.pdf, .docx, .txt). */
export async function extractFileText(file: File): Promise<string> {
  const name = file.name.toLowerCase()
  const buffer = new Uint8Array(await file.arrayBuffer())
  let text = ''

  try {
    if (name.endsWith('.txt')) {
      text = new TextDecoder('utf-8').decode(buffer)
    } else if (name.endsWith('.pdf')) {
      const { extractText, getDocumentProxy } = await import('unpdf')
      const pdf = await getDocumentProxy(buffer)
      const result = await extractText(pdf, { mergePages: true })
      text = result.text
    } else if (name.endsWith('.docx')) {
      const mammoth = await import('mammoth')
      const result = await mammoth.extractRawText({ buffer: Buffer.from(buffer) })
      text = result.value
    } else {
      throw new UnreadableError('Format non pris en charge')
    }
  } catch (error) {
    if (error instanceof UnreadableError) throw error
    throw new UnreadableError('Fichier illisible ou protégé par mot de passe')
  }

  text = text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (text.length < 20) throw new UnreadableError('Aucun texte trouvé (document scanné ?)')
  return text.slice(0, MAX_TEXT_CHARS)
}

const list = (options: string[]) => options.map((o) => `« ${o} »`).join(', ')

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}€]+/gu, ' ')
    .trim()

// ── 1. Règles : ce qui est écrit noir sur blanc (instantané, sans erreur) ─────────────

const firstRule = (haystack: string, rules: [RegExp, string][], allowed: string[]) =>
  rules.find(([re, value]) => allowed.includes(value) && re.test(haystack))?.[1]

/** Le type de produit tranche la catégorie quand il est sans ambiguïté (le modèle hésite sur ces cas). */
const CATEGORY_RULES: [RegExp, string][] = [
  [/\b(?:eaux? de parfum|parfums? fins?|extraits? de parfum)\b/, 'Eau de parfum'],
  [/\b(?:eaux? de toilette|eaux? de cologne|brumes? (?:parfumees?|corporelles?))\b/, 'Eau de toilette'],
  [/\b(?:shampo\w*|apres shampo\w*|masques? capillaires?|soins? (?:des )?cheveux|capillaires?)\b/, 'Capillaire'],
  [/\b(?:gels? douche|savons?|lotions? (?:pour le )?corps|laits? (?:pour le )?corps|cremes? (?:pour le )?corps|deodorants?|body wash|soins? (?:du )?corps)\b/, 'Soin corps'],
  [/\b(?:cremes? (?:de )?(?:visage|jour|nuit)|serums?|soins? (?:du )?visage|nettoyants? visage)\b/, 'Soin visage'],
  [/\b(?:rouges? a levres|fonds? de teint|mascaras?|maquillage|gloss)\b/, 'Maquillage'],
  [/\b(?:lessives?|adoucissants?|nettoyants? menagers?|liquides? vaisselle|produits? d entretien)\b/, 'Lessive et entretien'],
  [/\b(?:bougies?|diffuseurs?|parfums? d interieur)\b/, 'Bougie parfumée'],
  [/\b(?:yaourts?|yogourts?|laits? aromatises?|fromages?|desserts? lactes?|produits? laitiers?|boissons? lactees?)\b/, 'Produit laitier'],
  [/\b(?:boissons?|sodas?|jus|eaux? aromatisees?|the glace|energy drinks?)\b/, 'Boisson'],
  [/\b(?:bonbons?|confiseries?|chocolats?|chewing gums?|gommes?)\b/, 'Confiserie'],
  [/\b(?:chips|snacks?|biscuits? sales?|crackers?|aperitifs?)\b/, 'Snacking'],
]

/** Villes et pays courants → pays de la base de conformité. */
const COUNTRY_RULES: [RegExp, string][] = [
  [/\b(?:dubai|abu dhabi|sharjah|emirats arabes unis|emirats|uae)\b/, 'Émirats arabes unis'],
  [/\b(?:france|paris|lyon|marseille|grasse)\b/, 'France'],
  [/\b(?:allemagne|berlin|munich|hambourg|francfort)\b/, 'Allemagne'],
  [/\b(?:royaume uni|angleterre|londres|manchester|uk)\b/, 'Royaume-Uni'],
  [/\b(?:espagne|madrid|barcelone|valence)\b/, 'Espagne'],
  [/\b(?:italie|milan|rome|turin|naples)\b/, 'Italie'],
  [/\b(?:etats unis|usa|new york|los angeles|chicago|miami|americain\w*)\b/, 'États-Unis'],
  [/\b(?:bresil|sao paulo|rio)\b/, 'Brésil'],
  [/\b(?:mexique|mexico|guadalajara|monterrey)\b/, 'Mexique'],
  [/\b(?:chine|shanghai|pekin|beijing|canton|shenzhen|guangzhou)\b/, 'Chine'],
  [/\b(?:japon|tokyo|osaka|kyoto|yokohama)\b/, 'Japon'],
  [/\b(?:inde|mumbai|bombay|delhi|bangalore|bengaluru)\b/, 'Inde'],
]

// ── 2. Modèle local : ce qui demande de comprendre le texte ───────────────────────────

const STYLE_KEYS = STYLE_AXES.map((a) => a.key) as [StyleAxis, ...StyleAxis[]]
const INTENSITY = { faible: 30, moyenne: 55, forte: 85 } as const
const STYLE_BASELINE = 15

function extractionSchema(categories: string[], countries: string[]) {
  return z.object({
    entreprise: z.string().max(60).nullable(),
    produit: z.string().max(40).nullable(),
    produitEn: z.string().max(40).nullable(),
    categorie: z.enum(categories as [string, ...string[]]).nullable(),
    lieu: z.string().max(40).nullable(),
    paysDuLieu: z.string().max(40).nullable(),
    pays: z.enum(countries as [string, ...string[]]).nullable(),
    style: z
      .array(
        z.object({
          mot: z.string().max(30),
          famille: z.enum(STYLE_KEYS),
          intensite: z.enum(['faible', 'moyenne', 'forte']),
        }),
      )
      .max(6),
  })
}

const system = (categories: string[], countries: string[]) => `Tu aides les commerciaux d'une maison de parfums et d'arômes. On te donne le compte rendu d'un rendez-vous client.
Réponds en JSON, de façon concise. Mets null quand le texte ne permet pas de trancher. N'invente rien.

- entreprise : nom de la société cliente (marque ou entreprise, pas la personne), recopié tel quel.
- produit : le type de produit à développer, en 1 à 3 mots génériques (ex. « lotion corps », « bougie parfumée », « boisson lactée »).
- produitEn : le même type de produit en anglais (ex. « body lotion », « scented candle », « dairy drink »).
- categorie : ${list(categories)}.
- lieu : le pays ou la ville de vente cité dans le texte (1 à 3 mots, recopiés tels quels).
- paysDuLieu : le pays où se trouve ce lieu, en français (ex. Lagos → « Nigeria », Osaka → « Japon »).
- pays : le pays de vente parmi ${list(countries)} ; null s'il n'est pas dans la liste.
- style : familles réellement souhaitées. "mot" = le mot du texte qui l'évoque (1 à 3 mots recopiés), "famille" parmi frais (frais, agrume, menthe, thé), floral (rose, jasmin, fleur, poudré), boise (bois, cèdre, santal), gourmand (vanille, lacté, sucré, gourmand), oriental (chaleureux, épices, cardamome, ambre, oud), "intensite" faible / moyenne / forte. « peu sucré » = gourmand moyenne. Ignore ce que le client refuse (« rien de floral »).`

/** Adjectifs de famille (intensité forte) et notes précises (intensité moyenne), repérés par règles. */
const FAMILY_ADJECTIVES: [RegExp, StyleAxis][] = [
  [/\b(?:frais|fraiche|fraicheur)\b/, 'frais'],
  [/\b(?:floral|florale|floraux)\b/, 'floral'],
  [/\b(?:boise|boisee|boises)\b/, 'boise'],
  [/\b(?:gourmand|gourmande|gourmandise)\b/, 'gourmand'],
  [/\b(?:oriental|orientale|epice|epicee|chaleureux|chaleureuse|ambre|ambree)\b/, 'oriental'],
]

const NOTE_LEXICON: [RegExp, StyleAxis][] = [
  [/\b(?:citron|bergamote|yuzu|pamplemousse|mandarine|orange|agrumes?|menthe|the vert|the blanc|concombre|gingembre|eucalyptus|lavande)\b/, 'frais'],
  [/\b(?:fleur d oranger|neroli|jasmin|rose|tubereuse|iris|fleur de cerisier|cerisier|lys|muguet|pivoine|magnolia|violette|ylang ylang|fleur de tiare|freesia)\b/, 'floral'],
  [/\b(?:cedre|santal|vetiver|patchouli|bois de oud|cachemire|mousse de chene|bouleau)\b/, 'boise'],
  [/\b(?:vanille|caramel|chocolat|pistache|datte|miel|praline|noix de coco|coco|amande|cafe|tonka|lacte|biscuit)\b/, 'gourmand'],
  [/\b(?:oud|cardamome|safran|encens|cannelle|poivre|clou de girofle|musc|benjoin|myrrhe|labdanum)\b/, 'oriental'],
]

const SOFTENER = /\b(?:legerement|leger|legere|une touche|touche de|pointe de|un fond|soupcon)\b[^.]{0,20}$/

const ACCENTS: Record<string, string> = { a: '[aàâä]', e: '[eéèêë]', i: '[iîï]', o: '[oôö]', u: '[uùûü]', c: '[cç]' }

/** Retrouve l'écriture d'origine (accents, apostrophes) d'un mot repéré dans le texte normalisé. */
function original(text: string, word: string) {
  const pattern = [...word].map((ch) => (ch === ' ' ? "[\\s'’-]+" : (ACCENTS[ch] ?? ch))).join('')
  return text.match(new RegExp(pattern, 'i'))?.[0].toLowerCase() ?? word
}

/** Repère les familles et notes écrites noir sur blanc (et non refusées). */
function ruleStyle(haystack: string) {
  const hits: { mot: string; famille: StyleAxis; intensite: keyof typeof INTENSITY; note: boolean }[] = []
  const scan = (rules: [RegExp, StyleAxis][], note: boolean) => {
    for (const [re, famille] of rules) {
      for (const m of haystack.matchAll(new RegExp(re.source, 'g'))) {
        const before = haystack.slice(Math.max(0, m.index - 30), m.index)
        if (NEGATION.test(before)) continue
        const intensite = SOFTENER.test(before) ? 'faible' : note ? 'moyenne' : 'forte'
        hits.push({ mot: m[0], famille, intensite, note })
      }
    }
  }
  scan(FAMILY_ADJECTIVES, false)
  scan(NOTE_LEXICON, true)
  return hits
}

export interface BriefReading {
  /** false si le modèle local était indisponible : seules les règles ont servi. */
  ai: boolean
  filters: FilterValues
  keywords: string[]
  notes: string[]
  company: string | null
  product: string | null
  productEn: string | null
}

const NEGATION = /\b(?:rien de|pas de|pas d|sans|surtout pas|aucun|aucune|eviter|evitez|ni)\s*(?:\S+\s+){0,2}$/

/** Le mot doit figurer dans le texte, et ne pas être précédé d'une négation (« rien de floral »). */
function isAffirmed(word: string | null, haystack: string) {
  if (!word) return false
  const w = normalize(word)
  if (w.length < 3) return false
  const index = haystack.indexOf(w)
  return index >= 0 && !NEGATION.test(haystack.slice(Math.max(0, index - 30), index))
}

/** Pour un lieu (« France, Belgique »), il suffit qu'un des noms cités figure dans le texte. */
const isMentioned = (place: string | null, haystack: string) =>
  Boolean(place) && normalize(place!).split(' ').some((w) => w.length >= 3 && isAffirmed(w, haystack))

/** Noms (français, anglais, adjectifs) par pays de la base, pour vérifier le pays proposé par le modèle. */
const COUNTRY_ALIASES: Record<string, string[]> = {
  'Émirats arabes unis': ['emirats arabes unis', 'emirats', 'eau', 'uae', 'united arab emirates', 'dubai', 'abu dhabi'],
  'États-Unis': ['etats unis', 'usa', 'united states', 'amerique'],
  'Royaume-Uni': ['royaume uni', 'uk', 'united kingdom', 'angleterre', 'grande bretagne'],
  Allemagne: ['allemagne', 'germany'],
  Espagne: ['espagne', 'spain'],
  Italie: ['italie', 'italy'],
  France: ['france'],
  Brésil: ['bresil', 'brazil'],
  Mexique: ['mexique', 'mexico'],
  Chine: ['chine', 'china'],
  Japon: ['japon', 'japan'],
  Inde: ['inde', 'india'],
}

const sameCountry = (pays: string, placeCountry: string | null) => {
  if (!placeCountry) return false
  const p = normalize(placeCountry)
  return (COUNTRY_ALIASES[pays] ?? [normalize(pays)]).some((a) => p === a || p.includes(a))
}

type Extraction = z.infer<ReturnType<typeof extractionSchema>>

/** Nom de l'entreprise par règles (« chez Maison Al Noor », « avec Sakura Home »), quand le modèle est indisponible. */
const COMPANY_RULE =
  /(?:\b(?:[Cc]hez|[Aa]vec|[Cc]lient|[Cc]liente|[Mm]arque|[Ss]oci[ée]t[ée]|[Vv]isite)\b\s*[:—–-]?|[—–])\s+((?!(?:M|Mme|Mlle|Mr|Mrs|Ms|Dr|Madame|Monsieur|Mademoiselle)\b)\p{Lu}[\p{L}’'-]+(?:\s+(?:du|de|des|la|le|d’|l’)?\s*\p{Lu}[\p{L}’'-]+){0,3})/u

function companyByRules(text: string) {
  return text.match(COMPANY_RULE)?.[1]?.trim() ?? null
}

/** Transforme le compte rendu en filtres : règles pour l'explicite, modèle local pour le reste (si disponible). */
export async function readBrief(text: string): Promise<BriefReading> {
  const base = await getBase()
  const haystack = normalize(text)
  let out: Extraction | null = null
  try {
    out = await ollamaJSON({
      schema: extractionSchema(base.categories, base.countries),
      system: system(base.categories, base.countries),
      prompt: text,
    })
  } catch (error) {
    if (!(error instanceof OllamaError)) throw error
    console.error('[read-brief] lecture par règles uniquement :', error.message)
  }

  const filters: FilterValues = {}
  const categorie =
    firstRule(normalize(out?.produit ?? ''), CATEGORY_RULES, base.categories) ??
    firstRule(haystack, CATEGORY_RULES, base.categories) ??
    out?.categorie
  if (categorie) filters.categorie = categorie
  // Pays : règles (villes, pays cités) ; sinon le modèle, seulement si le pays du lieu cité concorde.
  const pays =
    firstRule(haystack, COUNTRY_RULES, base.countries) ??
    (out?.pays && isMentioned(out.lieu, haystack) && sameCountry(out.pays, out.paysDuLieu) ? out.pays : null)
  if (pays) filters.marche = pays

  const budget = parseBudgetText(text)
  if (budget !== null) filters.budget = String(budget)
  const tenue = parseTenueText(text)
  if (tenue !== null) filters.tenue = String(tenue)

  const ruleHits = ruleStyle(haystack)
  const modelHits = (out?.style ?? []).filter((s) => isAffirmed(s.mot, haystack))
  const styleHits = [...ruleHits, ...modelHits]
  if (styleHits.length) {
    const style = Object.fromEntries(STYLE_KEYS.map((k) => [k, STYLE_BASELINE])) as StyleValue
    for (const hit of styleHits) style[hit.famille] = Math.max(style[hit.famille], INTENSITY[hit.intensite])
    filters.style = style
  }

  // Notes précises citées (pour la recherche web et le tableau de bord), puis mots-clés de l'animation.
  const notes = Array.from(
    new Set([
      ...ruleHits.filter((h) => h.note).map((h) => original(text, h.mot)),
      ...modelHits.map((h) => normalize(h.mot)).filter((m) => !FAMILY_ADJECTIVES.some(([re]) => re.test(m))),
    ]),
  ).slice(0, 6)
  const amount = text.match(/\d+(?:[.,]\d+)?\s?€\s?\/\s?kg/i)?.[0]
  const families = Array.from(new Set(ruleHits.filter((h) => !h.note).map((h) => original(text, h.mot))))
  const keywords = Array.from(new Set([...families, ...notes, out?.lieu?.trim(), amount].filter((k): k is string => Boolean(k)))).slice(0, 7)
  const company = out ? (out.entreprise && isAffirmed(out.entreprise, haystack) ? out.entreprise.trim() : null) : companyByRules(text)
  const product = out?.produit && isMentioned(out.produit, haystack) ? out.produit.trim().toLowerCase() : null
  const productEn = product && out?.produitEn && /^[a-z][a-z ,\-']{2,39}$/i.test(out.produitEn.trim()) ? out.produitEn.trim().toLowerCase() : null
  return { ai: out !== null, filters, keywords, notes, company, product, productEn }
}
