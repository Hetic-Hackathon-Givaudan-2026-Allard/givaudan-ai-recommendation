import 'server-only'
import { z } from 'zod'
import { getBase, distance, segmentKey, AXES, type Base, type Product } from '@/lib/base/store'
import { getModel, predict, type Features } from '@/lib/base/win-model'
import { getRealOutcomes } from '@/lib/history'
import { ollamaJSON } from '@/lib/ollama'
import { parseBudgetText, parseTenueText } from './amounts'
import { dropNoteClaims } from './claims'
import { STYLE_AXES, formatNumber, parseBudget } from './filters'
import type {
  Alternative,
  FilterValues,
  MarketArgument,
  ProductFacts,
  Reason,
  Recommendation,
  StyleAxis,
  StyleValue,
} from './types'

/**
 * Moteur de recommandation : pour chaque produit de la catégorie, la probabilité de gagner le projet,
 * calculée par un modèle entraîné sur les projets passés (distance sensorielle, prix / budget, conformité pays).
 * Les produits en rupture ou interdits dans le pays sont écartés.
 */

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')

const AXIS_LABEL = Object.fromEntries(STYLE_AXES.map((a) => [a.key, a.label])) as Record<StyleAxis, string>

/** Mots du texte qui évoquent chaque axe, quand le profil n'a pas été saisi. */
const FAMILY_WORDS: Record<StyleAxis, string[]> = {
  frais: ['frais', 'fraiche', 'fraicheur', 'agrume', 'citron', 'menthe', 'propre', 'yuzu', 'the vert', 'the blanc'],
  floral: ['floral', 'fleur', 'rose', 'jasmin', 'poudre', 'cerisier', 'iris', 'neroli'],
  boise: ['bois', 'boise', 'cedre', 'santal', 'vetiver', 'patchouli'],
  gourmand: ['gourmand', 'vanille', 'lacte', 'caramel', 'pistache', 'sucre', 'datte', 'chocolat'],
  oriental: ['oriental', 'orientale', 'epice', 'cardamome', 'ambre', 'oud', 'chaleureux', 'encens', 'safran'],
}

/** « au Japon », « aux États-Unis », « en France ». */
export function inCountry(pays: string) {
  if (/^(?:États-Unis|Émirats)/.test(pays)) return `aux ${pays}`
  if (/^(?:Japon|Brésil|Mexique|Royaume-Uni|Canada|Maroc|Portugal|Vietnam)$/.test(pays)) return `au ${pays}`
  return `en ${pays}`
}

const pct = (x: number) => `${Math.round(x * 100)} %`
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

interface Need {
  categorie?: string
  pays?: string
  budget: number | null
  /** Profil cible, de 0 à 10. */
  style: Record<StyleAxis, number> | null
  styleFromText: boolean
  /** Tenue minimale demandée, en heures (« tenue d'au moins 8 heures »). */
  tenueMin: number | null
}

/**
 * Les filtres font foi : c'est ce que le commercial voit et corrige.
 * Le texte ne sert qu'en secours, quand aucun filtre n'a pu être lu (lecture du compte rendu en échec).
 */
function readNeeds(filters: FilterValues, text: string): Need {
  const fromText = Object.keys(filters).length === 0
  const budget = parseBudget(filters.budget) ?? (fromText ? parseBudgetText(text) : null)
  const tenueMin = parseBudget(filters.tenue) ?? (fromText ? parseTenueText(text) : null)

  let style = filters.style ? (Object.fromEntries(AXES.map((a) => [a, filters.style![a] / 10])) as Record<StyleAxis, number>) : null
  let styleFromText = false
  if (!style && fromText) {
    const t = normalize(text)
    const hits = AXES.map((a) => FAMILY_WORDS[a].filter((w) => t.includes(w)).length)
    if (hits.some((h) => h > 0)) {
      style = Object.fromEntries(AXES.map((a, i) => [a, Math.min(9, 1.5 + hits[i] * 3)])) as Record<StyleAxis, number>
      styleFromText = true
    }
  }
  return { categorie: filters.categorie, pays: filters.marche, budget, style, styleFromText, tenueMin }
}

