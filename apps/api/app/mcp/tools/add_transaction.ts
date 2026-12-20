import * as z from 'zod'
import { MAX_MEMO_LENGTH } from '@monkimoney/shared'
import app from '@adonisjs/core/services/app'
import type Transaction from '#models/transaction'
import { defineTool } from '#mcp/tool'
import { ToolError } from '#mcp/tool_errors'
import { validateSplits } from '#domain/ledger/splits'
import { sumCents } from '#domain/money/cents'
import { signedAmount, signedLines } from '#domain/ledger/amounts'
import { currencyArg, dateArg, idArg, validated } from '#mcp/schemas'
import { privacyViewer } from '#services/ledger/privacy_viewer'
import { createTransactionValidator } from '#validators/transactions'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import ReceiptMatches, { RECEIPT_MATCH_WINDOW_DAYS } from '#services/receipts/receipt_matches'
import LedgerReferences from '#services/ledger/ledger_references'
import TransactionService from '#services/ledger/transaction_service'
import type { CreateTransactionInput } from '#services/ledger/dto'
import type { ToolContext } from '#mcp/tool_context'
import { changedRow, writeOutputSchema } from '#mcp/write_output'
import { transactionProjector, transactionSchema, viewerOf } from '#mcp/transaction_projection'

const TOOL = 'add_transaction'

const output = writeOutputSchema({
  added: z.boolean().describe('true only when this call added the row'),
  transaction: transactionSchema
    .nullable()
    .describe('The row: just added, or the one added before with this clientId'),
  duplicateOf: z
    .array(transactionSchema)
    .describe('Rows already in monkimoney that look like this purchase (nothing was added)'),
  message: z.string(),
})

type Output = z.input<typeof output>

/** Projects `rows` for the caller (masked like the app masks them). */
async function projected(ctx: ToolContext, rows: Transaction[]) {
  const [project, viewer] = await Promise.all([transactionProjector(ctx), viewerOf(ctx, rows)])
  return rows.map((row) => project(row, viewer))
}

/** A clientId that already added another movement: no row is shown or added. */
export const CLIENT_ID_REUSED_MESSAGE =
  'Invalid input: this clientId already added a movement, and its amount, date or account are different now (a person may have edited it). Nothing was added. If this is a retry, stop: the movement is there. Use a new clientId only for a different purchase.'

/**
 * The answer for a clientId already used: the row it added, nothing new.
 * Only for a true retry: another amount (kind included, it is the sign),
 * date or account is another purchase, and "already added" would lose it.
 */
async function alreadyAdded(
  ctx: ToolContext,
  row: Transaction,
  input: CreateTransactionInput
): Promise<Output> {
  if (
    row.amountCents !== signedAmount(input.kind, input.amountCents) ||
    row.date !== input.date ||
    row.accountId !== input.accountId
  ) {
    throw new ToolError('invalid_input', CLIENT_ID_REUSED_MESSAGE)
  }
  const [transaction] = await projected(ctx, [row])
  return {
    changed: [],
    skipped: [],
    added: false,
    transaction,
    duplicateOf: [],
    message: 'Already added with this clientId: nothing new was added.',
  }
}

/**
 * The split lines against the amount, with the service's own rule
 * (validateSplits over the signed values), so the model reads by how many
 * cents the lines miss or pass the amount. Other split problems are the
 * service's 422 (`Invalid input: splits (...)`).
 */
function assertSplitsAddUp(input: CreateTransactionInput) {
  const splits = input.splits ?? []
  if (splits.length < 2) return
  const parent = signedAmount(input.kind, input.amountCents)
  const lines = signedLines(
    input.kind,
    splits.map((line) => line.amountCents)
  ).map((amountCents, index) => ({ categoryId: splits[index].categoryId, amountCents }))
  const validation = validateSplits(parent, lines)
  if (validation.valid || validation.problem !== 'sumMismatch') return

  const lineTotal = sumCents(splits.map((line) => line.amountCents))
  const off = Math.abs(input.amountCents - lineTotal)
  const how = lineTotal < input.amountCents ? 'are short of' : 'go over'
  throw new ToolError(
    'invalid_input',
    `Invalid input: the splits add up to ${lineTotal} cents and ${how} amountCents (${input.amountCents}) by ${off} cents. They must add up exactly.`
  )
}

/**
 * Adds an expense or income through POST /transactions' own validator and
 * service: the same defaults (who paid, status, source), the clientId as
 * the idempotency key (a retry, even a concurrent one, returns the first
 * row), never a merchant rule. Before an expense it looks for the same
 * purchase already in the ledger with the receipt-matching rule (the
 * service behind GET /receipts/matches), so a bank row or a receipt
 * already saved is not added twice.
 */
