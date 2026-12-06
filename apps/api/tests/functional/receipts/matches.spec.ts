import { test } from '@japa/runner'
import { createHousehold } from '#tests/helpers/household'
import { categoryBySlug } from '#tests/helpers/ledger'
import { TransactionFactory } from '#database/factories/transaction_factory'

/**
 * `GET /receipts/matches?totalCents=&date=`: the expenses already in the
 * ledger a scanned receipt probably belongs to, so the scanner offers them
 * before saving a second row.
 */
test.group('Receipts: matches', () => {
  test('test_scan_offers_the_bank_row_instead_of_a_new_transaction', async ({ client, assert }) => {
    const { owner, household, accounts } = await createHousehold({ accounts: [{}] })
    const base = { householdId: household.id, accountId: accounts[0].id, amountCents: -5_000 }
    const bank = await TransactionFactory.merge({ ...base, date: '2026-10-04', payee: 'Grocer' })
      .apply('imported')
      .create()
    const handTyped = await TransactionFactory.merge({ ...base, date: '2026-10-01' }).create()
    // Outside the window, another amount, income: never offered.
    await TransactionFactory.merge({ ...base, date: '2026-09-29' }).create()
    await TransactionFactory.merge({ ...base, date: '2026-10-07' }).create()
    await TransactionFactory.merge({ ...base, date: '2026-10-03', amountCents: -5_001 }).create()
    await TransactionFactory.merge({ ...base, date: '2026-10-03', amountCents: 5_000 })
      .apply('income')
      .create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 5_000, date: '2026-10-03' })
      .actingAs(owner)

    response.assertStatus(200)
    // Closest date first.
    assert.deepEqual(
      response.body().data.map((row: any) => row.id),
      [bank.id, handTyped.id]
    )
    response.assertBodyContains({
      data: [{ id: bank.id, payee: 'Grocer', amountCents: -5_000, source: 'import' }],
    })
  })

  test('test_matches_skip_transfers_payslip_lines_split_rows_and_private_rows', async ({
    client,
    assert,
  }) => {
    const { owner, member, household, accounts } = await createHousehold({
      users: 2,
      taxonomy: true,
      accounts: [{}, {}],
    })
    const groceries = await categoryBySlug(household.id, 'groceries')
    const base = {
      householdId: household.id,
      accountId: accounts[0].id,
      amountCents: -5_000,
      date: '2026-10-03',
    }
    await TransactionFactory.merge(base).apply('transfer').create()
    await TransactionFactory.merge(base).apply('split').create()
    await TransactionFactory.merge({ ...base, paidByUserId: member.id, createdByUserId: member.id })
      .apply('private')
      .create()
    const payslip = await client
      .post('/api/v1/payslips')
      .json({
        accountId: accounts[0].id,
        date: '2026-10-03',
        grossCents: 100_000,
        deductions: [{ categoryId: groceries.id, amountCents: 5_000 }],
        toAccountId: accounts[1].id,
      })
      .actingAs(owner)
    payslip.assertStatus(201)
    const mine = await TransactionFactory.merge({
      ...base,
      paidByUserId: owner.id,
      createdByUserId: owner.id,
    })
      .apply('private')
      .create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 5_000, date: '2026-10-03' })
      .actingAs(owner)

    response.assertStatus(200)
    assert.deepEqual(
      response.body().data.map((row: any) => row.id),
      [mine.id]
    )
  })

  test('test_matches_validate_the_total_and_the_date', async ({ client }) => {
    const { owner } = await createHousehold()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 0, date: '3 October' })
      .actingAs(owner)

    response.assertStatus(422)
    response.assertBodyContains({ errors: [{ field: 'totalCents' }, { field: 'date' }] })
  })

  test('test_matches_leave_out_pending_holds', async ({ client, assert }) => {
    const { owner, household, accounts } = await createHousehold({ accounts: [{}] })
    const base = {
      householdId: household.id,
      accountId: accounts[0].id,
      amountCents: -5_000,
      date: '2026-10-03',
    }
    // A hold can be replaced by a posted row with another amount: never a target.
    await TransactionFactory.merge(base).apply('imported').apply('pending').create()
    const posted = await TransactionFactory.merge(base).apply('imported').create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 5_000, date: '2026-10-03' })
      .actingAs(owner)

    response.assertStatus(200)
    assert.deepEqual(
      response.body().data.map((row: any) => row.id),
      [posted.id]
    )
  })

  test('test_matches_only_offer_rows_in_the_receipts_currency', async ({ client, assert }) => {
    const { owner, household, accounts } = await createHousehold({ accounts: [{}, {}] })
    await accounts[1].merge({ currencyCode: 'USD' }).save()
    const base = { householdId: household.id, amountCents: -5_000, date: '2026-10-03' }
    const aud = await TransactionFactory.merge({ ...base, accountId: accounts[0].id }).create()
    const usd = await TransactionFactory.merge({
      ...base,
      accountId: accounts[1].id,
      currencyCode: 'USD',
    }).create()
    const find = (currencyCode: string) =>
      client
        .get('/api/v1/receipts/matches')
        .qs({ totalCents: 5_000, date: '2026-10-03', currencyCode })
        .actingAs(owner)

    const inUsd = await find('USD')
    const inAud = await find('AUD')

    inUsd.assertStatus(200)
    assert.deepEqual(
      inUsd.body().data.map((row: any) => row.id),
      [usd.id]
    )
    assert.deepEqual(
      inAud.body().data.map((row: any) => row.id),
      [aud.id]
    )
    const invalid = await find('dollars')
    invalid.assertStatus(422)
    invalid.assertBodyContains({ errors: [{ field: 'currencyCode' }] })
  })
})