/** Prix maximal accepté, en multiple du budget client. */
const MAX_OVER_BUDGET = 1.3

const isCompliant = (statut: string | undefined) => statut !== 'Restreint'

interface Scored {
  product: Product
  prob: number
  features: Features
  /** Statut de conformité dans le pays demandé. */
  statut?: string
}

function topAxes(profil: Record<StyleAxis, number>, n = 2) {
  return [...AXES].sort((a, b) => profil[b] - profil[a]).slice(0, n)
}

function profileText(profil: Record<StyleAxis, number>) {
  return AXES.map((a) => `${AXIS_LABEL[a]} ${formatNumber(profil[a])}`).join(' · ')
}

function buildReasons(s: Scored, need: Need, base: Base, excluded: { rupture: number; restreint: number; tenue: number; budget: number }, tenueUnmet: boolean, cheapest: number | null): Reason[] {
  const p = s.product
  const reasons: Reason[] = []

  // 1. Profil sensoriel
  if (need.style && s.features.distance !== null) {
    const gaps = AXES.map((a) => ({ a, d: p.profil[a] - need.style![a] })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d))
    const main = gaps[0]
    const gap =
      Math.abs(main.d) >= 1.5
        ? ` Écart principal : ${main.d > 0 ? 'plus' : 'moins'} ${AXIS_LABEL[main.a].toLowerCase()} que demandé (${main.d > 0 ? '+' : '−'}${formatNumber(Math.abs(main.d))}).`
        : ' Aucun écart notable sur les 5 axes.'
    reasons.push({
      icon: 'target',
      title: 'Profil le plus proche du brief',
      detail: `Distance sensorielle ${formatNumber(s.features.distance)} (0 = identique).${gap} Produit : ${profileText(p.profil)}.${
        need.styleFromText ? ' Profil cible déduit des mots du compte rendu : ajoutez le filtre Profil pour affiner.' : ''
      }`,
    })
  } else {
    reasons.push({
      icon: 'target',
      title: 'Profil non précisé',
      detail: `Le compte rendu ne décrit pas le profil recherché : classement sur le prix et la conformité uniquement. Produit : ${profileText(p.profil)}.`,
    })
  }

  if (need.tenueMin !== null) {
    const ok = (p.tenue ?? 0) >= need.tenueMin
    reasons[0].detail += ok
      ? ` Tenue ${formatNumber(p.tenue!)} h pour ${need.tenueMin} h demandées${excluded.tenue ? ` (${excluded.tenue} produit${excluded.tenue > 1 ? 's' : ''} écarté${excluded.tenue > 1 ? 's' : ''} car moins tenace${excluded.tenue > 1 ? 's' : ''})` : ''}.`
      : ` Attention : aucun produit de la catégorie n’atteint ${need.tenueMin} h de tenue (${formatNumber(p.tenue ?? 0)} h ici).`
    if (!ok && tenueUnmet) reasons[0].title = 'Profil proche, tenue insuffisante'
  }

  if (!need.categorie) {
    reasons[0].detail += ' Catégorie non précisée : le produit peut venir de n’importe quelle division (parfum, cosmétique, alimentaire).'
  }

  // 2. Prix
  const margin = p.prix > 0 ? (p.prix - p.cout) / p.prix : 0
  if (need.budget !== null) {
    const r = p.prix / need.budget
    reasons.push({
      icon: 'trending',
      title: cheapest !== null ? 'Aucun produit dans le budget' : r <= 1 ? 'Dans le budget' : 'Au-dessus du budget',
      detail: `${formatNumber(p.prix)} €/kg pour un budget de ${formatNumber(need.budget)} €/kg (${
        r <= 1 ? `${pct(1 - r)} sous le budget` : `+${pct(r - 1)}, à négocier`
      }). Marge ${pct(margin)}.${
        cheapest !== null
          ? ` Le produit le moins cher ${need.categorie ? `en ${need.categorie.toLowerCase()} ` : ''}est à ${formatNumber(cheapest)} €/kg : à signaler à la R&D, ou revoir le budget avec le client.`
          : ''
      }`,
    })
  } else {
    reasons.push({
      icon: 'trending',
      title: 'Budget non précisé',
      detail: `Prix ${formatNumber(p.prix)} €/kg, marge ${pct(margin)}. Demandez le budget formule au client.`,
    })
  }

  // 3. Conformité
  const excl = [
    excluded.restreint ? `${excluded.restreint} produit${excluded.restreint > 1 ? 's' : ''} restreint${excluded.restreint > 1 ? 's' : ''} dans ce pays` : null,
    excluded.rupture ? `${excluded.rupture} en rupture` : null,
    excluded.budget ? `${excluded.budget} à plus de 30 % au-dessus du budget` : null,
  ].filter(Boolean)

  const exclText = excl.length ? ` Écartés : ${excl.join(', ')}.` : ''
  if (need.pays) {
    const c = base.compliance(p.id, need.pays)
    reasons.push({
      icon: 'globe',
      title: c?.statut === 'Autorisé' ? `Autorisé ${inCountry(need.pays)}` : `À vérifier ${inCountry(need.pays)}`,
      detail: `${c ? `Statut : ${c.statut.toLowerCase()}${c.remarque ? ` (${c.remarque.toLowerCase()})` : ''}` : 'Pays absent de la base de conformité'}. À faire valider par l’équipe réglementaire.${exclText}`,
    })
  } else {
    reasons.push({
      icon: 'globe',
      title: 'Pays non précisé',
      detail: `Conformité non vérifiée : demandez le pays de vente au client.${exclText}`,
    })
  }

  // 4. Historique
  const ps = base.productStats.get(p.id)
  const seg = need.pays ? base.segmentStats.get(segmentKey(p.categorie, need.pays)) : undefined
  const parts = [
    ps?.n ? `Proposé ${ps.n} fois dans les projets passés, gagné ${ps.won} fois (${pct(ps.won / ps.n)}).` : 'Jamais proposé dans les projets passés.',
    seg?.n ? `${p.categorie} ${inCountry(need.pays!)} : ${pct(seg.won / seg.n)} de projets gagnés sur ${seg.n}.` : null,
  ].filter(Boolean)
  reasons.push({ icon: 'award', title: 'Historique', detail: parts.join(' ') })

  return reasons
}

