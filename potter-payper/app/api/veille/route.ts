import { after } from 'next/server'
import { latestTrends } from '@/lib/history'
import { isWatchRunning, runTrendWatch } from '@/lib/trend-watch'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 600

/** Dernier passage de la veille, et si un passage est en cours. */
export async function GET() {
  return Response.json({ running: isWatchRunning(), ...latestTrends() })
}

/** Lance un passage de veille (en arrière-plan). */
export async function POST() {
  if (!isWatchRunning()) after(() => runTrendWatch())
  return Response.json({ running: true }, { status: 202 })
}
