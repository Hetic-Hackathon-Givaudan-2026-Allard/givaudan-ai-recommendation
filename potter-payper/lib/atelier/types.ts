export type FilterKey = 'categorie' | 'marche' | 'budget' | 'tenue' | 'style'

export type StyleAxis = 'frais' | 'floral' | 'boise' | 'gourmand' | 'oriental'

export type StyleValue = Record<StyleAxis, number>

export type FilterValues = {
  categorie?: string
  /** Pays de vente (liste de la base de conformité). */
  marche?: string
  /** Budget formule en €/kg, saisi en texte (« 45 »). */
  budget?: string
  /** Tenue minimale demandée, en heures (« 8 »). */
  tenue?: string
  /** Profil souhaité, de 0 à 100 par axe (0 à 10 dans la base). */
  style?: StyleValue
}

/** Valeurs proposées dans les filtres, lues dans la base. */
export interface FilterOptions {
  categorie: string[]
  marche: string[]
}

export type BriefInput =
  | { kind: 'file'; name: string; size: number; text?: string; file?: File }
  | { kind: 'text'; text: string }

/** État de la lecture du compte rendu par le modèle local. */
export type ReadingStatus =
  | { state: 'idle' }
  | { state: 'reading' }
  | { state: 'done'; count: number }
  | { state: 'offline'; count: number }
  | { state: 'error'; message: string }

export interface ReadBriefResponse {
  text: string
  filters: FilterValues
  keywords: string[]
  company: string | null
  product: string | null
  productEn: string | null
  /** Notes et mots de style cités par le client (« fleur de cerisier »), recopiés du texte. */
  notes: string[]
  ai: boolean
  warning?: string
}

export interface MarketArgument {
  text: string
  original: string
  title: string
  url: string
}

export interface ContextPoint {
  title: string
  detail: string
  /** Pertinence par rapport au produit (notes citées) : plus c'est haut, plus la phrase parle du produit. */
  relevance?: number
  sources: { title: string; url: string }[]
}

export interface MarketContext {
  points: ContextPoint[]
  queries: string[]
  scope: 'market' | 'market+client'
}

export type Phase = 'input' | 'loading' | 'result' | 'error'

export type ErrorKind = 'unreadable' | 'no-result'

export type ReasonIcon = 'target' | 'globe' | 'trending' | 'flask' | 'leaf' | 'award'

export interface Reason {
  icon: ReasonIcon
  title: string
  detail: string
}

export interface Alternative {
  id?: string
  name: string
  reference: string
  score: number
  note: string
}

/** Faits du produit recommandé, réutilisés par l'email et la demande d'échantillon. */
export interface ProductFacts {
  categorie: string
  division: string
  profil: StyleValue
  prix: number
  cout: number
  tenue: number | null
  dispo: string
  pays: string | null
  budget: number | null
  conformite: { statut: string; remarque: string | null } | null
  historique: { n: number; won: number }
}

export interface ModelSummary {
  trainedOn: number
  realOutcomes: number
  auc: number
}

export interface Recommendation {
  /** Identifiant du produit dans le catalogue. */
  id?: string
  /** Identifiant de la demande enregistrée (suivi de l'affaire). */
  demandId?: number
  facts?: ProductFacts
  model?: ModelSummary
  /** Argumentaire : modèle de base, ou rédigé par l'IA locale. */
  pitchSource?: 'template' | 'model'
  name: string
  reference: string
  tagline: string
  score: number
  tags: string[]
  reasons: Reason[]
  pitch: string
  objection: string
  answer: string
  alternatives: Alternative[]
}

export type DealStatus = 'propose' | 'echantillon' | 'gagne' | 'perdu'

export const DEAL_STATUS_LABEL: Record<DealStatus, string> = {
  propose: 'Proposé',
  echantillon: 'Échantillon envoyé',
  gagne: 'Gagné',
  perdu: 'Perdu',
}

export const LOSS_REASONS = ['Profil olfactif', 'Prix', 'Concurrent', 'Délai', 'Conformité', 'Projet annulé'] as const
