import { test } from '@japa/runner'
import type User from '#models/user'
import Account from '#models/account'
import Transfer from '#models/transfer'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import type { ApiClient } from '@japa/api-client'
import drive from '@adonisjs/drive/services/main'
import { freezeClock } from '#tests/helpers/ledger'
import { AccountFactory } from '#database/factories/account_factory'
import { BankHistory, type Movement } from '#tests/helpers/nab_history'
import { EVERYDAY_NUMBER, countOf, nabHousehold, uploadCsv } from '#tests/helpers/imports'

/**
 * The household's real shape, with synthetic values: a joint everyday
 * account at the bank sends internal transfers to four savings accounts.
 * Two belong to the importing member and have exports (A and B, imported
 * into NEW accounts); two belong to the other member and will never be
 * exported (C and D, unknown to the app). The app knew one savings
 * account, so the first everyday import filed all 34 transfers there: 6 for
 * A, 6 for B, 22 for C and D that stay there for good. Both sides of each
 * transfer carry the bank's reference (`ONLINE <letter><ten digits> <memo>`).
 */

const TODAY = '2026-12-01T09:00:00+10:00'
const FIRST_EXPORT = { from: '2026-02-01', to: '2026-09-26' }
const SAVINGS_EXPORT = { from: '2026-01-20', to: '2026-09-30' }

type Destination = 'a' | 'b' | 'c' | 'd'

interface InternalTransfer {
  date: string
  cents: number
  to: Destination
  /** The savings side's date, when the bank shows it later. */
  savingsDate?: string
}

const MEMOS: Record<Destination, string> = {
  a: 'Emergency',
  b: 'Bills',
  c: 'Partner saver',
  d: 'Partner trip',
}
const NUMBERS = { a: '111000111', b: '222000222' } as const

const TRANSFERS: InternalTransfer[] = [
  // A: monthly, one shown by the savings bank two days later.
  { date: '2026-02-12', cents: 10_000, to: 'a' },
  { date: '2026-03-12', cents: 10_500, to: 'a', savingsDate: '2026-03-14' },
  { date: '2026-04-12', cents: 11_000, to: 'a' },
  { date: '2026-06-12', cents: 11_500, to: 'a' },
  { date: '2026-07-12', cents: 12_000, to: 'a' },
  // B: monthly.
  { date: '2026-02-18', cents: 8_000, to: 'b' },
  { date: '2026-03-18', cents: 8_300, to: 'b' },
  { date: '2026-04-18', cents: 8_600, to: 'b' },
  { date: '2026-06-18', cents: 8_900, to: 'b' },
  { date: '2026-07-18', cents: 9_200, to: 'b' },
  // One amount to A and to B on one day.
  { date: '2026-05-15', cents: 15_000, to: 'a' },
  { date: '2026-05-15', cents: 15_000, to: 'b' },
  // C and D: 22 transfers, some the same amount as an A or B one a day apart.
  ...Array.from({ length: 11 }, (_, index) => ({
    date: `2026-${String(index % 8 === 0 ? 2 : (index % 8) + 2).padStart(2, '0')}-${String(
      index < 8 ? 11 : 25
    ).padStart(2, '0')}`,
    cents: index === 0 ? 10_000 : 5_000 + index * 175,
    to: 'c' as const,
  })),
  ...Array.from({ length: 11 }, (_, index) => ({
    date: `2026-${String(index % 8 === 0 ? 2 : (index % 8) + 2).padStart(2, '0')}-${String(
      index < 8 ? 19 : 27
    ).padStart(2, '0')}`,
    cents: index === 0 ? 8_000 : 4_000 + index * 155,
    to: 'd' as const,
  })),
]

/** Every transfer has its own reference, shared by its two sides. */
function reference(transfer: InternalTransfer) {
  return `C${String(TRANSFERS.indexOf(transfer) + 1).padStart(10, '0')}`
}

