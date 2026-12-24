import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { validated } from '#mcp/schemas'
import TagEditor from '#services/ledger/tag_editor'
import { renameTagValidator } from '#validators/tags'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { changedRow, writeOutputSchema, type ChangedRow } from '#mcp/write_output'
import { transactionProjector, type TransactionProjection } from '#mcp/transaction_projection'
import { projectedIn } from '#mcp/ledger_edit'

const TOOL = 'rename_tag'

/** Rows a rename lists in `changed` (it may touch many more; `updated` counts them all). */
export const RENAME_TAG_LISTED_ROWS = 50

/**
 * Renames a tag through PATCH /tags/:tag's own validator and service
 * (TagEditor.rename): on every row the person can see that carries it,
 * both sides of a transfer included; a name already in use merges the two
 * tags. The partner's private rows are never touched (nor counted). Every
 * renamed row is traced; `changed` lists the first 50 of them.
 */
export const renameTag = defineTool({
  name: TOOL,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Rename a tag',
  description: `Renames a tag on every transaction that carries it, like the app’s tag page; a name already in use merges the two tags. Exact names (case counts; from list_tags). It changes many rows at once: confirm with the person before calling. updated counts every renamed row; changed lists the first ${RENAME_TAG_LISTED_ROWS}.`,
  input: z.object({
    tag: z.string().min(1).max(40).describe('The tag to rename (from list_tags)'),
    name: z.string().min(1).max(40).describe('The new name'),
  }),
  output: writeOutputSchema({
    tag: z.string().describe('The name the rows carry now'),
    updated: z.number().int().describe('Rows renamed'),
  }),
  async run(args, ctx) {
    const { household, user } = ctx.principal
    const { params, name } = await validated(renameTagValidator, {
      params: { tag: args.tag },
      name: args.name,
    })
    const [editor, project] = await Promise.all([
      app.container.make(TagEditor),
      transactionProjector(ctx),
    ])
    const before = new Map<number, TransactionProjection>()
    const changed: ChangedRow[] = []

    const result = await editor.rename(household, user, params.tag, name, {
      async locked(trx, ids) {
        const listed = ids.slice(0, RENAME_TAG_LISTED_ROWS)
        for (const row of await projectedIn(ctx, project, trx, listed)) before.set(row.id, row)
      },
      async written(trx, ids) {
        const listed = ids.slice(0, RENAME_TAG_LISTED_ROWS)
        for (const after of await projectedIn(ctx, project, trx, listed)) {
          changed.push(changedRow(before.get(after.id) ?? null, after))
        }
        await AssistantWriteLog.record(trx, {
          principal: ctx.principal,
          tool: TOOL,
          action: 'updated',
          transactionIds: ids,
        })
      },
    })

    return { changed, skipped: [], tag: result.tag, updated: result.updated }
  },
})
