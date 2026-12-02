import 'server-only'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { PastProject } from './base/store'
import type { DemandSignals } from './atelier/recommend'
import { STYLE_AXES } from './atelier/filters'
import type { ContextPoint, DealStatus, FilterValues, Recommendation, StyleValue } from './atelier/types'

/**
 * Historique local (SQLite, data/historique.db) :
 * - les demandes clients et le suivi de chaque affaire (proposé → échantillon → gagné / perdu) ;
 * - les résultats de la veille tendances.
 * On n'enregistre que des critères anonymes : ni texte du compte rendu, ni nom de client.
 */

const DB_PATH = path.join(/*turbopackIgnore: true*/ process.env.POTTER_DATA_DIR ?? path.join(process.cwd(), 'data'), 'historique.db')
/** Seuil sous lequel la meilleure réponse du catalogue est jugée insuffisante. */
export const GAP_THRESHOLD = 60

const DEMAND_COLUMNS: Record<string, string> = {
  categorie: 'TEXT',
  marche: 'TEXT',
  produit_demande: 'TEXT',
  budget: 'REAL',
  notes: "TEXT NOT NULL DEFAULT '[]'",
  style: 'TEXT',
  produit_id: 'TEXT',
  produit_nom: 'TEXT',
  score: 'INTEGER',
  distance: 'REAL',
  ratio_prix: 'REAL',
  conforme: 'INTEGER',
  statut: "TEXT NOT NULL DEFAULT 'propose'",
  motif: 'TEXT',
  maj_le: 'TEXT',
}

let db: DatabaseSync | null = null

function open() {
  if (db) return db
  mkdirSync(path.dirname(DB_PATH), { recursive: true })
  db = new DatabaseSync(DB_PATH)
  db.exec(`
    CREATE TABLE IF NOT EXISTS demandes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empreinte TEXT NOT NULL UNIQUE,
      cree_le TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS veille (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cree_le TEXT NOT NULL DEFAULT (datetime('now')),
      sujet TEXT NOT NULL,
      categorie TEXT, marche TEXT,
      notes TEXT NOT NULL DEFAULT '[]',
      points TEXT NOT NULL DEFAULT '[]',
      requetes TEXT NOT NULL DEFAULT '[]',
      erreur TEXT
    );
  `)
  // Migration douce : on ajoute les colonnes manquantes d'une base plus ancienne.
  const existing = new Set((db.prepare('PRAGMA table_info(demandes)').all() as { name: string }[]).map((c) => c.name))
  for (const [name, type] of Object.entries(DEMAND_COLUMNS)) {
    if (!existing.has(name)) db.exec(`ALTER TABLE demandes ADD COLUMN ${name} ${type}`)
  }
  db.exec('CREATE INDEX IF NOT EXISTS demandes_date ON demandes (cree_le)')
  return db
}

export interface DemandRecord {
  text: string
  filters: FilterValues
  productType: string | null
  signals: DemandSignals
  result: Recommendation | null
}

/**
 * Enregistre une demande et renvoie son identifiant.
 * Un même compte rendu relancé (filtres corrigés, par exemple) met à jour la même affaire, sans toucher à son statut.
 */
export function recordDemand({ text, filters, productType, signals, result }: DemandRecord): number {
  const empreinte = createHash('sha256').update(text.trim()).digest('hex')
  const f = signals.features
  const d = open()
  d.prepare(
    `INSERT INTO demandes
      (empreinte, categorie, marche, produit_demande, budget, notes, style, produit_id, produit_nom, score, distance, ratio_prix, conforme)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(empreinte) DO UPDATE SET
       categorie = excluded.categorie, marche = excluded.marche, produit_demande = excluded.produit_demande,
       budget = excluded.budget, notes = excluded.notes, style = excluded.style,
       produit_id = excluded.produit_id, produit_nom = excluded.produit_nom, score = excluded.score,
       distance = excluded.distance, ratio_prix = excluded.ratio_prix, conforme = excluded.conforme`,
  ).run(
    empreinte,
    filters.categorie ?? null,
    filters.marche ?? null,
    productType,
    signals.budget,
    JSON.stringify(signals.notes),
    signals.style ? JSON.stringify(signals.style) : null,
    result?.id ?? null,
    result?.name ?? null,
    result?.score ?? null,
    f?.distance ?? null,
    f?.ratio ?? null,
    f?.conforme === null || f?.conforme === undefined ? null : Number(f.conforme),
  )
  const row = d.prepare('SELECT id FROM demandes WHERE empreinte = ?').get(empreinte) as { id: number }
  return row.id
}

