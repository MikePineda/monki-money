import { test } from '@japa/runner'
import ImportBatch from '#models/import_batch'
import ImportRow from '#models/import_row'
import Transaction from '#models/transaction'
import TransactionSplit from '#models/transaction_split'
import { createHousehold } from '#tests/helpers/household'
import { categoryBySlug } from '#tests/helpers/ledger'
import { TransactionFactory } from '#database/factories/transaction_factory'

/**
 * A scanned receipt applied to a transaction already in the ledger
 * (`PATCH /transactions/:id` with `splits`): its lines become the row's
 * split, and nothing else about the bank's row moves.
 */

async function importedRow(householdId: number, accountId: number, categoryId: number | null) {
  const transaction = await TransactionFactory.merge({
    householdId,
    accountId,
    amountCents: -5_000,
    date: '2026-10-03',
    categoryId,
    payee: null,
    status: 'cleared',
  })
    .apply('imported')
    .create()
  const batch = await ImportBatch.create({
    householdId,
    accountId,
    source: 'nab_csv',
    status: 'completed',
    fileHash: 'c'.repeat(64),
  })
  const row = await ImportRow.create({
    importBatchId: batch.id,
    householdId,
    accountId,
    rowIndex: 0,
    externalHash: 'd'.repeat(64),
    raw: {},
    bankDate: '2026-10-03',
    date: '2026-10-03',
    amountCents: -5_000,
    descriptionRaw: transaction.rawDescription ?? 'SUPERMARKET',
    descriptionNormalized: 'SUPERMARKET',
    resolution: 'new',
    reasons: [],
    transactionId: transaction.id,
  })
  return { transaction, row }
}

