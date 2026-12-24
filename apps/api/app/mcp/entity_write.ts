import * as z from 'zod'

/**
 * The answer of a write tool that changes something other than ledger rows
 * (a goal, a category, an account...): each record it changed, before and
 * after (`before` null for one it created), what it left alone and why,
 * and one sentence saying what happened. `entity` is the allowlisted
 * projection the matching read tool answers (`list_goals`,
 * `list_categories`...), so a write never shows more than a read. Ledger
 * rows answer `writeOutput` (`#mcp/write_output`) instead.
 */
export function entityWriteOutput<Entity extends z.ZodType, Extra extends z.ZodRawShape = {}>(
  entity: Entity,
  extra?: Extra
) {
  return z.object({
    changed: z.array(
      z.object({
        id: z.number(),
        before: entity.nullable().describe('null: the tool created it'),
        after: entity,
      })
    ),
    skipped: z.array(
      z.object({
        id: z.number(),
        reason: z.string().describe('Why this record was left unchanged'),
      })
    ),
    message: z.string().describe('What the call did, in one sentence'),
    ...(extra as Extra),
  })
}

/** One `changed` entry of `entityWriteOutput`. */
export function changedEntity<Projection extends { id: number }>(
  before: Projection | null,
  after: Projection
): { id: number; before: Projection | null; after: Projection } {
  return { id: after.id, before, after }
}
