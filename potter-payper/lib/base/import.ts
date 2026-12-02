import 'server-only'
import { renameSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import ExcelJS from 'exceljs'

/**
 * Import du classeur Excel (catalogue, clients, conformité, projets passés) dans une base SQLite.
 * Le classeur est la source : la base est reconstruite entièrement à chaque import, dans un fichier
 * temporaire renommé à la fin (jamais de base à moitié écrite).
 */

export class ImportError extends Error {}

type Cell = string | number | null

const SHEETS = {
  produits: {
    sheet: 'Catalogue',
    columns: {
      id: 'ID produit',
      nom: 'Nom (fictif)',
      reference: 'Référence',
      division: 'Division',
      categorie: 'Catégorie',
      frais: 'Frais',
      floral: 'Floral',
      boise: 'Boisé',
      gourmand: 'Gourmand',
      oriental: 'Oriental',
      prix: 'Prix (€/kg)',
      cout: 'Coût (€/kg)',
      tenue: 'Tenue (h)',
      dispo: 'Disponibilité',
    },
  },
  clients: {
    sheet: 'Clients',
    columns: { id: 'ID client', nom: 'Nom (fictif)', pays: 'Pays', division: 'Division', taille: 'Taille', depuis: 'Client depuis' },
  },
  conformite: {
    sheet: 'Conformité pays',
    columns: { produit_id: 'ID produit', pays: 'Pays', statut: 'Statut', remarque: 'Remarque' },
  },
  projets: {
    sheet: 'Projets passés',
    columns: {
      id: 'ID projet',
      date: 'Date',
      client_id: 'ID client',
      pays: 'Pays',
      division: 'Division',
      categorie: 'Catégorie',
      b_frais: 'Brief · Frais',
      b_floral: 'Brief · Floral',
      b_boise: 'Brief · Boisé',
      b_gourmand: 'Brief · Gourmand',
      b_oriental: 'Brief · Oriental',
      produit_id: 'ID produit',
      budget: 'Budget client (€/kg)',
      prix: 'Prix proposé (€/kg)',
      remise: 'Remise (%)',
      distance: 'Distance sensorielle',
      conforme: 'Conforme au pays',
      delai: 'Délai de réponse (j)',
      issue: 'Issue',
      motif: 'Motif de perte',
    },
  },
} as const

type TableName = keyof typeof SHEETS

const NUMERIC = new Set([
  'frais', 'floral', 'boise', 'gourmand', 'oriental', 'prix', 'cout', 'tenue', 'depuis',
  'b_frais', 'b_floral', 'b_boise', 'b_gourmand', 'b_oriental', 'budget', 'remise', 'distance', 'delai',
])

const normHeader = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim()

function cellValue(v: ExcelJS.CellValue): Cell {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'string') return v
  if (typeof v === 'boolean') return v ? 'Oui' : 'Non'
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result as ExcelJS.CellValue)
    if ('richText' in v) return v.richText.map((t) => t.text).join('')
    if ('text' in v) return String(v.text)
  }
  return String(v)
}

/** Date Excel (numéro de série) ou texte → AAAA-MM-JJ. */
function toIsoDate(v: Cell) {
  if (typeof v === 'number') return new Date(Date.UTC(1899, 11, 30) + v * 86_400_000).toISOString().slice(0, 10)
  return v === null ? null : String(v).slice(0, 10)
}

function readSheet(wb: ExcelJS.Workbook, table: TableName) {
  const def = SHEETS[table]
  const ws = wb.worksheets.find((w) => normHeader(w.name) === normHeader(def.sheet))
  if (!ws) throw new ImportError(`Onglet « ${def.sheet} » introuvable.`)

  const header = (ws.getRow(1).values as ExcelJS.CellValue[]).map((v) => normHeader(String(cellValue(v) ?? '')))
  const index: Record<string, number> = {}
  for (const [key, label] of Object.entries(def.columns)) {
    const i = header.indexOf(normHeader(label))
    if (i < 0) throw new ImportError(`Colonne « ${label} » introuvable dans l’onglet « ${def.sheet} ».`)
    index[key] = i
  }

  const rows: Record<string, Cell>[] = []
  ws.eachRow((row, n) => {
    if (n === 1) return
    const values = row.values as ExcelJS.CellValue[]
    const out: Record<string, Cell> = {}
    for (const [key, i] of Object.entries(index)) {
      let v = cellValue(values[i])
      if (typeof v === 'string') v = v.trim() || null
      if (NUMERIC.has(key) && v !== null) {
        const num = typeof v === 'number' ? v : Number(String(v).replace(',', '.'))
        if (!Number.isFinite(num)) throw new ImportError(`Valeur non numérique « ${v} » (onglet « ${def.sheet} », ligne ${n}, colonne « ${def.columns[key as keyof typeof def.columns]} »).`)
        v = num
      }
      out[key] = v
    }
    if (Object.values(out).every((v) => v === null)) return
    rows.push(out)
  })
  if (!rows.length) throw new ImportError(`L’onglet « ${def.sheet} » est vide.`)
  return rows
}