function details(transfer: InternalTransfer) {
  return `ONLINE ${reference(transfer)} ${MEMOS[transfer.to]}`
}

function everydayHistory(): BankHistory {
  const movements: Movement[] = []
  for (let month = 2; month <= 9; month++) {
    const mm = String(month).padStart(2, '0')
    movements.push({
      date: `2026-${mm}-01`,
      amountCents: 450_000,
      type: 'INTER-BANK CREDIT',
      details: 'ACME PAYROLL Acme Widgets Pt CARDHOLDER TWO',
      category: 'Income',
    })
  }
  for (const transfer of TRANSFERS) {
    movements.push({
      date: transfer.date,
      amountCents: -transfer.cents,
      type: 'TRANSFER DEBIT',
      details: details(transfer),
      category: 'Internal transfers',
    })
  }
  return new BankHistory(EVERYDAY_NUMBER, 100_000, movements)
}

function savingsHistory(target: 'a' | 'b'): BankHistory {
  const movements: Movement[] = TRANSFERS.filter((transfer) => transfer.to === target).map(
    (transfer) => ({
      date: transfer.savingsDate ?? transfer.date,
      amountCents: transfer.cents,
      type: 'TRANSFER CREDIT',
      details: details(transfer),
      category: 'Internal transfers',
    })
  )
  for (const date of ['2026-03-31', '2026-06-30', '2026-09-30']) {
    movements.push({
      date,
      amountCents: target === 'a' ? 412 : 233,
      type: 'INTEREST PAID',
      details: 'INTEREST PAID',
      category: 'Interest',
    })
  }
  return new BankHistory(NUMBERS[target], target === 'a' ? 250_000 : 40_000, movements)
}

const EVERYDAY = everydayHistory()
const SAVINGS = { a: savingsHistory('a'), b: savingsHistory('b') }
const NEVER_EXPORTED = TRANSFERS.filter((transfer) => transfer.to === 'c' || transfer.to === 'd')

async function showRows(client: ApiClient, user: User, batchId: number): Promise<any[]> {
  const detail = await client.get(`/api/v1/imports/${batchId}`).actingAs(user)
  detail.assertStatus(200)
  return detail.body().data.rows
}

function confirm(client: ApiClient, user: User, batchId: number, decisions: object[] = []) {
  return client.post(`/api/v1/imports/${batchId}/confirm`).json({ decisions }).actingAs(user)
}

async function ledgerSum(accountId: number) {
  const rows = await Transaction.query().where('account_id', accountId)
  return rows.reduce((total, row) => total + row.amountCents, 0)
}

/** The first everyday import: every transfer filed under savings, `Bills` by a person. */
async function production(client: ApiClient, assert: any) {
  const home = await nabHousehold()
  await AccountFactory.merge({
    householdId: home.household.id,
    name: 'Cash',
    kind: 'cash',
    institution: null,
  }).create()
  const upload = await uploadCsv(
    client,
    home.owner,
    EVERYDAY.export(FIRST_EXPORT.from, FIRST_EXPORT.to)
  )
  upload.assertStatus(201)
  const batch = upload.body().data[0]
  const rows = await showRows(client, home.owner, batch.id)
  const bills = rows.filter((row) => row.description.endsWith(MEMOS.b))
  const done = await confirm(
    client,
    home.owner,
    batch.id,
    bills.map((row) => ({
      rowId: row.id,
      resolution: 'transfer_leg',
      transferAccountId: home.savings.id,
    }))
  )
  done.assertStatus(200)
  assert.isTrue(done.body().data.reconciliation.balanced)
  const legs = await Transaction.query()
    .where('account_id', home.savings.id)
    .where('kind', 'transfer')
  assert.lengthOf(legs, 34, 'every transfer filed under savings')
  return home
}

/** The leg of `transfer` filed under savings by the first import. */
async function legOf(householdId: number, transfer: InternalTransfer) {
  const everydayLeg = await Transaction.query()
    .where('household_id', householdId)
    .where('raw_description', details(transfer))
    .firstOrFail()
  return Transaction.query()
    .where('transfer_id', everydayLeg.transferId!)
    .whereNot('id', everydayLeg.id)
    .firstOrFail()
}