export function updateDeal(id: number, statut: DealStatus, motif: string | null) {
  const res = open()
    .prepare(`UPDATE demandes SET statut = ?, motif = ?, maj_le = datetime('now') WHERE id = ?`)
    .run(statut, statut === 'perdu' ? motif : null, id)
  return res.changes > 0
}

/** Issues réelles saisies par les commerciaux, utilisables pour réentraîner le modèle. */
export function getRealOutcomes(): PastProject[] {
  const rows = open()
    .prepare(
      `SELECT distance, ratio_prix, conforme, statut FROM demandes
       WHERE statut IN ('gagne', 'perdu') AND distance IS NOT NULL AND ratio_prix IS NOT NULL AND conforme IS NOT NULL`,
    )
    .all() as { distance: number; ratio_prix: number; conforme: number; statut: string }[]
  return rows.map((r) => ({ distance: r.distance, ratio: r.ratio_prix, conforme: r.conforme === 1, won: r.statut === 'gagne' }))
}

interface Row {
  id: number
  cree_le: string
  categorie: string | null
  marche: string | null
  produit_demande: string | null
  budget: number | null
  notes: string
  style: string | null
  produit_nom: string | null
  score: number | null
  statut: DealStatus
  motif: string | null
}

export interface Count {
  label: string
  count: number
}

export interface Gap {
  categorie: string
  marche: string
  count: number
  bestScore: number | null
  products: string[]
  notes: Count[]
  profils: Count[]
  last: string
}

export interface Deal {
  id: number
  date: string
  categorie: string
  marche: string
  produit: string
  score: number | null
  statut: DealStatus
  motif: string | null
}

export interface Insights {
  days: number
  total: number
  avgScore: number | null
  gapCount: number
  byCategorie: Count[]
  byMarche: Count[]
  topNotes: Count[]
  topProfils: Count[]
  gaps: Gap[]
  deals: Deal[]
  pipeline: Record<DealStatus, number>
  winRate: number | null
}

function tally(values: string[], limit = 8): Count[] {
  const map = new Map<string, number>()
  for (const v of values) map.set(v, (map.get(v) ?? 0) + 1)
  return [...map.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit)
}

/** Axes dominants d'un profil demandé (≥ 60/100). */
function dominantAxes(style: string | null) {
  if (!style) return []
  const s = JSON.parse(style) as StyleValue
  return STYLE_AXES.filter((a) => (s[a.key] ?? 0) >= 60).map((a) => a.label)
}

