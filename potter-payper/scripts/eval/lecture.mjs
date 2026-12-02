// Évaluation de la lecture des comptes rendus : node scripts/eval/lecture.mjs [url]
// Compare les filtres extraits par /api/read-brief aux valeurs attendues (scripts/eval/comptes-rendus.json).
import { readFileSync } from 'node:fs'

const BASE = process.argv[2] ?? 'http://localhost:3001'
const cases = JSON.parse(readFileSync(new URL('./comptes-rendus.json', import.meta.url), 'utf8'))
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[’']/g, ' ').trim()

let ok = 0
let total = 0
const fails = []
for (const c of cases) {
  const t0 = Date.now()
  const res = await fetch(`${BASE}/api/read-brief`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: c.text }) })
  const r = await res.json()
  const f = r.filters ?? {}
  const e = c.expect
  const checks = []
  const check = (name, pass, got) => {
    total++
    if (pass) ok++
    else fails.push(`${c.id} · ${name} : obtenu ${JSON.stringify(got)}`)
    checks.push(pass ? '✓' : '✗')
  }
  if ('categorie' in e) check('catégorie', (f.categorie ?? null) === e.categorie, f.categorie)
  if ('marche' in e) check('pays', (f.marche ?? null) === e.marche, f.marche)
  if ('budget' in e) check('budget', (f.budget ? Number(f.budget) : null) === e.budget, f.budget)
  if ('company' in e) check('client', norm(r.company) === norm(e.company), r.company)
  for (const a of e.high ?? []) check(`${a} élevé`, (f.style?.[a] ?? 0) >= 55, f.style?.[a])
  for (const a of e.low ?? []) check(`${a} bas`, f.style && f.style[a] <= 30, f.style?.[a])
  for (const n of e.notes ?? []) check(`note ${n}`, (r.notes ?? []).some((x) => norm(x) === norm(n)), r.notes)
  for (const n of e.notNotes ?? []) check(`pas de note ${n}`, !(r.notes ?? []).some((x) => norm(x) === norm(n)), r.notes)
  if ('tenue' in e) check('tenue', (f.tenue ? Number(f.tenue) : null) === e.tenue, f.tenue)
  console.log(`${c.id.padEnd(24)} ${checks.join('')}  ${((Date.now() - t0) / 1000).toFixed(1)} s${r.ai ? '' : '  (sans IA)'}`)
}
console.log(`\n${ok}/${total} vérifications réussies (${Math.round((100 * ok) / total)} %)`)
if (fails.length) console.log(`\nÉchecs :\n- ${fails.join('\n- ')}`)

// ── Recommandation : le produit choisi respecte-t-il les contraintes lues ? ──────────
console.log('\nRecommandations (contraintes respectées) :')
let rOk = 0
let rTotal = 0
for (const c of cases) {
  const read = await (await fetch(`${BASE}/api/read-brief`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: c.text }) })).json()
  const f = read.filters
  const res = await (await fetch(`${BASE}/api/recommend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: c.text, filters: f, notes: read.notes, record: false }) })).json()
  if (!res.ok) {
    console.log(`${c.id.padEnd(24)} aucun produit`)
    continue
  }
  const r = res.result
  const issues = []
  if (f.categorie && r.facts.categorie !== f.categorie) issues.push(`catégorie ${r.facts.categorie}`)
  const budgetAlert = r.reasons.some((x) => x.title === 'Aucun produit dans le budget')
  if (f.budget && r.facts.prix > Number(f.budget) * 1.3 && !budgetAlert) issues.push(`prix ${r.facts.prix} > budget +30 % sans alerte`)
  if (r.facts.conformite?.statut === 'Restreint') issues.push('restreint dans le pays')
  if (r.facts.dispo === 'Rupture') issues.push('en rupture')
  const tenueAlert = r.reasons[0].detail.includes('aucun produit de la catégorie n’atteint')
  if (f.tenue && (r.facts.tenue ?? 0) < Number(f.tenue) && !tenueAlert) issues.push(`tenue ${r.facts.tenue} h < ${f.tenue} h sans alerte`)
  rTotal++
  if (!issues.length) rOk++
  console.log(`${c.id.padEnd(24)} ${issues.length ? '✗ ' + issues.join(', ') : '✓'}  ${r.name} (${r.reference}) · ${r.score} %${tenueAlert ? ' · alerte tenue' : ''}${budgetAlert ? ' · alerte budget' : ''}`)
}
console.log(`\n${rOk}/${rTotal} recommandations conformes`)
