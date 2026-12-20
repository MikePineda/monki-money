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
    // Outside the window, below the total, more than 3% above it, income: never offered.
    await TransactionFactory.merge({ ...base, date: '2026-09-29' }).create()
    await TransactionFactory.merge({ ...base, date: '2026-10-07' }).create()
    await TransactionFactory.merge({ ...base, date: '2026-10-03', amountCents: -4_999 }).create()
    await TransactionFactory.merge({ ...base, date: '2026-10-03', amountCents: -5_151 }).create()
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

  test('test_matches_offer_pending_holds_after_posted_rows_at_the_same_distance', async ({
    client,
    assert,
  }) => {
    const { owner, household, accounts } = await createHousehold({ accounts: [{}] })
    const base = { householdId: household.id, accountId: accounts[0].id, amountCents: -5_000 }
    const hold = await TransactionFactory.merge({ ...base, date: '2026-10-03' })
      .apply('imported')
      .apply('pending')
      .create()
    const posted = await TransactionFactory.merge({ ...base, date: '2026-10-03' })
      .apply('imported')
      .create()
    const fartherPosted = await TransactionFactory.merge({ ...base, date: '2026-10-05' })
      .apply('imported')
      .create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 5_000, date: '2026-10-03' })
      .actingAs(owner)

    response.assertStatus(200)
    // Date distance first; at the same distance the posted row before the hold.
    assert.deepEqual(
      response.body().data.map((row: any) => row.id),
      [posted.id, hold.id, fartherPosted.id]
    )
    response.assertBodyContains({ data: [{ id: posted.id }, { id: hold.id, status: 'pending' }] })
  })

  test('test_matches_offer_rows_up_to_three_percent_above_the_total_after_every_exact_match', async ({
    client,
    assert,
  }) => {
    const { owner, household, accounts } = await createHousehold({ accounts: [{}] })
    const base = { householdId: household.id, accountId: accounts[0].id, date: '2026-10-03' }
    const surcharged = await TransactionFactory.merge({ ...base, amountCents: -10_300 })
      .apply('imported')
      .create()
    const smallSurcharge = await TransactionFactory.merge({
      ...base,
      date: '2026-10-04',
      amountCents: -10_150,
    }).create()
    const surchargedHold = await TransactionFactory.merge({ ...base, amountCents: -10_100 })
      .apply('imported')
      .apply('pending')
      .create()
    const exactFarther = await TransactionFactory.merge({
      ...base,
      date: '2026-10-06',
      amountCents: -10_000,
    }).create()
    // More than 3% above, or below the total: never offered.
    await TransactionFactory.merge({ ...base, amountCents: -10_301 }).create()
    await TransactionFactory.merge({ ...base, amountCents: -9_999 }).create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 10_000, date: '2026-10-03' })
      .actingAs(owner)

    response.assertStatus(200)
    assert.deepEqual(
      response.body().data.map((row: any) => row.id),
      [exactFarther.id, surcharged.id, surchargedHold.id, smallSurcharge.id]
    )
  })

  test('test_surcharge_matches_round_the_three_percent_down_to_whole_cents', async ({
    client,
    assert,
  }) => {
    const { owner, household, accounts } = await createHousehold({ accounts: [{}] })
    const base = { householdId: household.id, accountId: accounts[0].id, date: '2026-10-03' }
    // 3% of 1_050 is 31.5 cents: 31 is the most a surcharge may add.
    const within = await TransactionFactory.merge({ ...base, amountCents: -1_081 }).create()
    await TransactionFactory.merge({ ...base, amountCents: -1_082 }).create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 1_050, date: '2026-10-03' })
      .actingAs(owner)

    assert.deepEqual(
      response.body().data.map((row: any) => row.id),
      [within.id]
    )
  })

  test('test_surcharge_matches_keep_the_same_window_and_exclusions', async ({ client, assert }) => {
    const { owner, member, household, accounts } = await createHousehold({
      users: 2,
      accounts: [{}, {}],
    })
    await accounts[1].merge({ currencyCode: 'USD' }).save()
    const base = {
      householdId: household.id,
      accountId: accounts[0].id,
      amountCents: -10_200,
      date: '2026-10-03',
    }
    await TransactionFactory.merge(base).apply('transfer').create()
    await TransactionFactory.merge(base).apply('split').create()
    await TransactionFactory.merge({ ...base, paidByUserId: member.id, createdByUserId: member.id })
      .apply('private')
      .create()
    await TransactionFactory.merge({
      ...base,
      accountId: accounts[1].id,
      currencyCode: 'USD',
    }).create()
    await TransactionFactory.merge({ ...base, date: '2026-09-29' }).create()
    await TransactionFactory.merge({ ...base, date: '2026-10-07' }).create()
    const offered = await TransactionFactory.merge({ ...base, date: '2026-10-06' }).create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 10_000, date: '2026-10-03', currencyCode: 'AUD' })
      .actingAs(owner)

    assert.deepEqual(
      response.body().data.map((row: any) => row.id),
      [offered.id]
    )
  })

  test('test_matches_offer_at_most_five_rows_exact_ones_first', async ({ client, assert }) => {
    const { owner, household, accounts } = await createHousehold({ accounts: [{}] })
    const base = { householdId: household.id, accountId: accounts[0].id, date: '2026-10-03' }
    const surcharged = []
    for (let index = 0; index < 4; index++) {
      surcharged.push(await TransactionFactory.merge({ ...base, amountCents: -10_100 }).create())
    }
    const exact = []
    for (const date of ['2026-10-04', '2026-10-05', '2026-10-06']) {
      exact.push(await TransactionFactory.merge({ ...base, date, amountCents: -10_000 }).create())
    }

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 10_000, date: '2026-10-03' })
      .actingAs(owner)

    const ids = response.body().data.map((row: any) => row.id)
    assert.lengthOf(ids, 5)
    assert.deepEqual(
      ids.slice(0, 3),
      exact.map((row) => row.id)
    )
    // Newest first among equals.
    assert.deepEqual(ids.slice(3), [surcharged[3].id, surcharged[2].id])
  })

  test('test_matches_say_how_far_the_bank_data_reaches', async ({ client }) => {
    const { owner, member, household, accounts } = await createHousehold({
      users: 2,
      accounts: [{}, {}],
    })
    const base = { householdId: household.id, accountId: accounts[0].id, amountCents: -1_234 }
    await TransactionFactory.merge({ ...base, date: '2026-10-05' })
      .apply('imported')
      .create()
    await TransactionFactory.merge({ ...base, accountId: accounts[1].id, date: '2026-10-07' })
      .apply('imported')
      .apply('pending')
      .create()
    // Typed by hand, the partner's private bank row, another household: not the bank's reach.
    await TransactionFactory.merge({ ...base, date: '2026-10-20' }).create()
    await TransactionFactory.merge({
      ...base,
      date: '2026-10-09',
      paidByUserId: member.id,
      createdByUserId: member.id,
    })
      .apply('imported')
      .apply('private')
      .create()
    const other = await createHousehold({ accounts: [{}] })
    await TransactionFactory.merge({
      householdId: other.household.id,
      accountId: other.accounts[0].id,
      amountCents: -1_234,
      date: '2026-10-30',
    })
      .apply('imported')
      .create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 5_000, date: '2026-10-25' })
      .actingAs(owner)

    response.assertStatus(200)
    response.assertBody({ data: [], meta: { bankThrough: '2026-10-07', alreadySplit: false } })
  })

  test('test_matches_report_no_bank_date_before_anything_was_imported', async ({ client }) => {
    const { owner, household, accounts } = await createHousehold({ accounts: [{}] })
    await TransactionFactory.merge({
      householdId: household.id,
      accountId: accounts[0].id,
      amountCents: -5_000,
      date: '2026-10-03',
    }).create()

    const response = await client
      .get('/api/v1/receipts/matches')
      .qs({ totalCents: 5_000, date: '2026-10-03' })
      .actingAs(owner)

    response.assertStatus(200)
    response.assertBodyContains({ meta: { bankThrough: null } })
  })

  test('test_matches_say_when_the_matching_row_is_already_split', async ({ client, assert }) => {
    const { owner, member, household, accounts } = await createHousehold({
      users: 2,
      taxonomy: true,
      accounts: [{}],
    })
    const base = { householdId: household.id, accountId: accounts[0].id, date: '2026-10-03' }
    // The partner applied the same receipt already.
    await TransactionFactory.merge({
      ...base,
      amountCents: -5_000,
      paidByUserId: member.id,
      createdByUserId: member.id,
    })
      .apply('split')
      .create()
    const find = (totalCents: number) =>
      client
        .get('/api/v1/receipts/matches')
        .qs({ totalCents, date: '2026-10-05', currencyCode: 'AUD' })
        .actingAs(owner)

    const exact = await find(5_000)
    // 50.00 is within 3% above 48.60 and over it for 48.50.
    const surcharged = await find(4_860)
    const tooFar = await find(4_850)

    exact.assertStatus(200)
    assert.deepEqual(exact.body(), { data: [], meta: { bankThrough: null, alreadySplit: true } })
    assert.deepEqual(surcharged.body().data, [])
    assert.isTrue(surcharged.body().meta.alreadySplit)
    assert.isFalse(tooFar.body().meta.alreadySplit)
  })

  test('test_already_split_keeps_every_other_match_rule_and_the_partners_privacy', async ({
    client,
    assert,
  }) => {
    const { owner, member, household, accounts } = await createHousehold({
      users: 2,
      taxonomy: true,
      accounts: [{}, {}],
    })
    await accounts[1].merge({ currencyCode: 'USD' }).save()
    const base = {
      householdId: household.id,
      accountId: accounts[0].id,
      amountCents: -5_000,
      date: '2026-10-03',
    }
    const partners = { paidByUserId: member.id, createdByUserId: member.id }
    // Below the total, outside the window, another currency, the partner's private row.
    await TransactionFactory.merge({ ...base, amountCents: -4_999 })
      .apply('split')
      .create()
    await TransactionFactory.merge({ ...base, date: '2026-09-29' })
      .apply('split')
      .create()
    await TransactionFactory.merge({ ...base, date: '2026-10-07' })
      .apply('split')
      .create()
    await TransactionFactory.merge({ ...base, accountId: accounts[1].id, currencyCode: 'USD' })
      .apply('split')
      .create()
    await TransactionFactory.merge({ ...base, ...partners })
      .apply('split')
      .apply('private')
      .create()
    const other = await createHousehold({ taxonomy: true, accounts: [{}] })
    await TransactionFactory.merge({
      ...base,
      householdId: other.household.id,
      accountId: other.accounts[0].id,
    })
      .apply('split')
      .create()
    const find = (reader: typeof owner) =>
      client
        .get('/api/v1/receipts/matches')
        .qs({ totalCents: 5_000, date: '2026-10-03', currencyCode: 'AUD' })
        .actingAs(reader)

    const mine = await find(owner)
    const theirs = await find(member)

    mine.assertStatus(200)
    assert.isFalse(mine.body().meta.alreadySplit)
    // The private row's owner sees it.
    assert.isTrue(theirs.body().meta.alreadySplit)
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
