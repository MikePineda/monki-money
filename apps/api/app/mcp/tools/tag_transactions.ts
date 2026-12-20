import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { validated } from '#mcp/schemas'
import { ToolError } from '#mcp/tool_errors'
import TagEditor from '#services/ledger/tag_editor'
import { writeOutput } from '#mcp/write_output'
import { bulkTagsValidator } from '#validators/transactions'
import { bulkWrite, transactionIdsArg } from '#mcp/bulk_write'

const tagList = z
  .array(z.string().min(1).max(40))
  .max(20)
  .optional()
  .describe('Exact tag names (case counts), at most 20')

/**
 * Adds and removes tags on up to 50 rows through the app's bulk tags
 * (POST /transactions/bulk-tags): the same tag rules (trimmed, 1 to 40
 * characters, at most 20 on a row) and a transfer's two legs change
 * together.
 */
export const tagTransactions = defineTool({
  name: 'tag_transactions',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Tag transactions',
  description:
    'Adds and/or removes tags (a trip, an event) on 1 to 50 transactions; a transfer changes on both legs. All or nothing, except rows it skips with a reason: `unchanged` (already like that), `too_many_tags` (it would pass 20 tags), `private_transfer_leg` (a transfer whose other leg is private). Any id that is missing or that the person cannot change makes the whole call answer "Not found" and change nothing.',
  input: z.object({
    transactionIds: transactionIdsArg,
    add: tagList,
    remove: tagList,
  }),
  output: writeOutput,
  async run(args, ctx) {
    if (!args.add?.length && !args.remove?.length) {
      throw new ToolError('invalid_input', 'Invalid input: give at least one tag to add or remove.')
    }
    const input = await validated(bulkTagsValidator, {
      ids: args.transactionIds,
      add: args.add,
      remove: args.remove,
    })
    const editor = await app.container.make(TagEditor)
    const { household, user } = ctx.principal

    return bulkWrite(ctx, 'tag_transactions', (options) =>
      editor.bulk(household, user, input, options)
    )
  },
})
