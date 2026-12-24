import { test } from '@japa/runner'
import Account from '#models/account'
import Category from '#models/category'
import Transfer from '#models/transfer'
import Transaction from '#models/transaction'
import drive from '@adonisjs/drive/services/main'
import limiter from '@adonisjs/limiter/services/main'
import { uploadCsv } from '#tests/helpers/imports'
import { connectWriter } from '#tests/helpers/mcp_write'
import { categoryBySlug, freezeClock } from '#tests/helpers/ledger'
import {
  assistantAnswers,
  assistantCsv,
  importHousehold,
  type ImportHome,
} from '#tests/helpers/mcp_import'

const TODAY = '2026-10-15T09:00:00+10:00'

/**
 * Parity: the same bank file and the same answers, once through the web's
 * endpoints and once through the assistant's import tools (in a twin
 * household), leave the same ledger and the same transfers.
 */

async function answersFor(home: ImportHome, batchId: number) {
  const [groceries, salary] = await Promise.all([
    categoryBySlug(home.household.id, 'groceries'),
    categoryBySlug(home.household.id, 'salary'),
  ])
  return assistantAnswers(home, batchId, { groceries: groceries.id, salary: salary.id })
}

/** The household's ledger as comparable facts (ids and households left out). */
async function ledgerOf(home: ImportHome) {
  const accounts = await Account.query().where('household_id', home.household.id)
  const accountName = new Map(accounts.map((account) => [account.id, account.name]))
  const categories = await Category.query().where('household_id', home.household.id)
  const slug = new Map(categories.map((category) => [category.id, category.slug]))
  const users = new Map(home.users.map((user, index) => [user.id, `user${index}`]))
  const rows = await Transaction.query()
    .where('household_id', home.household.id)
    .preload('splits')
    .orderBy('date')
    .orderBy('amount_cents')
    .orderBy('id')
  return rows.map((row) => ({
    account: accountName.get(row.accountId),
    kind: row.kind,
    amountCents: row.amountCents,
    date: row.date,
    bankDate: row.bankDate,
    payee: row.payee,
    category: row.categoryId === null ? null : slug.get(row.categoryId),
    splits: row.splits.map((line) => [slug.get(line.categoryId!), line.amountCents]),
    status: row.status,
    source: row.source,
    paidBy: row.paidByUserId === null ? null : users.get(row.paidByUserId),
    rawDescription: row.rawDescription,
    isTransferLeg: row.transferId !== null,
    needsReview: row.needsReview,
  }))
}

async function transfersOf(home: ImportHome) {
  const accounts = await Account.query().where('household_id', home.household.id)
  const accountName = new Map(accounts.map((account) => [account.id, account.name]))
  const transfers = await Transfer.query().where('household_id', home.household.id).orderBy('id')
  const legsOf = []
  for (const transfer of transfers) {
    const legs = await Transaction.query().where('transfer_id', transfer.id).orderBy('amount_cents')
    legsOf.push(legs.map((leg) => [accountName.get(leg.accountId), leg.amountCents, leg.date]))
  }
  return legsOf
}

test.group('MCP: an import through the assistant equals one through the app', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    void limiter.clear()
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_same_file_and_answers_give_the_same_ledger_through_web_and_assistant', async ({
    client,
    assert,
  }) => {
    // Through the web: upload, answer the rows, confirm.
    const web = await importHousehold()
    const upload = await uploadCsv(client, web.owner, assistantCsv())
    upload.assertStatus(201)
    const webBatchId = upload.body().data[0].id
    const patched = await client
      .patch(`/api/v1/imports/${webBatchId}/rows`)
      .json({ changes: await answersFor(web, webBatchId) })
      .actingAs(web.owner)
    patched.assertStatus(200)
    const confirmed = await client.post(`/api/v1/imports/${webBatchId}/confirm`).actingAs(web.owner)
    confirmed.assertStatus(200)

    // Through the assistant, in a twin household.
    const chat = await importHousehold()
    const { mcp } = await connectWriter(chat, chat.owner, ['read', 'import'])
    const staged = await mcp.data('upload_import', {
      csvText: assistantCsv().toString('utf8'),
      fileName: 'export.csv',
    })
    const chatBatchId = staged.batches[0].batch.id
    await mcp.data('answer_import_questions', {
      batchId: chatBatchId,
      changes: await answersFor(chat, chatBatchId),
    })
    const preview = await mcp.data('preview_import_confirmation', { batchId: chatBatchId })
    assert.isTrue(preview.canConfirm)
    const result = await mcp.data('confirm_import_batch', {
      batchId: chatBatchId,
      stateToken: preview.stateToken,
    })
    await mcp.close()

    const webResult = confirmed.body().data
    assert.deepEqual(
      {
        created: result.created,
        matched: result.matched,
        ignored: result.ignored,
        transfers: result.transfers,
        remaining: result.remaining,
        status: result.status,
      },
      {
        created: webResult.created,
        matched: webResult.matched,
        ignored: webResult.ignored,
        transfers: webResult.transfers,
        remaining: webResult.remaining,
        status: webResult.status,
      }
    )
    assert.equal(preview.wouldCreate, webResult.created)
    assert.equal(preview.wouldMatch, webResult.matched)
    assert.equal(preview.wouldIgnore, webResult.ignored)
    assert.equal(preview.wouldTransfer, webResult.transfers)

    const webLedger = await ledgerOf(web)
    // The answers took: the deli is groceries with its payee, the salary is income.
    assert.deepInclude(
      webLedger.map((row) => [row.payee, row.category, row.amountCents]),
      ['Riverside Deli', 'groceries', -2_910]
    )
    assert.include(
      webLedger.filter((row) => row.amountCents === 250_000).map((row) => row.category),
      'salary'
    )
    assert.isAbove(webLedger.length, 5)
    assert.deepEqual(await ledgerOf(chat), webLedger)
    const webTransfers = await transfersOf(web)
    assert.lengthOf(webTransfers, 1)
    assert.deepEqual(await transfersOf(chat), webTransfers)
  })
})
