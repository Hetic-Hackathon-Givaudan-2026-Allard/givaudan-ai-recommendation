import 'server-only'
import { z } from 'zod'
import { ollamaJSON } from '@/lib/ollama'
import { claimsClientNote } from './claims'
import { EMAIL_LANGUAGES, type EmailLang } from './languages'
import { clientSafeFacts, numbers } from './recommend'

/**
 * Email de suivi au client, dans sa langue, rédigé par le modèle local en deux temps :
 * 1. rédaction en français, contrôlée phrase par phrase (chiffres, liens, notes attribuées au produit) ;
 * 2. traduction fidèle de la version contrôlée, rejetée si les chiffres ou les liens changent.
 * Le modèle ne reçoit que des faits présentables au client (ni coût, ni marge, ni probabilité interne).
 */

export interface EmailInput {
  productId: string
  lang: EmailLang
  text: string
  company: string | null
  pitch: string
  marketArguments: { original: string; url: string }[]
  questions: string[]
  withinBudget: boolean | null
  /** Notes citées par le client : le produit ne doit pas se les voir attribuer sans source. */
  notes: string[]
}

const schema = z.object({ objet: z.string().max(160), corps: z.string().max(4000) })

const SYSTEM = `Tu rédiges, pour un commercial d'une maison de parfums et d'arômes, l'email de suivi envoyé au client après un rendez-vous.
Rédige en français (objet et corps), en vouvoyant. Ton professionnel, direct, 150 à 220 mots.
Structure du corps :
1. Une phrase de remerciement pour l'échange.
2. Le produit proposé (nom et référence), et pourquoi il répond à ce que le client a demandé, en reprenant ses besoins.
3. Si des faits marché sont fournis : 1 ou 2, chacun suivi de sa source entre parenthèses (l'URL exacte fournie).
4. Proposer l'envoi d'un échantillon.
5. Si des questions sont fournies : les poser sous forme de liste à tirets, pour avancer.
6. Formule de fin courte, puis « [Votre nom] ».
Règles strictes : n'utilise QUE les faits fournis et le compte rendu. N'invente aucun chiffre, prix, délai, test, ingrédient, certification ni URL.
La fiche produit ne liste pas d'ingrédients : n'attribue au produit AUCUNE note (fleur, fruit, bois, épice…). Décris-le uniquement par ses dominantes et sa tenue.
Ne mentionne ni prix, ni budget chiffré, ni marge, ni coût, ni probabilité, ni notes chiffrées des axes. N'écris aucun nom d'expéditeur : la dernière ligne est exactement « [Votre nom] ».`

const translationSchema = z.object({ objet: z.string().max(200), corps: z.string().max(6000) })

const translateSystem = (lang: EmailLang) => `Traduis fidèlement cet email professionnel en ${EMAIL_LANGUAGES[lang]}.
Traduis l'objet et le corps. Ne résume pas, n'ajoute rien, garde la mise en page : mêmes paragraphes, mêmes sauts de ligne, mêmes tirets.
Garde à l'identique : les chiffres, les noms propres, les références produit (ex. FIC-162-55), les URL et la ligne « [Votre nom] ».`

const URL_RE = /https?:\/\/[^\s)\]>»"）]+/g

/** Phrases d'une ligne (ponctuation latine, CJK et arabe), sans couper les URL. */
function sentences(line: string) {
  const urls: string[] = []
  const masked = line.replace(URL_RE, (u) => `\u0000${urls.push(u) - 1}\u0000`)
  return masked
    .split(/(?<=[.!?。！？؟])\s*/u)
    .filter((s) => s.length > 0)
    .map((s) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => urls[Number(i)]))
}

export async function writeEmail(input: EmailInput) {
  const fiche = await clientSafeFacts(input.productId)
  if (!fiche) return null

  const facts = {
    produit: fiche,
    dansLeBudget: input.withinBudget,
    argumentaire: input.pitch,
    faitsMarche: input.marketArguments.map((a) => ({ fait: a.original, source: a.url })),
    questions: input.questions,
    client: input.company,
  }
  const out = await ollamaJSON({
    schema,
    system: SYSTEM,
    prompt: `${JSON.stringify(facts)}\n\nCompte rendu du rendez-vous :\n${input.text}`,
    timeoutMs: 120_000,
    numPredict: 1400,
  })

  const allowedNumbers = numbers(JSON.stringify(facts) + input.text)
  const allowedUrls = new Set(input.marketArguments.map((a) => a.url.replace(/[.,;]+$/, '')))
  let dropped = 0
  const keep = (s: string) => {
    const urls = s.match(URL_RE) ?? []
    // Une note du client attribuée au produit, sans source ni formulation « vous souhaitez… » : supprimée.
    const claimsNote = claimsClientNote(s, input.notes, urls.length > 0)
    const ok =
      !claimsNote &&
      [...numbers(s)].every((n) => allowedNumbers.has(n)) &&
      urls.every((u) => allowedUrls.has(u.replace(/[.,;]+$/, '')))
    if (!ok) dropped++
    return ok
  }

  const lines = out.corps
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
  // Signature : toujours « [Votre nom] », jamais un nom inventé.
  if (/^\s*[[［【].{1,30}[\]］】]\s*$/.test(lines.at(-1) ?? '')) lines[lines.length - 1] = '[Votre nom]'
  else lines.push('', '[Votre nom]')

  const body = lines
    .join('\n')
    .split('\n')
    .map((line) => sentences(line).filter(keep).join(' '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const subject = keep(out.objet) ? out.objet.trim() : `${fiche.nom} (${fiche.reference})`

  if (input.lang === 'fr') return { subject, body, frSubject: subject, frBody: body, translated: true, dropped }

  // Traduction de la version contrôlée : refusée si un chiffre ou un lien change.
  /** Un seul « [Votre nom] », en dernière ligne (le traducteur le recopie parfois en fin de paragraphe). */
  const oneSignature = (x: string) => {
    const lines = x.trim().split('\n')
    const last = lines.pop() ?? ''
    const placeholder = /\s*[[［【][^\]］】\n]{1,30}[\]］】]\s*$/
    return [...lines.map((l) => l.replace(placeholder, '')), last].join('\n').trim()
  }
  const urlsOf = (x: string) => [...(x.match(URL_RE) ?? [])].map((u) => u.replace(/[.,;。]+$/, '')).sort().join('|')
  // Les mois s'écrivent en chiffres en japonais, chinois… (« 1月15日 ») : 1 à 12 sont tolérés en plus.
  const sameNumbers = (source: string, translation: string) => {
    const a = numbers(source)
    const b = numbers(translation)
    return [...a].every((n) => b.has(n)) && [...b].every((n) => a.has(n) || /^(?:[1-9]|1[0-2])$/.test(n))
  }
  try {
    const tr = await ollamaJSON({
      schema: translationSchema,
      system: translateSystem(input.lang),
      prompt: JSON.stringify({ objet: subject, corps: body }),
      timeoutMs: 120_000,
      numPredict: 1800,
    })
    const faithful = sameNumbers(body + subject, tr.corps + tr.objet) && urlsOf(tr.corps) === urlsOf(body)
    if (faithful && tr.corps.trim()) {
      return { subject: tr.objet.trim(), body: oneSignature(tr.corps), frSubject: subject, frBody: body, translated: true, dropped }
    }
  } catch {
    // traduction indisponible : on renvoie la version française
  }
  return { subject, body, frSubject: subject, frBody: body, translated: false, dropped }
}