test.group('Imports: savings exports beside transfers that will never be exported', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_both_savings_exports_claim_their_legs_and_leave_the_never_exported_ones', async ({
    client,
    assert,
  }) => {
    const home = await production(client, assert)
    const transfersBefore = await countOf(Transfer.query().where('household_id', home.household.id))
    const everydayBefore = await ledgerSum(home.everyday.id)
    const untouched = await Promise.all(
      NEVER_EXPORTED.map(async (transfer) => {
        const leg = await legOf(home.household.id, transfer)
        return leg.serialize()
      })
    )
    const accounts: Record<'a' | 'b', number> = { a: 0, b: 0 }

    for (const target of ['a', 'b'] as const) {
      const created = await client
        .post('/api/v1/accounts')
        .json({ name: `Saver ${target}`, kind: 'savings', institution: 'NAB' })
        .actingAs(home.owner)
      created.assertStatus(201)
      accounts[target] = created.body().data.id
      const upload = await uploadCsv(
        client,
        home.owner,
        SAVINGS[target].export(SAVINGS_EXPORT.from, SAVINGS_EXPORT.to),
        { accountId: accounts[target] }
      )
      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const rows = await showRows(client, home.owner, batch.id)

      // Every transfer row claims its own leg by reference: nobody is asked,
      // not for the two equal transfers of one day, not across two days.
      for (const transfer of TRANSFERS.filter((candidate) => candidate.to === target)) {
        const row = rows.find((candidate) => candidate.description === details(transfer))
        assert.include(row, { resolution: 'auto_matched' }, reference(transfer))
        assert.include(row.reasons, 'transfer_filed_elsewhere')
        assert.notInclude(row.reasons, 'transfer_rule_unproven', 'the reference settled it')
        assert.isFalse(row.needsReview)
        const leg = await legOf(home.household.id, transfer)
        assert.equal(row.match.transactionId, leg.id)
      }
      assert.lengthOf(
        rows.filter((row) => row.resolution === 'needs_confirmation'),
        0,
        `${target}: zero prompts`
      )
      assert.isTrue(batch.reconciliation.balanced, `${target}: the review already balances`)

      const done = await confirm(client, home.owner, batch.id)

      done.assertStatus(200)
      // Only `Bills` had a rule (a person's), and only B's legs carry it.
      const retargetedRuleCount = target === 'b' ? 1 : 0
      assert.deepInclude(done.body().data.reconciliation, {
        expectedBalanceCents: SAVINGS[target].balanceOn(SAVINGS_EXPORT.to),
        computedBalanceCents: SAVINGS[target].balanceOn(SAVINGS_EXPORT.to),
        balanced: true,
        retargetedRuleCount,
      })
      const reloaded = await client.get(`/api/v1/imports/${batch.id}`).actingAs(home.owner)
      assert.deepInclude(reloaded.body().data.reconciliation, {
        balanced: true,
        retargetedRuleCount,
      })
    }

    // The 22 legs that will never have an export stay exactly as they were.
    for (const [index, transfer] of NEVER_EXPORTED.entries()) {
      const leg = await legOf(home.household.id, transfer)
      assert.deepEqual(leg.serialize(), untouched[index], reference(transfer))
    }
    assert.equal(
      await ledgerSum(home.savings.id),
      NEVER_EXPORTED.reduce((total, transfer) => total + transfer.cents, 0),
      'the existing savings account keeps the never-exported legs only'
    )
    for (const target of ['a', 'b'] as const) {
      const account = await Account.findOrFail(accounts[target])
      assert.equal(
        account.openingBalanceCents + (await ledgerSum(account.id)),
        SAVINGS[target].balanceOn(SAVINGS_EXPORT.to),
        `${target} ledger == bank, to the cent`
      )
    }
    const everyday = await Account.findOrFail(home.everyday.id)
    assert.equal(await ledgerSum(everyday.id), everydayBefore, 'everyday untouched')
    assert.equal(
      everyday.openingBalanceCents + everydayBefore,
      EVERYDAY.balanceOn(FIRST_EXPORT.to),
      'everyday ledger == bank'
    )
    assert.equal(
      await countOf(Transfer.query().where('household_id', home.household.id)),
      transfersBefore,
      'never a second transfer'
    )
    // The rule a person taught for `Bills` follows the account the bank proved.
    const rule = await MerchantRule.query()
      .where('household_id', home.household.id)
      .where('match_type', 'merchant')
      .where('pattern', 'bills')
      .firstOrFail()
    assert.equal(rule.transferAccountId, accounts.b)
  })
  test('test_a_learned_rule_asks_a_person_on_the_first_import_of_an_everyday_account', async ({
    client,
    assert,
  }) => {
    const home = await production(client, assert)
    // Created as the upload's "new account" used to: everyday kind, never imported.
    const created = await client
      .post('/api/v1/accounts')
      .json({
        name: 'Saver b',
        kind: 'transaction',
        institution: 'NAB',
        externalAccountNumber: NUMBERS.b,
      })
      .actingAs(home.owner)
    created.assertStatus(201)
    const late: Movement = {
      date: '2026-10-05',
      amountCents: 7_700,
      type: 'TRANSFER CREDIT',
      details: `ONLINE C0000000999 ${MEMOS.b}`,
      category: 'Internal transfers',
    }
    const history = new BankHistory(NUMBERS.b, 40_000, [...SAVINGS.b.movements, late])
    const transfersBefore = await countOf(Transfer.query().where('household_id', home.household.id))
    const savingsBefore = await ledgerSum(home.savings.id)

    const upload = await uploadCsv(client, home.owner, history.export('2026-01-20', '2026-10-10'))

    upload.assertStatus(201)
    const batch = upload.body().data[0]
    assert.equal(batch.accountId, created.body().data.id, 'mapped by number')
    const rows = await showRows(client, home.owner, batch.id)
    const row = rows.find((candidate) => candidate.description === late.details)
    // The `bills` rule was learned on the everyday memo and names savings:
    // nothing there proves this credit, so a person decides.
    assert.include(row, { resolution: 'needs_confirmation', needsReview: true })
    assert.include(row.reasons, 'transfer_rule_unproven')
    const blocked = await confirm(client, home.owner, batch.id)
    blocked.assertStatus(422)
    blocked.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })

    const done = await confirm(client, home.owner, batch.id, [
      { rowId: row.id, resolution: 'new', categoryId: null },
    ])

    done.assertStatus(200)
    assert.isTrue(done.body().data.reconciliation.balanced)
    assert.equal(
      await countOf(Transfer.query().where('household_id', home.household.id)),
      transfersBefore,
      'no phantom transfer'
    )
    const claimed = TRANSFERS.filter((transfer) => transfer.to === 'b')
    assert.equal(
      await ledgerSum(home.savings.id),
      savingsBefore - claimed.reduce((total, transfer) => total + transfer.cents, 0),
      'savings loses exactly the claimed legs, no phantom one'
    )
  })
  test('test_parked_legs_are_offered_whatever_the_spelling_of_the_bank')
    .with(['National Australia Bank', '  nab  ', 'NATIONAL AUSTRALIA BANK'])
    .run(async ({ client, assert }, institution) => {
      const home = await production(client, assert)
      const created = await client
        .post('/api/v1/accounts')
        .json({ name: 'Saver a', kind: 'savings', institution })
        .actingAs(home.owner)
      created.assertStatus(201)

      const upload = await uploadCsv(
        client,
        home.owner,
        SAVINGS.a.export(SAVINGS_EXPORT.from, SAVINGS_EXPORT.to),
        { accountId: created.body().data.id }
      )

      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const rows = await showRows(client, home.owner, batch.id)
      for (const transfer of TRANSFERS.filter((candidate) => candidate.to === 'a')) {
        const row = rows.find((candidate) => candidate.description === details(transfer))
        assert.include(row, { resolution: 'auto_matched' }, reference(transfer))
        assert.include(row.reasons, 'transfer_filed_elsewhere')
      }
      assert.isTrue(batch.reconciliation.balanced)
    })
  test('test_a_proven_claim_keeps_a_rule_whose_memo_also_names_a_never_exported_account', async ({
    client,
    assert,
  }) => {
    // Both members type `Emergency`: two transfers to A, two to the other
    // member's never-exported saver. A person filed all four under savings.
    const shared = [
      { date: '2026-02-12', cents: 10_000, ref: 'D0000000001', mine: true },
      { date: '2026-03-12', cents: 10_500, ref: 'D0000000002', mine: true },
      { date: '2026-02-14', cents: 6_000, ref: 'D0000000003', mine: false },
      { date: '2026-03-14', cents: 6_500, ref: 'D0000000004', mine: false },
    ]
    const memo = (transfer: (typeof shared)[number]) => `ONLINE ${transfer.ref} Emergency`
    const everyday = new BankHistory(EVERYDAY_NUMBER, 100_000, [
      {
        date: '2026-02-01',
        amountCents: 450_000,
        type: 'INTER-BANK CREDIT',
        details: 'ACME PAYROLL Acme Widgets Pt CARDHOLDER TWO',
        category: 'Income',
      },
      ...shared.map((transfer) => ({
        date: transfer.date,
        amountCents: -transfer.cents,
        type: 'TRANSFER DEBIT',
        details: memo(transfer),
        category: 'Internal transfers',
      })),
    ])
    const saverA = new BankHistory(
      NUMBERS.a,
      250_000,
      shared
        .filter((transfer) => transfer.mine)
        .map((transfer) => ({
          date: transfer.date,
          amountCents: transfer.cents,
          type: 'TRANSFER CREDIT',
          details: memo(transfer),
          category: 'Internal transfers',
        }))
    )
    const home = await nabHousehold()
    const first = await uploadCsv(client, home.owner, everyday.export('2026-02-01', '2026-03-31'))
    first.assertStatus(201)
    const firstBatch = first.body().data[0]
    const firstRows = await showRows(client, home.owner, firstBatch.id)
    const taught = await confirm(
      client,
      home.owner,
      firstBatch.id,
      firstRows
        .filter((row) => row.description.endsWith('Emergency'))
        .map((row) => ({
          rowId: row.id,
          resolution: 'transfer_leg',
          transferAccountId: home.savings.id,
        }))
    )
    taught.assertStatus(200)
    const rule = await MerchantRule.query()
      .where('household_id', home.household.id)
      .where('match_type', 'merchant')
      .where('pattern', 'emergency')
      .firstOrFail()
    assert.equal(rule.transferAccountId, home.savings.id)
    const created = await client
      .post('/api/v1/accounts')
      .json({ name: 'Saver a', kind: 'savings', institution: 'NAB' })
      .actingAs(home.owner)
    created.assertStatus(201)

    const upload = await uploadCsv(client, home.owner, saverA.export('2026-02-01', '2026-03-31'), {
      accountId: created.body().data.id,
    })
    upload.assertStatus(201)
    const batch = upload.body().data[0]
    const rows = await showRows(client, home.owner, batch.id)
    assert.isTrue(
      rows.every((row) => row.resolution === 'auto_matched'),
      'proven by reference'
    )
    const done = await confirm(client, home.owner, batch.id)

    done.assertStatus(200)
    assert.include(done.body().data.reconciliation, { balanced: true, retargetedRuleCount: 0 })
    await rule.refresh()
    assert.equal(
      rule.transferAccountId,
      home.savings.id,
      "savings still holds the other member's Emergency legs: the rule stays"
    )
  })
})