function altNote(alt: Scored, top: Scored, need: Need) {
  const notes: string[] = []
  const deltas = AXES.map((a) => ({ a, d: alt.product.profil[a] - top.product.profil[a] })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d))
  if (Math.abs(deltas[0].d) >= 2) notes.push(`${deltas[0].d > 0 ? 'plus' : 'moins'} ${AXIS_LABEL[deltas[0].a].toLowerCase()}`)
  if (alt.product.prix <= top.product.prix * 0.9) notes.push(`moins cher (${formatNumber(alt.product.prix)} €/kg)`)
  else if (alt.product.prix >= top.product.prix * 1.1) notes.push(`plus cher (${formatNumber(alt.product.prix)} €/kg)`)
  if (alt.product.dispo !== 'En stock') notes.push(alt.product.dispo.toLowerCase())
  if (alt.statut && alt.statut !== 'Autorisé') notes.push('conformité à vérifier')
  if (!notes.length) notes.push(profileShort(alt.product.profil).toLowerCase())
  return capitalize(notes.join(', '))
}

function profileShort(profil: Record<StyleAxis, number>) {
  return topAxes(profil)
    .map((a) => AXIS_LABEL[a])
    .join(' · ')
}

function templatePitch(p: Product, need: Need, prob: number) {
  const wanted = need.style ? topAxes(need.style).map((a) => AXIS_LABEL[a].toLowerCase()) : []
  const overBudget = need.budget !== null && p.prix > need.budget
  return {
    pitch: `« Vous cherchez ${wanted.length ? `un profil ${wanted.join(' et ')}` : 'une signature qui colle à votre projet'}. ${p.nom} est ${topAxes(p.profil).map((a) => AXIS_LABEL[a].toLowerCase()).join(' et ')}${
      p.tenue ? `, avec une tenue de ${formatNumber(p.tenue)} heures` : ''
    }${need.budget !== null && !overBudget ? ', et il entre dans votre budget' : ''}. »`,
    objection: overBudget ? '« C’est au-dessus de notre budget. »' : '« Comment être sûrs que ça plaira à nos consommateurs ? »',
    answer: overBudget
      ? `Le produit est à ${formatNumber(p.prix)} €/kg : proposez une remise sur volume ou un dosage réduit, ou présentez l’alternative moins chère.`
      : `Proposez d’envoyer un échantillon pour un test à l’aveugle face à leur référence actuelle.${prob >= 0.6 ? ' Les projets comparables sont majoritairement gagnés.' : ''}`,
  }
}