export function getInsights(days = 90): Insights {
  const rows = open()
    .prepare(`SELECT * FROM demandes WHERE cree_le >= datetime('now', ?) ORDER BY cree_le DESC, id DESC`)
    .all(`-${days} days`) as unknown as Row[]

  const parse = (json: string) => JSON.parse(json) as string[]
  const scored = rows.filter((r) => r.score !== null)
  const gapRows = rows.filter((r) => r.score === null || r.score < GAP_THRESHOLD)

  const groups = new Map<string, Row[]>()
  for (const r of gapRows) {
    const key = `${r.categorie ?? 'Catégorie non précisée'}|${r.marche ?? 'Tous pays'}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const gaps: Gap[] = [...groups.entries()]
    .map(([key, list]) => {
      const [categorie, marche] = key.split('|')
      const scores = list.map((r) => r.score).filter((s): s is number => s !== null)
      return {
        categorie,
        marche,
        count: list.length,
        bestScore: scores.length ? Math.max(...scores) : null,
        products: tally(list.map((r) => r.produit_demande).filter((p): p is string => Boolean(p)), 3).map((c) => c.label),
        notes: tally(list.flatMap((r) => parse(r.notes)), 4),
        profils: tally(list.flatMap((r) => dominantAxes(r.style)), 3),
        last: list[0].cree_le,
      }
    })
    .sort((a, b) => b.count - a.count)

  const pipeline: Record<DealStatus, number> = { propose: 0, echantillon: 0, gagne: 0, perdu: 0 }
  for (const r of rows) pipeline[r.statut] = (pipeline[r.statut] ?? 0) + 1
  const closed = pipeline.gagne + pipeline.perdu

  return {
    days,
    total: rows.length,
    avgScore: scored.length ? Math.round(scored.reduce((s, r) => s + r.score!, 0) / scored.length) : null,
    gapCount: gapRows.length,
    byCategorie: tally(rows.map((r) => r.categorie ?? 'Non précisée')),
    byMarche: tally(rows.map((r) => r.marche ?? 'Non précisé')),
    topNotes: tally(rows.flatMap((r) => parse(r.notes)), 10),
    topProfils: tally(rows.flatMap((r) => dominantAxes(r.style)), 5),
    gaps,
    deals: rows.slice(0, 15).map((r) => ({
      id: r.id,
      date: r.cree_le,
      categorie: r.categorie ?? '—',
      marche: r.marche ?? '—',
      produit: r.produit_nom ?? 'Aucun produit',
      score: r.score,
      statut: r.statut,
      motif: r.motif,
    })),
    pipeline,
    winRate: closed ? pipeline.gagne / closed : null,
  }
}

// ── Veille tendances ─────────────────────────────────────────────────────────────────

export interface TrendSubject {
  sujet: string
  categorie: string | null
  marche: string | null
  notes: string[]
}

export interface TrendEntry extends TrendSubject {
  date: string
  points: ContextPoint[]
  queries: string[]
  error: string | null
}

/** Sujets à surveiller : les couples catégorie × pays les plus demandés, avec leurs notes. */
export function trendSubjects(days = 90, limit = 3): TrendSubject[] {
  const rows = open()
    .prepare(
      `SELECT categorie, marche, notes FROM demandes
       WHERE cree_le >= datetime('now', ?) AND categorie IS NOT NULL`,
    )
    .all(`-${days} days`) as { categorie: string; marche: string | null; notes: string }[]
  const groups = new Map<string, { categorie: string; marche: string | null; notes: string[]; n: number }>()
  for (const r of rows) {
    const key = `${r.categorie}|${r.marche ?? ''}`
    const g = groups.get(key) ?? { categorie: r.categorie, marche: r.marche, notes: [], n: 0 }
    g.n++
    g.notes.push(...(JSON.parse(r.notes) as string[]))
    groups.set(key, g)
  }
  return [...groups.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, limit)
    .map((g) => ({
      sujet: [g.categorie, g.marche].filter(Boolean).join(' · '),
      categorie: g.categorie,
      marche: g.marche,
      notes: tally(g.notes, 3).map((c) => c.label),
    }))
}

export function saveTrend(entry: Omit<TrendEntry, 'date'>) {
  open()
    .prepare('INSERT INTO veille (sujet, categorie, marche, notes, points, requetes, erreur) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(
      entry.sujet,
      entry.categorie,
      entry.marche,
      JSON.stringify(entry.notes),
      JSON.stringify(entry.points),
      JSON.stringify(entry.queries),
      entry.error,
    )
}

/** Dernier passage de veille : un résultat par sujet, le plus récent. */
export function latestTrends(): { lastRun: string | null; entries: TrendEntry[] } {
  const d = open()
  const last = d.prepare('SELECT MAX(cree_le) AS last FROM veille').get() as { last: string | null }
  if (!last.last) return { lastRun: null, entries: [] }
  const rows = d
    .prepare(`SELECT * FROM veille WHERE cree_le >= datetime(?, '-1 hour') ORDER BY id`)
    .all(last.last) as Record<string, string | null>[]
  const bySubject = new Map<string, TrendEntry>()
  for (const r of rows) {
    bySubject.set(String(r.sujet), {
      sujet: String(r.sujet),
      categorie: r.categorie,
      marche: r.marche,
      notes: JSON.parse(r.notes ?? '[]'),
      date: String(r.cree_le),
      points: JSON.parse(r.points ?? '[]'),
      queries: JSON.parse(r.requetes ?? '[]'),
      error: r.erreur,
    })
  }
  return { lastRun: last.last, entries: [...bySubject.values()] }
}
