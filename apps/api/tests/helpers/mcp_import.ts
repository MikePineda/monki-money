import ImportRow from '#models/import_row'
import db from '@adonisjs/lucid/services/db'
import { nabFixture } from '#tests/helpers/importing'
import { nabHousehold } from '#tests/helpers/imports'
import { TransactionFactory } from '#database/factories/transaction_factory'
import type { McpTestClient } from '#tests/helpers/mcp'

/**
 * The scene of the MCP import specs: the NAB household
 * (tests/helpers/imports.ts) with two equal ledger rows that make the
 * fixture's 03 Oct FreshCo purchase a possible match (a question confirm
 * cannot go without). Every value is synthetic.
 */
export const ASSISTANT_CSV = 'assistant-import.csv'

export function assistantCsv(): Buffer {
  return nabFixture(ASSISTANT_CSV)
}

export async function importHousehold() {
  const home = await nabHousehold()
  const twins = await TransactionFactory.merge({
    householdId: home.household.id,
    accountId: home.everyday.id,
    createdByUserId: home.owner.id,
    date: '2026-10-01',
    amountCents: -16_340,
    payee: 'FreshCo Market Northvale',
    paidByUserId: home.member.id,
  }).createMany(2)
  return { ...home, twins: twins.sort((left, right) => left.id - right.id) }
}

export type ImportHome = Awaited<ReturnType<typeof importHousehold>>

/** The batch row whose bank text starts with `prefix`. */
export function rowOf(batchId: number, prefix: string) {
  return ImportRow.query()
    .where('import_batch_id', batchId)
    .whereLike('description_raw', `${prefix}%`)
    .firstOrFail()
}

/**
 * The answers the specs give to the fixture's questions, by bank text:
 * the deli gets a category and a payee, the possible match links the
 * first twin, the linked-account transfer goes to Savings, the salary is
 * income.
 */
export async function assistantAnswers(
  home: ImportHome,
  batchId: number,
  categories: {
    groceries: number
    salary: number
  }
) {
  const [deli, match, transfer, salary] = await Promise.all([
    rowOf(batchId, 'V1111 03/10 RIVERSIDE DELI'),
    rowOf(batchId, 'V2222 01/10 FRESHCO'),
    rowOf(batchId, 'ONLINE A3000000001'),
    rowOf(batchId, 'SAMPLE EMPLOYER'),
  ])
  return [
    { rowId: deli.id, categoryId: categories.groceries, payee: 'Riverside Deli' },
    { rowId: match.id, resolution: 'auto_matched', matchTransactionId: home.twins[0].id },
    { rowId: transfer.id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
    { rowId: salary.id, resolution: 'new', categoryId: categories.salary },
  ]
}

/** The household's `assistant_writes` rows, oldest first, with their targets. */
export function traceOf(home: { household: { id: number } }) {
  return db
    .from('assistant_writes')
    .where('household_id', home.household.id)
    .orderBy('id')
    .select('transaction_id', 'target_type', 'target_id', 'tool', 'action', 'oauth_grant_id')
}

/** A synthetic card token in a row's bank text (never a real card). */
export const SYNTHETIC_CARD_TEXT = 'V9999 01/01 SYNTHETIC CAFE'

/** A file name that carries the account number, as bank exports often do (synthetic). */
export const SYNTHETIC_FILE_NAME = 'SYNTHETIC-123456789-statement.csv'

/**
 * The assistant fixture plus a newest row paid by card 9999 with no
 * category (a question), so its bank text and card suffix would reach a
 * batch's view if nothing gated them.
 */
export function syntheticCardCsv(): Buffer {
  const [header, ...lines] = assistantCsv().toString('utf8').trimEnd().split('\n')
  const row = `11 Oct 26,-7.50,123456789,,EFTPOS DEBIT,${SYNTHETIC_CARD_TEXT} 70000000999,4992.50,Uncategorised,,11 Oct 26`
  return Buffer.from([header, row, ...lines].join('\n') + '\n', 'utf8')
}

/**
 * Keys holding text from the bank (or derived from it) anywhere in an
 * import tool's answer: only a grant with the `import` scope gets them.
 * (A row's `payee`, read from its bank text, is checked where it sits: a
 * candidate's `payee` is the ledger's own, as every read tool shows it.)
 */
export const BANK_TEXT_KEYS = [
  'bankText',
  'bankMerchant',
  'bankCategory',
  'cardSuffix',
  'fileName',
] as const

/** Fragments of the bank's text and the file name that must not leak without `import`. */
export const BANK_TEXT_FRAGMENTS = [
  'V9999',
  'V1111',
  'V2222',
  'SYNTHETIC',
  '123456789',
  '70000000',
  'A3000000001',
  'FRESHCO',
  'RIVERSIDE',
  'SAMPLE EMPLOYER',
]

/** What the three read-scope import tools answer about `batchId`. */
export async function importReads(mcp: McpTestClient, batchId: number) {
  const list = await mcp.call('list_import_batches')
  const detail = await mcp.call('get_import_batch', { batchId, limit: 200 })
  const preview = await mcp.call('preview_import_confirmation', { batchId })
  return {
    list_import_batches: list,
    get_import_batch: detail,
    preview_import_confirmation: preview,
  }
}
