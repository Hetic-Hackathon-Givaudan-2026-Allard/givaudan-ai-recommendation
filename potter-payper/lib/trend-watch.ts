import 'server-only'
import { buildMarketContext } from './atelier/market-context'
import { getBase } from './base/store'
import { latestTrends, saveTrend, trendSubjects, type TrendSubject } from './history'

/**
 * Veille tendances : une fois par semaine, recherche web sourcée sur les sujets les plus demandés
 * (catégorie × pays, avec les notes citées par les clients). Résultats conservés dans l'historique.
 */

export const WATCH_EVERY_DAYS = 7
const SUBJECTS = 3

let running: Promise<void> | null = null

export const isWatchRunning = () => running !== null

export function isWatchStale() {
  const { lastRun } = latestTrends()
  if (!lastRun) return true
  const last = new Date(`${lastRun.replace(' ', 'T')}Z`).getTime()
  return Date.now() - last > WATCH_EVERY_DAYS * 86_400_000
}

/** Sujets : d'abord les demandes des commerciaux, complétées par les segments les plus fréquents des projets passés. */
async function subjects(): Promise<TrendSubject[]> {
  const list = trendSubjects(90, SUBJECTS)
  if (list.length >= SUBJECTS) return list
  const base = await getBase()
  const taken = new Set(list.map((s) => `${s.categorie}|${s.marche}`))
  const segments = [...base.segmentStats.entries()].sort((a, b) => b[1].n - a[1].n)
  for (const [key] of segments) {
    if (list.length >= SUBJECTS) break
    if (taken.has(key)) continue
    const [categorie, marche] = key.split('|')
    // Un seul sujet par catégorie, pour varier.
    if (list.some((s) => s.categorie === categorie)) continue
    list.push({ sujet: `${categorie} · ${marche}`, categorie, marche, notes: [] })
    taken.add(key)
  }
  return list
}

export function runTrendWatch(): Promise<void> {
  running ??= (async () => {
    for (const s of await subjects()) {
      try {
        const ctx = await buildMarketContext({
          filters: { categorie: s.categorie ?? undefined, marche: s.marche ?? undefined },
          product: null,
          productEn: null,
          company: null,
          notes: s.notes,
        })
        saveTrend({ ...s, points: ctx.points, queries: ctx.queries, error: null })
      } catch (error) {
        console.error('[veille]', s.sujet, error)
        saveTrend({ ...s, points: [], queries: [], error: error instanceof Error ? error.message : String(error) })
      }
    }
  })()
    .catch((error) => console.error('[veille]', error))
    .finally(() => {
      running = null
    })
  return running
}