/** Contrôle des valeurs : une erreur cite l'onglet, la ligne et la colonne à corriger. */
function validate(data: Record<TableName, Record<string, Cell>[]>) {
  const fail = (table: TableName, i: number, col: string, msg: string) => {
    const label = (SHEETS[table].columns as Record<string, string>)[col]
    throw new ImportError(`Onglet « ${SHEETS[table].sheet} », ligne ${i + 2}, colonne « ${label} » : ${msg}.`)
  }
  data.produits.forEach((p, i) => {
    if (!p.id) fail('produits', i, 'id', 'identifiant manquant')
    if (!p.categorie) fail('produits', i, 'categorie', 'catégorie manquante')
    for (const a of ['frais', 'floral', 'boise', 'gourmand', 'oriental']) {
      const v = p[a]
      if (typeof v !== 'number' || v < 0 || v > 10) fail('produits', i, a, `note entre 0 et 10 attendue (« ${v ?? ''} »)`)
    }
    if (typeof p.prix !== 'number' || p.prix <= 0) fail('produits', i, 'prix', 'prix positif attendu')
  })
  const productIds = new Set(data.produits.map((p) => String(p.id)))
  data.conformite.forEach((c, i) => {
    if (!productIds.has(String(c.produit_id))) fail('conformite', i, 'produit_id', `produit « ${c.produit_id} » absent du catalogue`)
  })
  data.projets.forEach((r, i) => {
    if (r.issue !== 'Gagné' && r.issue !== 'Perdu') fail('projets', i, 'issue', `« Gagné » ou « Perdu » attendu (« ${r.issue ?? ''} »)`)
    if (typeof r.budget !== 'number' || r.budget <= 0) fail('projets', i, 'budget', 'budget positif attendu')
  })
}

const SCHEMA = `
  CREATE TABLE produits (
    id TEXT PRIMARY KEY, nom TEXT NOT NULL, reference TEXT, division TEXT, categorie TEXT NOT NULL,
    frais REAL, floral REAL, boise REAL, gourmand REAL, oriental REAL,
    prix REAL, cout REAL, tenue REAL, dispo TEXT
  );
  CREATE TABLE clients (id TEXT PRIMARY KEY, nom TEXT, pays TEXT, division TEXT, taille TEXT, depuis INTEGER);
  CREATE TABLE conformite (produit_id TEXT NOT NULL, pays TEXT NOT NULL, statut TEXT, remarque TEXT, PRIMARY KEY (produit_id, pays));
  CREATE TABLE projets (
    id TEXT PRIMARY KEY, date TEXT, client_id TEXT, pays TEXT, division TEXT, categorie TEXT,
    b_frais REAL, b_floral REAL, b_boise REAL, b_gourmand REAL, b_oriental REAL,
    produit_id TEXT, budget REAL, prix REAL, remise REAL, distance REAL, conforme TEXT, delai REAL, issue TEXT, motif TEXT
  );
  CREATE INDEX projets_produit ON projets (produit_id);
  CREATE TABLE meta (cle TEXT PRIMARY KEY, valeur TEXT);
`

export interface ImportSummary {
  produits: number
  clients: number
  conformite: number
  projets: number
}

/** Lit le classeur et écrit la base dans `dbPath` (remplacée d'un coup à la fin). */
export async function importWorkbook(buffer: ArrayBuffer | Buffer, dbPath: string, source: { name: string; mtimeMs: number }): Promise<ImportSummary> {
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(buffer as ArrayBuffer)
  } catch {
    throw new ImportError('Fichier Excel illisible (format .xlsx attendu).')
  }

  const data = Object.fromEntries((Object.keys(SHEETS) as TableName[]).map((t) => [t, readSheet(wb, t)])) as Record<TableName, Record<string, Cell>[]>
  for (const r of data.projets) r.date = toIsoDate(r.date)

  const ids = new Set(data.produits.map((p) => p.id))
  if (ids.size !== data.produits.length) throw new ImportError('Des « ID produit » sont en double dans le catalogue.')
  validate(data)

  const tmp = `${dbPath}.import-${process.pid}`
  rmSync(tmp, { force: true })
  const db = new DatabaseSync(tmp)
  try {
    db.exec(SCHEMA)
    db.exec('BEGIN')
    for (const table of Object.keys(SHEETS) as TableName[]) {
      const cols = Object.keys(SHEETS[table].columns)
      const stmt = db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      for (const row of data[table]) stmt.run(...cols.map((c) => row[c] ?? null))
    }
    const meta = db.prepare('INSERT INTO meta (cle, valeur) VALUES (?, ?)')
    meta.run('source', source.name)
    meta.run('source_mtime', String(source.mtimeMs))
    meta.run('importe_le', new Date().toISOString())
    db.exec('COMMIT')
  } catch (error) {
    db.close()
    rmSync(tmp, { force: true })
    throw error
  }
  db.close()
  renameSync(tmp, dbPath)

  return {
    produits: data.produits.length,
    clients: data.clients.length,
    conformite: data.conformite.length,
    projets: data.projets.length,
  }
}
