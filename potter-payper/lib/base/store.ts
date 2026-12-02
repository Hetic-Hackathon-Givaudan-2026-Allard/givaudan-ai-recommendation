import 'server-only'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { StyleAxis } from '@/lib/atelier/types'
import { importWorkbook, type ImportSummary } from './import'

/**
 * Base de référence (catalogue, conformité, projets passés), lue depuis data/base.db.
 * La base est reconstruite automatiquement quand le classeur Excel de data/ est plus récent.
 */

/** Dossier des données (classeur + base). Surchargeable pour les tests : POTTER_DATA_DIR. */
const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.POTTER_DATA_DIR ?? path.join(process.cwd(), 'data'))
export const BASE_DB = path.join(DATA_DIR, 'base.db')

export const AXES: StyleAxis[] = ['frais', 'floral', 'boise', 'gourmand', 'oriental']

export interface Product {
  id: string
  nom: string
  reference: string
  division: string
  categorie: string
  /** Profil sensoriel, de 0 à 10 par axe. */
  profil: Record<StyleAxis, number>
  prix: number
  cout: number
  tenue: number | null
  dispo: string
}

export interface Compliance {
  statut: string
  remarque: string | null
}

export interface WinCount {
  n: number
  won: number
}

/** Un projet passé, réduit à ce qui sert au modèle de probabilité de gain. */
export interface PastProject {
  distance: number
  ratio: number
  conforme: boolean
  won: boolean
}

export interface Base {
  version: string
  source: string
  importedAt: string
  products: Product[]
  byId: Map<string, Product>
  categories: string[]
  countries: string[]
  divisionOf: Map<string, string>
  compliance: (productId: string, pays: string) => Compliance | null
  productStats: Map<string, WinCount>
  segmentStats: Map<string, WinCount>
  projects: PastProject[]
  lossReasons: { label: string; count: number }[]
  totals: WinCount
  clientCount: number
  lastProjectDate: string | null
}

export const segmentKey = (categorie: string, pays: string) => `${categorie}|${pays}`