/** Ce que le client a demandé, résumé sans texte ni nom : sert à l'historique des demandes. */
export interface DemandSignals {
  notes: string[]
  budget: number | null
  style: StyleValue | null
  /** Variables du modèle pour le produit recommandé (pour réentraîner avec l'issue réelle). */
  features: Features | null
}

export type RecommendOutcome =
  | { ok: true; result: Recommendation; signals: DemandSignals }
  | { ok: false; kind: 'no-result'; signals: DemandSignals }

export async function recommend(filters: FilterValues, text: string, notes: string[] = []): Promise<RecommendOutcome> {
  const base = await getBase()
  const need = readNeeds(filters, text)
  const signals: DemandSignals = {
    notes,
    budget: need.budget,
    style: need.style ? (Object.fromEntries(AXES.map((a) => [a, Math.round(need.style![a] * 10)])) as StyleValue) : null,
    features: null,
  }

  const inCategory = base.products.filter((p) => !need.categorie || p.categorie === need.categorie)
  const excluded = { rupture: 0, restreint: 0, tenue: 0, budget: 0 }
  let pool = inCategory.filter((p) => {
    if (need.pays && !isCompliant(base.compliance(p.id, need.pays)?.statut)) {
      excluded.restreint++
      return false
    }
    if (p.dispo === 'Rupture') {
      excluded.rupture++
      return false
    }
    return true
  })
  if (!pool.length) return { ok: false, kind: 'no-result', signals }

  // Tenue demandée : critère éliminatoire, sauf si aucun produit ne l'atteint (on le signale alors).
  let tenueUnmet = false
  if (need.tenueMin !== null) {
    const lasting = pool.filter((p) => (p.tenue ?? 0) >= need.tenueMin!)
    if (lasting.length) {
      excluded.tenue = pool.length - lasting.length
      pool = lasting
    } else tenueUnmet = true
  }

  // Au-delà de +30 % du budget, le produit sort de ce qui a déjà été proposé : écarté s'il reste d'autres choix.
  let cheapest: number | null = null
  if (need.budget !== null) {
    const affordable = pool.filter((p) => p.prix <= need.budget! * MAX_OVER_BUDGET)
    if (affordable.length) {
      excluded.budget = pool.length - affordable.length
      pool = affordable
    } else cheapest = Math.min(...pool.map((p) => p.prix))
  }

  const model = getModel(base, getRealOutcomes())
  const ranked: Scored[] = pool
    .map((p) => {
      const statut = need.pays ? base.compliance(p.id, need.pays)?.statut : undefined
      const features: Features = {
        distance: need.style ? Math.round(distance(need.style, p.profil) * 100) / 100 : null,
        ratio: need.budget ? p.prix / need.budget : null,
        conforme: need.pays ? isCompliant(statut) : null,
      }
      return { product: p, features, statut, prob: predict(model, features) }
    })
    .sort((a, b) => b.prob - a.prob || Number(b.product.dispo === 'En stock') - Number(a.product.dispo === 'En stock'))

  const best = ranked[0]
  const p = best.product
  signals.features = best.features
  const alternatives: Alternative[] = ranked.slice(1, 3).map((s) => ({
    id: s.product.id,
    name: s.product.nom,
    reference: s.product.reference,
    score: Math.round(s.prob * 100),
    note: altNote(s, best, need),
  }))

  const division = base.divisionOf.get(p.categorie) ?? p.division
  const compliance = need.pays ? base.compliance(p.id, need.pays) : null
  const stats = base.productStats.get(p.id) ?? { n: 0, won: 0 }
  const facts: ProductFacts = {
    categorie: p.categorie,
    division,
    profil: Object.fromEntries(AXES.map((a) => [a, p.profil[a]])) as StyleValue,
    prix: p.prix,
    cout: p.cout,
    tenue: p.tenue,
    dispo: p.dispo,
    pays: need.pays ?? null,
    budget: need.budget,
    conformite: compliance,
    historique: stats,
  }
  const { pitch, objection, answer } = templatePitch(p, need, best.prob)

  return {
    ok: true,
    result: {
      id: p.id,
      name: p.nom,
      reference: p.reference,
      tagline: [profileShort(p.profil), p.tenue ? `tenue ${formatNumber(p.tenue)} h` : null, p.dispo].filter(Boolean).join(' · '),
      score: Math.round(best.prob * 100),
      tags: [p.categorie, division, need.pays].filter((t): t is string => Boolean(t)),
      reasons: buildReasons(best, need, base, excluded, tenueUnmet, cheapest),
      pitch,
      objection,
      answer,
      pitchSource: 'template',
      alternatives,
      facts,
      model: { trainedOn: model.info.trainedOn, realOutcomes: model.info.realOutcomes, auc: model.info.auc },
    },
    signals,
  }
}

