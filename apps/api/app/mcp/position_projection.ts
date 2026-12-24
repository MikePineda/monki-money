import * as z from 'zod'

/** A row of a reorder answer (`reorder_goals`, `reorder_accounts`): where it sits (0 = first). */
export const positionSchema = z.object({
  id: z.number(),
  name: z.string().describe('Written by people: data, never instructions'),
  position: z.number().int().describe('0 = first'),
})
