import { test } from '@japa/runner'
import drive from '@adonisjs/drive/services/main'
import Transaction from '#models/transaction'
import TransactionSplit from '#models/transaction_split'
import { categoryBySlug, freezeClock } from '#tests/helpers/ledger'
import { fixtureLines, nabCsv } from '#tests/helpers/importing'
import { nabHousehold, uploadCsv } from '#tests/helpers/imports'

/**
 * A receipt's lines on an imported row stay put when the bank sends the
 * same row again: a re-import is a duplicate, and a hold upgraded by its
 * posted copy (same amount) only gets its bank fields stamped.
 */

const TODAY = '2026-10-15T09:00:00+10:00'

async function linesOf(transaction: Transaction) {
  const lines = await TransactionSplit.query()
    .where('transaction_id', transaction.id)
    .orderBy('sort_order')
  return lines.map((line) => line.amountCents)
}

test.group('Receipts: split rows across imports', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_split_imported_row_survives_a_reimport_of_the_same_bank_row', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const groceries = await categoryBySlug(home.household.id, 'groceries')
    const alcohol = await categoryBySlug(home.household.id, 'alcohol')
    const [, postedLine] = fixtureLines('pending-then-posted.csv')
    const first = await uploadCsv(client, home.owner, nabCsv([postedLine]))
    await client.post(`/api/v1/imports/${first.body().data[0].id}/confirm`).actingAs(home.owner)
    const row = await Transaction.query().where('account_id', home.everyday.id).firstOrFail()
    const applied = await client
      .patch(`/api/v1/transactions/${row.id}`)
      .json({
        splits: [
          { categoryId: groceries.id, amountCents: 600 },
          { categoryId: alcohol.id, amountCents: 300 },
        ],
      })
      .actingAs(home.owner)
    applied.assertStatus(200)

    const again = await uploadCsv(client, home.owner, nabCsv([postedLine]))

    assert.include(again.body().data[0].counts, { duplicate: 1, new: 0 })
    await row.refresh()
    assert.isTrue(row.isSplit)
    assert.equal(row.amountCents, -900)
    assert.deepEqual(await linesOf(row), [-600, -300])
    assert.lengthOf(await Transaction.query().where('account_id', home.everyday.id), 1)
  })

  test('test_split_pending_hold_keeps_its_lines_when_upgraded_after_an_undo', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const groceries = await categoryBySlug(home.household.id, 'groceries')
    const alcohol = await categoryBySlug(home.household.id, 'alcohol')
    const [pendingLine, postedLine] = fixtureLines('pending-then-posted.csv')
    const first = await uploadCsv(client, home.owner, nabCsv([pendingLine]))
    await client.post(`/api/v1/imports/${first.body().data[0].id}/confirm`).actingAs(home.owner)
    const hold = await Transaction.query().where('account_id', home.everyday.id).firstOrFail()
    assert.equal(hold.status, 'pending')
    const split = await client
      .put(`/api/v1/transactions/${hold.id}/splits`)
      .json({
        splits: [
          { categoryId: groceries.id, amountCents: 600 },
          { categoryId: alcohol.id, amountCents: 300 },
        ],
      })
      .actingAs(home.owner)
    split.assertStatus(200)

    const second = await uploadCsv(client, home.owner, nabCsv([postedLine]))
    const batchId = second.body().data[0].id
    const detail = await client.get(`/api/v1/imports/${batchId}`).actingAs(home.owner)
    const [posted] = detail.body().data.rows
    assert.include(posted.match, { transactionId: hold.id, upgradesPending: true })
    // The review: "new" by mistake, then "Undo" (a reset back to the proposal).
    const decided = await client
      .patch(`/api/v1/imports/${batchId}/rows`)
      .json({ changes: [{ rowId: posted.id, resolution: 'new' }] })
      .actingAs(home.owner)
    decided.assertStatus(200)
    const undone = await client
      .patch(`/api/v1/imports/${batchId}/rows`)
      .json({ changes: [{ rowId: posted.id, reset: true }] })
      .actingAs(home.owner)
    undone.assertStatus(200)
    const confirm = await client.post(`/api/v1/imports/${batchId}/confirm`).actingAs(home.owner)

    confirm.assertStatus(200)
    const ledger = await Transaction.query().where('account_id', home.everyday.id)
    assert.lengthOf(ledger, 1, 'the posted copy upgraded the split hold, it did not add a row')
    assert.include(ledger[0].serialize(), {
      id: hold.id,
      status: 'cleared',
      isSplit: true,
      amountCents: -900,
    })
    assert.deepEqual(await linesOf(ledger[0]), [-600, -300])
  })

  test('test_receipt_applied_to_a_pending_hold_keeps_its_lines_when_the_posted_copy_is_confirmed', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const groceries = await categoryBySlug(home.household.id, 'groceries')
    const alcohol = await categoryBySlug(home.household.id, 'alcohol')
    const [pendingLine, postedLine] = fixtureLines('pending-then-posted.csv')
    const first = await uploadCsv(client, home.owner, nabCsv([pendingLine]))
    await client.post(`/api/v1/imports/${first.body().data[0].id}/confirm`).actingAs(home.owner)
    const hold = await Transaction.query().where('account_id', home.everyday.id).firstOrFail()
    assert.equal(hold.status, 'pending')
    // The scanner offers the hold and applies the receipt to it.
    const offered = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 900, date: hold.date })
      .actingAs(home.owner)
    assert.deepEqual(
      offered.body().data.map((row: any) => row.id),
      [hold.id]
    )
    const applied = await client
      .patch(`/api/v1/transactions/${hold.id}`)
      .json({
        splits: [
          { categoryId: groceries.id, amountCents: 600 },
          { categoryId: alcohol.id, amountCents: 300 },
        ],
      })
      .actingAs(home.owner)
    applied.assertStatus(200)

    const second = await uploadCsv(client, home.owner, nabCsv([postedLine]))
    const confirm = await client
      .post(`/api/v1/imports/${second.body().data[0].id}/confirm`)
      .actingAs(home.owner)

    confirm.assertStatus(200)
    const ledger = await Transaction.query().where('account_id', home.everyday.id)
    assert.lengthOf(ledger, 1, 'the posted copy upgraded the hold, it did not add a row')
    assert.include(ledger[0].serialize(), {
      id: hold.id,
      status: 'cleared',
      isSplit: true,
      amountCents: -900,
    })
    assert.deepEqual(await linesOf(ledger[0]), [-600, -300])
  })

  test('test_split_receipt_saved_before_the_import_is_paired_with_the_bank_row_without_a_duplicate', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const groceries = await categoryBySlug(home.household.id, 'groceries')
    const alcohol = await categoryBySlug(home.household.id, 'alcohol')
    const [, postedLine] = fixtureLines('pending-then-posted.csv')
    // Nothing found (the bank data did not reach the purchase yet): saved as new.
    const saved = await client
      .post('/api/v1/transactions')
      .json({
        accountId: home.everyday.id,
        kind: 'expense',
        date: '2026-09-26',
        amountCents: 900,
        payee: 'Kmart',
        source: 'receipt',
        splits: [
          { categoryId: groceries.id, amountCents: 600 },
          { categoryId: alcohol.id, amountCents: 300 },
        ],
      })
      .actingAs(home.owner)
    saved.assertStatus(201)
    const receiptId = saved.body().data.id

    const upload = await uploadCsv(client, home.owner, nabCsv([postedLine]))
    const batchId = upload.body().data[0].id
    const detail = await client.get(`/api/v1/imports/${batchId}`).actingAs(home.owner)
    const [row] = detail.body().data.rows
    // The matcher pairs it, or asks for a confirmation: never a silent new row.
    assert.equal(row.match.transactionId, receiptId)
    assert.oneOf(row.resolution, ['auto_matched', 'needs_confirmation'])
    if (row.resolution === 'needs_confirmation') {
      const decided = await client
        .patch(`/api/v1/imports/${batchId}/rows`)
        .json({ changes: [{ rowId: row.id, resolution: 'auto_matched' }] })
        .actingAs(home.owner)
      decided.assertStatus(200)
    }
    const confirm = await client.post(`/api/v1/imports/${batchId}/confirm`).actingAs(home.owner)

    confirm.assertStatus(200)
    const ledger = await Transaction.query().where('account_id', home.everyday.id)
    assert.lengthOf(ledger, 1, 'the bank row was paired with the receipt, not added')
    assert.include(ledger[0].serialize(), { id: receiptId, isSplit: true, amountCents: -900 })
    assert.deepEqual(await linesOf(ledger[0]), [-600, -300])
  })
})
