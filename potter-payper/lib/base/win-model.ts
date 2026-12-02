import 'server-only'
import type { Base, PastProject } from './store'

/**
 * Probabilité de gagner un projet : régression logistique entraînée sur les projets passés
 * (et sur les issues réelles saisies dans Potter Payper, qui pèsent davantage).
 *
 * Variables : distance sensorielle (et son carré), dépassement du budget, marge sous le budget, conformité pays.
 * Une variable inconnue (pas de profil, pas de budget, pas de pays) prend sa valeur moyenne :
 * elle ne favorise alors aucun produit.
 */

export interface Features {
  distance: number | null
  ratio: number | null
  conforme: boolean | null
}

export interface ModelInfo {
  trainedOn: number
  realOutcomes: number
  auc: number
  baseRate: number
}

interface Model {
  key: string
  w: number[]
  means: number[]
  info: ModelInfo
}

/** Poids d'une issue réelle saisie par un commercial, face à une ligne du classeur. */
const REAL_WEIGHT = 5
const RIDGE = 1e-3

function raw(f: { distance: number; ratio: number; conforme: boolean }) {
  return [f.distance, (f.distance * f.distance) / 10, Math.max(0, f.ratio - 1), Math.max(0, 1 - f.ratio), f.conforme ? 1 : 0]
}

const sigmoid = (t: number) => 1 / (1 + Math.exp(-t))
const dot = (w: number[], x: number[]) => w.reduce((s, v, i) => s + v * x[i], 0)

/** Résout A·x = b (petit système, pivot de Gauss). */
function solve(A: number[][], b: number[]) {
  const n = b.length
  const M = A.map((row, i) => [...row, b[i]])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r
    ;[M[c], M[p]] = [M[p], M[c]]
    const pivot = M[c][c] || 1e-12
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = M[r][c] / pivot
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12))
}

/** Newton-Raphson (IRLS) : converge en une dizaine d'itérations. */
function fit(X: number[][], y: number[], weights: number[]) {
  const k = X[0].length
  let w = new Array(k).fill(0)
  for (let it = 0; it < 25; it++) {
    const H = Array.from({ length: k }, () => new Array(k).fill(0))
    const g = new Array(k).fill(0)
    for (let i = 0; i < X.length; i++) {
      const p = sigmoid(dot(w, X[i]))
      const s = weights[i] * p * (1 - p)
      const e = weights[i] * (y[i] - p)
      for (let a = 0; a < k; a++) {
        g[a] += e * X[i][a]
        for (let b = a; b < k; b++) H[a][b] += s * X[i][a] * X[i][b]
      }
    }
    for (let a = 0; a < k; a++) {
      for (let b = 0; b < a; b++) H[a][b] = H[b][a]
      H[a][a] += RIDGE * X.length
      if (a > 0) g[a] -= RIDGE * X.length * w[a]
    }
    const step = solve(H, g)
    w = w.map((v, i) => v + step[i])
    if (Math.max(...step.map(Math.abs)) < 1e-6) break
  }
  return w
}

function auc(scores: number[], y: number[]) {
  const order = scores.map((s, i) => [s, y[i]] as const).sort((a, b) => a[0] - b[0])
  let rankSum = 0
  let pos = 0
  for (let i = 0; i < order.length; ) {
    let j = i
    while (j < order.length && order[j][0] === order[i][0]) j++
    const avgRank = (i + j + 1) / 2
    for (let k = i; k < j; k++) if (order[k][1]) {
      rankSum += avgRank
      pos++
    }
    i = j
  }
  const neg = order.length - pos
  return pos && neg ? (rankSum - (pos * (pos + 1)) / 2) / (pos * neg) : 0.5
}

let model: Model | null = null

/** Entraîne (ou réutilise) le modèle pour cette base et ces issues réelles. */
export function getModel(base: Base, real: PastProject[]): Model {
  const key = `${base.version}|${real.length}|${real.filter((r) => r.won).length}`
  if (model?.key === key) return model

  const rows = [...base.projects.map((p) => ({ p, weight: 1 })), ...real.map((p) => ({ p, weight: REAL_WEIGHT }))]
  const X = rows.map((r) => [1, ...raw(r.p)])
  const y = rows.map((r) => (r.p.won ? 1 : 0))
  const weights = rows.map((r) => r.weight)
  const ySum: number = y.reduce<number>((s, v) => s + v, 0)

  // Qualité mesurée sur 1 projet sur 5 mis de côté (sélection déterministe).
  const test = (i: number) => i % 5 === 0
  const trainIdx = X.map((_, i) => i).filter((i) => !test(i))
  const testIdx = X.map((_, i) => i).filter(test)
  const wTrain = fit(trainIdx.map((i) => X[i]), trainIdx.map((i) => y[i]), trainIdx.map((i) => weights[i]))
  const measured = auc(testIdx.map((i) => dot(wTrain, X[i])), testIdx.map((i) => y[i]))

  const w = fit(X, y, weights)
  const k = X[0].length
  const means = new Array(k).fill(0)
  for (const x of X) x.forEach((v, i) => (means[i] += v / X.length))

  model = {
    key,
    w,
    means,
    info: {
      trainedOn: base.projects.length,
      realOutcomes: real.length,
      auc: Math.round(measured * 100) / 100,
      baseRate: ySum / y.length,
    },
  }
  return model
}

/** Probabilité de gain (0 à 1). Les variables inconnues prennent leur moyenne d'entraînement. */
export function predict(m: Model, f: Features) {
  const x = [
    1,
    ...(f.distance === null ? m.means.slice(1, 3) : [f.distance, (f.distance * f.distance) / 10]),
    ...(f.ratio === null ? m.means.slice(3, 5) : [Math.max(0, f.ratio - 1), Math.max(0, 1 - f.ratio)]),
    f.conforme === null ? m.means[5] : f.conforme ? 1 : 0,
  ]
  return sigmoid(dot(m.w, x))
}
