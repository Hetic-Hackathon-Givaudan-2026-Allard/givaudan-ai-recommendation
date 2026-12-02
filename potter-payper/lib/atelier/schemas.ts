import { z } from 'zod'

/** Filtres acceptés par les routes API. */
export const filtersSchema = z.object({
  categorie: z.string().max(80).optional(),
  marche: z.string().max(80).optional(),
  budget: z.string().max(20).optional(),
  tenue: z.string().max(10).optional(),
  style: z.record(z.string(), z.number().min(0).max(100)).optional(),
})