test.group('Receipts: apply to an existing transaction', () => {
  test('test_receipt_lines_become_the_splits_of_an_imported_transaction', async ({
    client,
    assert,
  }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const alcohol = await categoryBySlug(household.id, 'alcohol')
    const { transaction, row } = await importedRow(household.id, accounts[0].id, groceries.id)
    const before = transaction.serialize()

    const response = await client
      .patch(`/api/v1/transactions/${transaction.id}`)
      .json({
        payee: 'Synthetic Grocer',
        splits: [
          { categoryId: groceries.id, amountCents: 3_000, memo: 'Bread + milk' },
          { categoryId: alcohol.id, amountCents: 1_800, memo: 'Wine' },
          { categoryId: groceries.id, amountCents: 200, memo: null },
        ],
      })
      .actingAs(owner)

    response.assertStatus(200)
    response.assertBodyContains({
      data: {
        isSplit: true,
        categoryId: null,
        payee: 'Synthetic Grocer',
        amountCents: -5_000,
        needsReview: false,
        source: 'import',
      },
    })
    assert.deepEqual(
      response.body().data.splits.map((line: any) => [line.amountCents, line.memo]),
      [
        [-3_000, 'Bread + milk'],
        [-1_800, 'Wine'],
        [-200, null],
      ]
    )
    await transaction.refresh()
    assert.equal(transaction.accountId, before.accountId)
    assert.equal(transaction.date, before.date)
    assert.equal(transaction.bankDate, before.bankDate)
    assert.equal(transaction.amountCents, -5_000)
    assert.equal(transaction.status, 'cleared')
    assert.equal(transaction.rawDescription, before.rawDescription)
    assert.equal(transaction.paidByUserId, before.paidByUserId)
    await row.refresh()
    assert.equal(row.transactionId, transaction.id)
    assert.lengthOf(await TransactionSplit.query().where('transaction_id', transaction.id), 3)
    assert.lengthOf(await Transaction.query().where('household_id', household.id), 1)
  })

  test('test_receipt_splits_must_add_up_to_the_bank_amount', async ({ client, assert }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const { transaction } = await importedRow(household.id, accounts[0].id, groceries.id)

    const response = await client
      .patch(`/api/v1/transactions/${transaction.id}`)
      .json({
        payee: 'Synthetic Grocer',
        splits: [
          { categoryId: groceries.id, amountCents: 3_000 },
          { categoryId: groceries.id, amountCents: 1_900 },
        ],
      })
      .actingAs(owner)

    response.assertStatus(422)
    response.assertBodyContains({ errors: [{ field: 'splits', rule: 'sumMismatch' }] })
    await transaction.refresh()
    assert.isFalse(transaction.isSplit)
    assert.isNull(transaction.payee)
    assert.equal(transaction.categoryId, groceries.id)
  })

  test('test_receipt_splits_never_come_with_a_category', async ({ client }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const { transaction } = await importedRow(household.id, accounts[0].id, null)

    const response = await client
      .patch(`/api/v1/transactions/${transaction.id}`)
      .json({
        categoryId: groceries.id,
        splits: [
          { categoryId: groceries.id, amountCents: 2_500 },
          { categoryId: groceries.id, amountCents: 2_500 },
        ],
      })
      .actingAs(owner)

    response.assertStatus(422)
    response.assertBodyContains({ errors: [{ field: 'categoryId', rule: 'split' }] })
  })

  test('test_receipt_splits_are_refused_on_a_payslip_line', async ({ client, assert }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}, {}],
    })
    const tax = await categoryBySlug(household.id, 'groceries')
    const payslip = await client
      .post('/api/v1/payslips')
      .json({
        accountId: accounts[0].id,
        date: '2026-10-03',
        grossCents: 100_000,
        deductions: [{ categoryId: tax.id, amountCents: 5_000 }],
        toAccountId: accounts[1].id,
      })
      .actingAs(owner)
    payslip.assertStatus(201)
    const deduction = await Transaction.query()
      .where('payslip_id', payslip.body().data.id)
      .where('kind', 'expense')
      .firstOrFail()

    const response = await client
      .patch(`/api/v1/transactions/${deduction.id}`)
      .json({
        splits: [
          { categoryId: tax.id, amountCents: 2_500 },
          { categoryId: tax.id, amountCents: 2_500 },
        ],
      })
      .actingAs(owner)

    response.assertStatus(409)
    response.assertBodyContains({ code: 'E_PAYSLIP_LINE' })
    await deduction.refresh()
    assert.isFalse(deduction.isSplit)
  })

  test('test_receipt_splits_are_refused_on_a_transfer_leg', async ({ client }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}, {}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const leg = await TransactionFactory.merge({
      householdId: household.id,
      accountId: accounts[0].id,
      amountCents: -5_000,
    })
      .apply('transfer')
      .create()

    const response = await client
      .patch(`/api/v1/transactions/${leg.id}`)
      .json({
        splits: [
          { categoryId: groceries.id, amountCents: 2_500 },
          { categoryId: groceries.id, amountCents: 2_500 },
        ],
      })
      .actingAs(owner)

    response.assertStatus(409)
    response.assertBodyContains({ code: 'E_TRANSFER_LEG' })
  })

  test('test_receipt_splits_are_refused_on_the_partners_private_row', async ({
    client,
    assert,
  }) => {
    const { owner, member, household, accounts } = await createHousehold({
      users: 2,
      taxonomy: true,
      accounts: [{}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const secret = await TransactionFactory.merge({
      householdId: household.id,
      accountId: accounts[0].id,
      amountCents: -5_000,
      paidByUserId: member.id,
      createdByUserId: member.id,
    })
      .apply('private')
      .create()

    const response = await client
      .patch(`/api/v1/transactions/${secret.id}`)
      .json({
        splits: [
          { categoryId: groceries.id, amountCents: 2_500 },
          { categoryId: groceries.id, amountCents: 2_500 },
        ],
      })
      .actingAs(owner)

    response.assertStatus(403)
    response.assertBodyContains({ code: 'E_TRANSACTION_PRIVATE' })
    await secret.refresh()
    assert.isFalse(secret.isSplit)
  })

  test('test_applied_receipt_moves_the_month_totals_to_the_lines_categories', async ({
    client,
    assert,
  }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const alcohol = await categoryBySlug(household.id, 'alcohol')
    const { transaction } = await importedRow(household.id, accounts[0].id, groceries.id)
    const amountOf = (summary: any, categoryId: number) =>
      summary.byCategory.find((line: any) => line.categoryId === categoryId)?.amountCents ?? 0

    const month = async () => {
      const response = await client.get('/api/v1/reports/month?month=2026-10').actingAs(owner)
      return response.body().data
    }
    const before = await month()
    assert.equal(amountOf(before, groceries.id), 5_000)
    assert.equal(amountOf(before, alcohol.id), 0)

    const applied = await client
      .patch(`/api/v1/transactions/${transaction.id}`)
      .json({
        splits: [
          { categoryId: groceries.id, amountCents: 3_200 },
          { categoryId: alcohol.id, amountCents: 1_800 },
        ],
      })
      .actingAs(owner)
    applied.assertStatus(200)

    const after = await month()
    assert.equal(amountOf(after, groceries.id), 3_200)
    assert.equal(amountOf(after, alcohol.id), 1_800)
    assert.equal(after.expenseCents, before.expenseCents)
  })

  test('test_receipt_splits_never_come_with_money_fields', async ({ client, assert }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const { transaction } = await importedRow(household.id, accounts[0].id, groceries.id)
    const lines = [
      { categoryId: groceries.id, amountCents: 9_000 },
      { categoryId: groceries.id, amountCents: 900 },
    ]

    for (const money of [{ amountCents: 9_900 }, { kind: 'income' }, { amountCents: 5_000 }]) {
      const response = await client
        .patch(`/api/v1/transactions/${transaction.id}`)
        .json({ ...money, splits: lines })
        .actingAs(owner)

      response.assertStatus(422)
      response.assertBodyContains({ errors: [{ field: 'splits', rule: 'moneyFields' }] })
    }
    await transaction.refresh()
    assert.equal(transaction.amountCents, -5_000)
    assert.equal(transaction.kind, 'expense')
    assert.isFalse(transaction.isSplit)
  })

  test('test_receipt_splits_never_replace_an_existing_split', async ({ client, assert }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}],
      locale: 'es',
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const alcohol = await categoryBySlug(household.id, 'alcohol')
    const { transaction } = await importedRow(household.id, accounts[0].id, groceries.id)
    const split = await client
      .put(`/api/v1/transactions/${transaction.id}/splits`)
      .json({
        splits: [
          { categoryId: groceries.id, amountCents: 4_000 },
          { categoryId: alcohol.id, amountCents: 1_000 },
        ],
      })
      .actingAs(owner)
    split.assertStatus(200)

    const response = await client
      .patch(`/api/v1/transactions/${transaction.id}`)
      .json({
        splits: [
          { categoryId: alcohol.id, amountCents: 2_500 },
          { categoryId: alcohol.id, amountCents: 2_500 },
        ],
      })
      .actingAs(owner)

    response.assertStatus(409)
    response.assertBody({
      code: 'E_ALREADY_SPLIT',
      message: 'Este movimiento ya está dividido. Cambia sus líneas desde el movimiento',
    })
    const lines = await TransactionSplit.query()
      .where('transaction_id', transaction.id)
      .orderBy('sort_order')
    assert.deepEqual(
      lines.map((line) => [line.categoryId, line.amountCents]),
      [
        [groceries.id, -4_000],
        [alcohol.id, -1_000],
      ]
    )
  })

  test('test_receipt_on_a_flagged_pending_hold_keeps_the_flag', async ({ client }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const { transaction } = await importedRow(household.id, accounts[0].id, groceries.id)
    // The import flags a hold its bank dropped (stale): a receipt does not answer that.
    transaction.merge({ status: 'pending', needsReview: true })
    await transaction.save()

    const response = await client
      .patch(`/api/v1/transactions/${transaction.id}`)
      .json({
        splits: [
          { categoryId: groceries.id, amountCents: 2_500 },
          { categoryId: groceries.id, amountCents: 2_500 },
        ],
      })
      .actingAs(owner)

    response.assertStatus(200)
    response.assertBodyContains({ data: { isSplit: true, needsReview: true } })
  })

  test('test_one_line_receipt_on_a_flagged_pending_hold_keeps_the_flag_when_asked_to', async ({
    client,
    assert,
  }) => {
    const { owner, household, accounts } = await createHousehold({
      taxonomy: true,
      accounts: [{}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const { transaction } = await importedRow(household.id, accounts[0].id, null)
    await transaction.merge({ status: 'pending', needsReview: true }).save()

    const response = await client
      .patch(`/api/v1/transactions/${transaction.id}`)
      .json({ categoryId: groceries.id, needsReview: true })
      .actingAs(owner)

    response.assertStatus(200)
    response.assertBodyContains({
      data: { categoryId: groceries.id, isSplit: false, status: 'pending', needsReview: true },
    })
    await transaction.refresh()
    assert.isTrue(transaction.needsReview)
  })
})
