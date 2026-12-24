import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { idArg, validated } from '#mcp/schemas'
import { writeOutput } from '#mcp/write_output'
import { bulkWrite, transactionIdsArg } from '#mcp/bulk_write'
import { bulkCategorizeValidator } from '#validators/transactions'
import TransactionService from '#services/ledger/transaction_service'

/**
 * Sets one category on up to 50 rows through the app's bulk categorize
 * (POST /transactions/bulk-categorize): the same checks, the same rows
 * skipped, categorizing counts as reviewing. Never teaches a merchant
 * rule ("apply to future" stays in the app).
 */
export const categorizeTransactions = defineTool({
  name: 'categorize_transactions',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Categorise transactions',
  description:
    'Sets one category (an id from list_categories) on 1 to 50 transactions, replacing the category they had. All or nothing, except rows it skips with a reason: `transfer_leg` (transfers take no category), `split` (its lines carry the categories), `unchanged` (already in that category). Any id that is missing or that the person cannot change makes the whole call answer "Not found" and change nothing. It never creates rules for future imports.',
  input: z.object({
    transactionIds: transactionIdsArg,
    categoryId: idArg.describe('The category every row gets'),
  }),
  output: writeOutput,
  async run(args, ctx) {
    const input = await validated(bulkCategorizeValidator, {
      ids: args.transactionIds,
      categoryId: args.categoryId,
    })
    const service = await app.container.make(TransactionService)
    const { household, user } = ctx.principal

    return bulkWrite(ctx, 'categorize_transactions', (options) =>
      service.bulkCategorize(household, user, input, options)
    )
  },
})