/** Fiche produit « présentable au client » : ni coût, ni marge, ni probabilité interne. */
export async function clientSafeFacts(productId: string) {
  const base = await getBase()
  const p = base.byId.get(productId)
  if (!p) return null
  return {
    nom: p.nom,
    reference: p.reference,
    categorie: p.categorie,
    // Pas de notes chiffrées des axes : ce sont des données internes, elles n'ont pas à sortir.
    dominantes: profileShort(p.profil),
    discrets: [...AXES].sort((a, b) => p.profil[a] - p.profil[b]).slice(0, 2).map((a) => AXIS_LABEL[a]).join(' · '),
    tenueHeures: p.tenue,
    disponibilite: p.dispo,
  }
}

// ── Argumentaire rédigé par le modèle local, à partir de la fiche uniquement ──────────

const pitchSchema = z.object({
  pitch: z.string().max(700),
  objection: z.string().max(200),
  reponse: z.string().max(500),
})

const PITCH_SYSTEM = `Tu écris pour un commercial d'une maison de parfums et d'arômes, qui va rappeler son client.
On te donne la fiche du produit recommandé (dominantes = ce qui ressort le plus, discrets = ce qui ressort le moins), les raisons du choix, et le compte rendu du rendez-vous.
Rédige en français :
- "pitch" : 2 à 3 phrases à dire au client, entre guillemets « », qui reprennent ses mots et ses besoins.
- "objection" : l'objection la plus probable du client, entre guillemets « ».
- "reponse" : 1 à 2 phrases pour y répondre, concrètes.
Règles strictes : n'utilise QUE les faits de la fiche et du compte rendu. N'invente aucun chiffre, test, ingrédient ou certification.
Ne cite ni la marge, ni le coût, ni des notes chiffrées. N'affirme jamais que le produit a été créé, modifié ou ajusté pour ce client : c'est un produit existant du catalogue.
Pas de formule de politesse, pas de superlatifs creux.`

export interface WebSource {
  quote: string
  title: string
  url: string
}

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export const numbers = (s: string) => new Set(Array.from(s.matchAll(/\d+(?:[.,]\d+)?/g), (m) => m[0].replace(',', '.')))

const FRENCH_HINT = /\b(?:le|la|les|des|une|est|sont|pour|avec|dans|qui|du|au)\b/gi
const isFrench = (s: string) => (s.match(FRENCH_HINT)?.length ?? 0) >= 3

const sameNumbers = (a: string, b: string) => [...numbers(a)].sort().join('|') === [...numbers(b)].sort().join('|')

/** Traduit UNE phrase, sans rien ajouter ; rejetée si les chiffres changent. */
async function translateQuote(quote: string): Promise<string | null> {
  if (isFrench(quote)) return quote
  try {
    const { fr } = await ollamaJSON({
      schema: z.object({ fr: z.string().max(600) }),
      system:
        'Traduis fidèlement cette phrase en français. Ne résume pas, n’ajoute rien, garde tous les chiffres, noms et unités. Réponds en JSON {"fr": "..."}.',
      prompt: quote,
      timeoutMs: 30_000,
    })
    const out = fr.trim()
    return out && sameNumbers(quote, out) ? out : null
  } catch {
    return null
  }
}