export const addTransaction = defineTool({
  name: TOOL,
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: true },
  title: 'Add a transaction',
  description: `Adds one expense or income. Generate a new clientId (uuid) per purchase and reuse it on a retry: the same clientId never adds a second row. amountCents is the amount actually charged, card surcharge included, and positive (the kind gives the sign); currencyCode must be the account's currency. Confirm the account with the person: a later bank import can only recognise this purchase when the account and amount are the same and the date is within a few days; otherwise it arrives as a second row. Give categoryId, or splits that add up exactly to amountCents, or neither. Before adding an expense it checks for the same purchase already in monkimoney (same amount or up to 3% more, within ${RECEIPT_MATCH_WINDOW_DAYS} days): when one exists it adds nothing and returns it in duplicateOf. Ask the person; only if it is a different purchase, call again with confirmedNotDuplicate: true. Leave paidByUserId out to let monkimoney decide, like the app does.`,
  input: z.object({
    clientId: z.uuid().describe('New uuid per purchase; the same one on a retry'),
    kind: z.enum(['expense', 'income']),
    date: dateArg,
    accountId: idArg.describe('From get_overview'),
    amountCents: z.number().int().positive().describe('Positive integer cents'),
    currencyCode: currencyArg.describe("ISO 4217 code; must be the account's currency"),
    payee: z.string().max(120).optional(),
    note: z.string().max(500).optional(),
    categoryId: idArg.optional().describe('From list_categories; not with splits'),
    splits: z
      .array(
        z.object({
          categoryId: idArg,
          amountCents: z.number().int().describe('Positive like amountCents'),
          memo: z.string().max(MAX_MEMO_LENGTH).optional(),
        })
      )
      .min(2)
      .max(50)
      .optional()
      .describe('Lines by category; they must add up exactly to amountCents'),
    tags: z.array(z.string().min(1).max(40)).max(20).optional(),
    isPrivate: z.boolean().optional().describe("Hidden from the partner's view (amount stays)"),
    paidByUserId: idArg
      .nullable()
      .optional()
      .describe('A person from get_overview; null = joint; omitted = the app decides'),
    fromReceipt: z.boolean().optional().describe('Read from a receipt photo'),
    confirmedNotDuplicate: z
      .boolean()
      .optional()
      .describe('Only after the person confirmed it is not one of duplicateOf'),
  }),
  output,
  async run(args, ctx) {
    const { household, user } = ctx.principal
    const input: CreateTransactionInput = await validated(createTransactionValidator, {
      clientId: args.clientId,
      accountId: args.accountId,
      kind: args.kind,
      date: args.date,
      amountCents: args.amountCents,
      payee: args.payee,
      description: args.note,
      categoryId: args.categoryId,
      splits: args.splits,
      tags: args.tags,
      isPrivate: args.isPrivate,
      paidByUserId: args.paidByUserId,
      source: args.fromReceipt ? 'receipt' : undefined,
    })
    const [service, references] = await Promise.all([
      app.container.make(TransactionService),
      app.container.make(LedgerReferences),
    ])

    const existing = await service.findByClientId(household, args.clientId)
    if (existing) return alreadyAdded(ctx, existing, input)

    const account = await references.account(household, input.accountId)
    const currencyCode = args.currencyCode.toUpperCase()
    if (account.currencyCode !== currencyCode) {
      throw new ToolError(
        'invalid_input',
        `Invalid input: account ${account.id} is in ${account.currencyCode}, not ${currencyCode}. Give the amount in ${account.currencyCode} or use an account in ${currencyCode}.`
      )
    }
    assertSplitsAddUp(input)

    if (input.kind === 'expense' && !args.confirmedNotDuplicate) {
      const matches = await app.container.make(ReceiptMatches)
      // Split rows count: a receipt saved onto a row (save_receipt) splits it.
      const duplicates = await matches.find(
        household,
        await privacyViewer(household, user),
        { totalCents: input.amountCents, date: input.date, currencyCode: account.currencyCode },
        { includeSplit: true }
      )
      if (duplicates.length > 0) {
        // A concurrent call with this clientId may have just added the "duplicate".
        const replay = await service.findByClientId(household, args.clientId)
        if (replay) return alreadyAdded(ctx, replay, input)
        return {
          changed: [],
          skipped: [],
          added: false,
          transaction: null,
          duplicateOf: await projected(ctx, duplicates),
          message:
            'Not added: this looks like a purchase already in monkimoney (see duplicateOf). Ask the person; if it is a different purchase, call again with confirmedNotDuplicate: true.',
        }
      }
    }

    const { transaction, created } = await service.create(household, user, input, {
      written: (trx, ids) =>
        AssistantWriteLog.record(trx, {
          principal: ctx.principal,
          tool: TOOL,
          action: 'created',
          transactionIds: ids,
        }),
    })
    if (!created) return alreadyAdded(ctx, transaction, input)

    const [after] = await projected(ctx, [transaction])
    return {
      changed: [changedRow(null, after)],
      skipped: [],
      added: true,
      transaction: after,
      duplicateOf: [],
      message: 'Added.',
    }
  },
})