/** Le classeur le plus récent de data/ (les fichiers de verrouillage « ~$ » d'Excel sont ignorés). */
export function findWorkbook() {
  if (!existsSync(DATA_DIR)) return null
  const files = readdirSync(DATA_DIR)
    .filter((f) => f.toLowerCase().endsWith('.xlsx') && !f.startsWith('~$'))
    .map((name) => ({ name, path: path.join(DATA_DIR, name), mtimeMs: statSync(path.join(DATA_DIR, name)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  return files[0] ?? null
}

function readMeta(file: string) {
  if (!existsSync(file)) return null
  try {
    const db = new DatabaseSync(file, { readOnly: true })
    const rows = db.prepare('SELECT cle, valeur FROM meta').all() as { cle: string; valeur: string }[]
    db.close()
    return Object.fromEntries(rows.map((r) => [r.cle, r.valeur])) as Record<string, string>
  } catch {
    return null
  }
}

let importing: Promise<void> | null = null

/** Réimporte le classeur si la base n'existe pas ou date d'avant la dernière modification du fichier. */
async function ensureFresh() {
  const workbook = findWorkbook()
  const meta = readMeta(BASE_DB)
  const stale = workbook && (!meta || meta.source !== workbook.name || Number(meta.source_mtime) < workbook.mtimeMs)
  if (!stale) {
    if (!meta) throw new Error('Base introuvable : déposez le classeur Excel dans data/ ou importez-le depuis le tableau de bord.')
    return
  }
  importing ??= importWorkbook(readFileSync(workbook.path), BASE_DB, workbook)
    .then(() => console.log(`[base] « ${workbook.name} » importé`))
    .finally(() => {
      importing = null
    })
  await importing
}

/**
 * Remplace le classeur par un fichier déposé depuis l'interface.
 * Le fichier n'est gardé dans data/ que si l'import réussit (sinon la base actuelle reste en place).
 */
export async function replaceWorkbook(buffer: Buffer, fileName: string): Promise<ImportSummary> {
  const name = path.basename(fileName).replace(/[^\p{L}\p{N} ._()-]+/gu, '_')
  const tmp = path.join(DATA_DIR, `.${name}.upload`)
  writeFileSync(tmp, buffer)
  const mtimeMs = statSync(tmp).mtimeMs
  try {
    const summary = await importWorkbook(buffer, BASE_DB, { name, mtimeMs })
    // Un seul classeur actif dans data/ ; les précédents sont archivés, jamais supprimés.
    const archive = path.join(DATA_DIR, 'archives')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    for (const f of readdirSync(DATA_DIR)) {
      if (!f.toLowerCase().endsWith('.xlsx')) continue
      mkdirSync(archive, { recursive: true })
      renameSync(path.join(DATA_DIR, f), path.join(archive, `${stamp} ${f}`))
    }
    renameSync(tmp, path.join(DATA_DIR, name))
    cached = null
    return summary
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

let cached: Base | null = null

function load(): Base {
  const db = new DatabaseSync(BASE_DB, { readOnly: true })
  try {
    const meta = Object.fromEntries(
      (db.prepare('SELECT cle, valeur FROM meta').all() as { cle: string; valeur: string }[]).map((r) => [r.cle, r.valeur]),
    )
    const products = (db.prepare('SELECT * FROM produits ORDER BY id').all() as Record<string, unknown>[]).map<Product>((r) => ({
      id: String(r.id),
      nom: String(r.nom),
      reference: String(r.reference ?? r.id),
      division: String(r.division ?? ''),
      categorie: String(r.categorie),
      profil: Object.fromEntries(AXES.map((a) => [a, Number(r[a] ?? 0)])) as Record<StyleAxis, number>,
      prix: Number(r.prix),
      cout: Number(r.cout),
      tenue: r.tenue === null ? null : Number(r.tenue),
      dispo: String(r.dispo ?? 'En stock'),
    }))

    const compliance = new Map<string, Compliance>()
    for (const r of db.prepare('SELECT produit_id, pays, statut, remarque FROM conformite').all() as Record<string, string | null>[]) {
      compliance.set(`${r.produit_id}|${r.pays}`, { statut: r.statut ?? 'À vérifier', remarque: r.remarque || null })
    }

    const productStats = new Map<string, WinCount>()
    const segmentStats = new Map<string, WinCount>()
    const losses = new Map<string, number>()
    const projects: PastProject[] = []
    const totals: WinCount = { n: 0, won: 0 }
    const bump = (map: Map<string, WinCount>, key: string, won: boolean) => {
      const c = map.get(key) ?? { n: 0, won: 0 }
      c.n++
      if (won) c.won++
      map.set(key, c)
    }
    const rows = db.prepare('SELECT categorie, pays, produit_id, budget, prix, distance, conforme, issue, motif FROM projets').all() as Record<string, string | number | null>[]
    for (const r of rows) {
      const won = r.issue === 'Gagné'
      totals.n++
      if (won) totals.won++
      bump(productStats, String(r.produit_id), won)
      bump(segmentStats, segmentKey(String(r.categorie), String(r.pays)), won)
      if (!won && r.motif) losses.set(String(r.motif), (losses.get(String(r.motif)) ?? 0) + 1)
      const budget = Number(r.budget)
      if (Number.isFinite(Number(r.distance)) && budget > 0) {
        projects.push({ distance: Number(r.distance), ratio: Number(r.prix) / budget, conforme: r.conforme === 'Oui', won })
      }
    }

    const divisionVotes = new Map<string, Map<string, number>>()
    for (const p of products) {
      const votes = divisionVotes.get(p.categorie) ?? new Map<string, number>()
      votes.set(p.division, (votes.get(p.division) ?? 0) + 1)
      divisionVotes.set(p.categorie, votes)
    }
    const divisionOf = new Map([...divisionVotes].map(([c, v]) => [c, [...v].sort((a, b) => b[1] - a[1])[0][0]]))

    const countries = new Set<string>()
    for (const key of compliance.keys()) countries.add(key.split('|')[1])
    const collator = new Intl.Collator('fr')
    const { n: clientCount } = db.prepare('SELECT COUNT(*) AS n FROM clients').get() as { n: number }
    const { last } = db.prepare('SELECT MAX(date) AS last FROM projets').get() as { last: string | null }

    return {
      version: meta.importe_le ?? '0',
      source: meta.source ?? '',
      importedAt: meta.importe_le ?? '',
      products,
      byId: new Map(products.map((p) => [p.id, p])),
      categories: [...new Set(products.map((p) => p.categorie))].sort(collator.compare),
      countries: [...countries].sort(collator.compare),
      divisionOf,
      compliance: (id, pays) => compliance.get(`${id}|${pays}`) ?? null,
      productStats,
      segmentStats,
      projects,
      lossReasons: [...losses].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
      totals,
      clientCount,
      lastProjectDate: last,
    }
  } finally {
    db.close()
  }
}

export async function getBase(): Promise<Base> {
  await ensureFresh()
  const meta = readMeta(BASE_DB)
  if (!cached || cached.version !== meta?.importe_le) cached = load()
  return cached
}

/** Distance sensorielle : racine de la somme des carrés des écarts (axes de 0 à 10), comme dans les projets passés. */
export function distance(a: Record<StyleAxis, number>, b: Record<StyleAxis, number>) {
  return Math.sqrt(AXES.reduce((s, k) => s + (a[k] - b[k]) ** 2, 0))
}