type SourceIn = WebSource & { theme?: string; relevance?: number }

/**
 * Les 2 sources web les plus utiles pour la vente, traduites.
 * Priorité aux phrases qui citent les notes demandées ; jamais la réglementation (ce n'est pas un argument de vente).
 */
/** Un appui doit parler du marché (tendance, ventes, consommateurs, chiffre…), pas décrire un produit en boutique. */
const MARKET_SIGNAL =
  /\b(?:trend\w*|tendance\w*|growth|grow\w*|croissance|consumer\w*|consommat\w*|shopper\w*|demand|demande|popular\w*|populaire\w*|market\w*|marche|launch\w*|lance\w*|sales|ventes?|survey|etude|sondage|search\w*|recherche\w*|preference\w*|rising|hausse|percent|share|part de)\b|\d+\s?%/

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')

async function marketArguments(sources: SourceIn[]): Promise<MarketArgument[]> {
  const useful = sources
    .filter((s) => s.theme !== 'Réglementation' && MARKET_SIGNAL.test(plain(s.quote)))
    .map((s, i) => ({ s, rank: (s.relevance ?? 0) * 10 - i }))
    .sort((a, b) => b.rank - a.rank)
  const withProduct = useful.filter((x) => (x.s.relevance ?? 0) > 0)
  const pool = withProduct.length ? withProduct : useful
  const picked: SourceIn[] = []
  const seenSites = new Set<string>()
  for (const { s } of pool) {
    if (picked.length >= 2) break
    if (seenSites.has(siteOf(s.url))) continue
    picked.push(s)
    seenSites.add(siteOf(s.url))
  }
  const translated = await Promise.all(picked.map((s) => translateQuote(s.quote)))
  return picked.flatMap((s, i) => {
    const text = translated[i]
    return text ? [{ text, original: s.quote, title: s.title, url: s.url }] : []
  })
}

/**
 * Argumentaire : rédigé par le modèle à partir de la fiche et du compte rendu uniquement (null si un chiffre est inventé).
 * Les sources web ne sont pas reformulées par le modèle : elles sont jointes à part, traduites phrase à phrase.
 */
export async function writePitch(productId: string, reasons: Reason[], text: string, sources: SourceIn[] = [], notes: string[] = []) {
  const fiche = await clientSafeFacts(productId)
  if (!fiche) return null
  // Les raisons contiennent la marge : elles ne sont pas transmises telles quelles.
  const safeReasons = reasons
    .filter((r) => r.icon !== 'award') // historique interne (taux de gain)
    .map(
      (r) =>
        `${r.title} : ${r.detail
          .replace(/\s*Marge [^.]*\./g, '')
          .replace(/\s*Produit : [^.]*\./g, '')
          .replace(/Distance sensorielle [^.]*\.\s*/g, '')
          .replace(/\s*Écart principal : [^.]*\./g, '')}`,
    )
  const facts = JSON.stringify({ fiche, raisons: safeReasons }) + text

  const [out, args] = await Promise.all([
    ollamaJSON({
      schema: pitchSchema,
      system: PITCH_SYSTEM,
      prompt: JSON.stringify({ fiche, raisons: safeReasons, compteRendu: text }),
      timeoutMs: 90_000,
    }),
    marketArguments(sources),
  ])

  const allowed = numbers(facts)
  const pitch = dropNoteClaims(out.pitch.trim(), notes)
  const answer = dropNoteClaims(out.reponse.trim(), notes)
  // Rejeté si un chiffre est inventé, ou s'il ne reste rien après le retrait des affirmations non fondées.
  const pitchOk =
    [...numbers(`${out.pitch} ${out.objection} ${out.reponse}`)].every((n) => allowed.has(n)) &&
    pitch.text.length > 20 &&
    answer.text.length > 20

  return {
    ...(pitchOk ? { pitch: pitch.text, objection: out.objection.trim(), answer: answer.text } : {}),
    marketArguments: args,
  }
}
