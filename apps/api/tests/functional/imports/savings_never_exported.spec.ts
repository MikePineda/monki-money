import { test } from '@japa/runner'
import type User from '#models/user'
import Account from '#models/account'
import Category from '#models/category'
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

/** The staged row of a batch whose details are `text`. */
async function rowWithDetails(client: ApiClient, user: User, batchId: number, text: string) {
  const rows = await showRows(client, user, batchId)
  return rows.find((row) => row.description === text)
}

/** The account the `emergency` rule named before a claim moved it (null: settled). */
async function movedFrom(home: { household: { id: number } }) {
  const rule = await emergencyRule(home)
  return rule.retargetedFromAccountId
}

/** The `emergency` rule the first import learned. */
async function emergencyRule(home: { household: { id: number } }) {
  return MerchantRule.query()
    .where('household_id', home.household.id)
    .where('match_type', 'merchant')
    .where('pattern', 'emergency')
    .firstOrFail()
}

/**
 * Both members type `Emergency`; A's export claims the importing member's
 * two legs, and savings holds no other `Emergency` leg yet, so the rule
 * moves to A (`retargeted_from_account_id` = savings). The other member's
 * later transfers with the same memo (April, May) must ask until a person
 * chooses the account.
 */
async function movedRule(client: ApiClient, assert: any) {
  const mine = [
    { date: '2026-02-12', cents: 10_000, ref: 'D0000000001' },
    { date: '2026-03-12', cents: 10_500, ref: 'D0000000002' },
  ]
  const memo = (ref: string) => `ONLINE ${ref} Emergency`
  const debit = (date: string, cents: number, ref: string): Movement => ({
    date,
    amountCents: -cents,
    type: 'TRANSFER DEBIT',
    details: memo(ref),
    category: 'Internal transfers',
  })
  const partners = debit('2026-04-14', 6_000, 'D0000000003')
  const later = debit('2026-05-14', 6_500, 'D0000000004')
  const everyday = new BankHistory(EVERYDAY_NUMBER, 100_000, [
    {
      date: '2026-02-01',
      amountCents: 450_000,
      type: 'INTER-BANK CREDIT',
      details: 'ACME PAYROLL Acme Widgets Pt CARDHOLDER TWO',
      category: 'Income',
    },
    ...mine.map((transfer) => debit(transfer.date, transfer.cents, transfer.ref)),
    partners,
    later,
  ])
  const saverA = new BankHistory(
    NUMBERS.a,
    250_000,
    mine.map((transfer) => ({
      date: transfer.date,
      amountCents: transfer.cents,
      type: 'TRANSFER CREDIT',
      details: memo(transfer.ref),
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
  const created = await client
    .post('/api/v1/accounts')
    .json({ name: 'Saver a', kind: 'savings', institution: 'NAB' })
    .actingAs(home.owner)
  created.assertStatus(201)
  const saverId: number = created.body().data.id
  const claim = await uploadCsv(client, home.owner, saverA.export('2026-02-01', '2026-03-31'), {
    accountId: saverId,
  })
  claim.assertStatus(201)
  const claimed = await confirm(client, home.owner, claim.body().data[0].id)
  claimed.assertStatus(200)
  assert.equal(claimed.body().data.reconciliation.retargetedRuleCount, 1)
  const rule = await emergencyRule(home)
  assert.equal(rule.transferAccountId, saverId, 'the rule follows the proven account')
  assert.equal(rule.retargetedFromAccountId, home.savings.id)
  return {
    home,
    saverId,
    everyday,
    partners,
    later,
    transfersBefore: await countOf(Transfer.query().where('household_id', home.household.id)),
    saverBefore: await ledgerSum(saverId),
  }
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
  test('test_a_rule_a_claim_moved_asks_until_a_person_confirms_one_row', async ({
    client,
    assert,
  }) => {
    const { home, saverId, everyday, partners, later, transfersBefore, saverBefore } =
      await movedRule(client, assert)

    const next = await uploadCsv(client, home.owner, everyday.export('2026-04-01', '2026-04-30'))

    next.assertStatus(201)
    const nextBatch = next.body().data[0]
    const nextRows = await showRows(client, home.owner, nextBatch.id)
    const asked = nextRows.find((row) => row.description === partners.details)
    assert.include(asked, { resolution: 'needs_confirmation', needsReview: true })
    assert.include(asked.reasons, 'transfer_rule_unproven')
    assert.equal(asked.transfer.accountId, saverId, 'proposes the new account')
    assert.deepEqual(
      asked.transfer.candidateAccountIds,
      [home.savings.id, saverId].sort((a, b) => a - b),
      'with the old one as the alternative'
    )
    const blocked = await confirm(client, home.owner, nextBatch.id)
    blocked.assertStatus(422)
    blocked.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })
    assert.equal(await ledgerSum(saverId), saverBefore, 'nothing lands in A without a person')
    assert.equal(
      await countOf(Transfer.query().where('household_id', home.household.id)),
      transfersBefore
    )

    // A person files it under savings: the rule goes back there and files alone.
    const decided = await confirm(client, home.owner, nextBatch.id, [
      { rowId: asked.id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
    ])
    decided.assertStatus(200)
    assert.equal(await ledgerSum(saverId), saverBefore)
    assert.include(await emergencyRule(home).then((rule) => rule.serialize()), {
      transferAccountId: home.savings.id,
      retargetedFromAccountId: null,
    })
    const following = await uploadCsv(
      client,
      home.owner,
      everyday.export('2026-05-01', '2026-05-31')
    )
    following.assertStatus(201)
    const followingRows = await showRows(client, home.owner, following.body().data[0].id)
    const alone = followingRows.find((row) => row.description === later.details)
    assert.include(alone, { resolution: 'transfer_leg', needsReview: false })
    assert.equal(alone.transfer.accountId, home.savings.id)
  })

  test('test_a_moved_rule_settles_when_a_person_picks_its_new_account', async ({
    client,
    assert,
  }) => {
    const { home, saverId, everyday, partners, later } = await movedRule(client, assert)
    const next = await uploadCsv(client, home.owner, everyday.export('2026-04-01', '2026-04-30'))
    next.assertStatus(201)
    const nextBatch = next.body().data[0]
    const asked = await rowWithDetails(client, home.owner, nextBatch.id, partners.details)

    const decided = await confirm(client, home.owner, nextBatch.id, [
      { rowId: asked.id, resolution: 'transfer_leg', transferAccountId: saverId },
    ])

    decided.assertStatus(200)
    assert.include(await emergencyRule(home).then((rule) => rule.serialize()), {
      transferAccountId: saverId,
      retargetedFromAccountId: null,
    })
    const following = await uploadCsv(
      client,
      home.owner,
      everyday.export('2026-05-01', '2026-05-31')
    )
    following.assertStatus(201)
    const alone = await rowWithDetails(
      client,
      home.owner,
      following.body().data[0].id,
      later.details
    )
    assert.include(alone, { resolution: 'transfer_leg', needsReview: false })
    assert.equal(alone.transfer.accountId, saverId)
  })

  test('test_a_moved_rule_keeps_asking_after_its_row_is_ignored_or_filed_as_new', async ({
    client,
    assert,
  }) => {
    for (const answer of ['ignored', 'new'] as const) {
      const { home, saverId, everyday, partners, later } = await movedRule(client, assert)
      const next = await uploadCsv(client, home.owner, everyday.export('2026-04-01', '2026-04-30'))
      next.assertStatus(201)
      const nextBatch = next.body().data[0]
      const asked = await rowWithDetails(client, home.owner, nextBatch.id, partners.details)
      const category = await Category.query()
        .where('household_id', home.household.id)
        .orderBy('id')
        .firstOrFail()
      const categoryId = category.id
      const decided = await confirm(client, home.owner, nextBatch.id, [
        answer === 'ignored'
          ? { rowId: asked.id, resolution: 'ignored' }
          : // Spending this once: a rule learned from it would call every Emergency spending.
            { rowId: asked.id, resolution: 'new', categoryId, learnRule: false },
      ])
      decided.assertStatus(200)
      const saverBefore = await ledgerSum(saverId)

      const following = await uploadCsv(
        client,
        home.owner,
        everyday.export('2026-05-01', '2026-05-31')
      )

      following.assertStatus(201)
      const row = await rowWithDetails(
        client,
        home.owner,
        following.body().data[0].id,
        later.details
      )
      assert.include(row, { resolution: 'needs_confirmation', needsReview: true }, answer)
      assert.include(row.reasons, 'transfer_rule_unproven', answer)
      assert.equal(await ledgerSum(saverId), saverBefore, `${answer}: nothing lands in A`)
      assert.equal(await movedFrom(home), home.savings.id, answer)
    }
  })

  test('test_a_moved_rule_filed_under_a_third_account_settles_there_unless_learning_is_off', async ({
    client,
    assert,
  }) => {
    for (const learnRule of [true, false]) {
      const { home, saverId, everyday, partners, later } = await movedRule(client, assert)
      const next = await uploadCsv(client, home.owner, everyday.export('2026-04-01', '2026-04-30'))
      next.assertStatus(201)
      const nextBatch = next.body().data[0]
      const asked = await rowWithDetails(client, home.owner, nextBatch.id, partners.details)

      const decided = await confirm(client, home.owner, nextBatch.id, [
        {
          rowId: asked.id,
          resolution: 'transfer_leg',
          transferAccountId: home.hnry.id,
          ...(learnRule ? {} : { learnRule: false }),
        },
      ])

      decided.assertStatus(200)
      const rule = await emergencyRule(home)
      const following = await uploadCsv(
        client,
        home.owner,
        everyday.export('2026-05-01', '2026-05-31')
      )
      following.assertStatus(201)
      const row = await rowWithDetails(
        client,
        home.owner,
        following.body().data[0].id,
        later.details
      )
      if (learnRule) {
        // The person's pick is the answer: the rule names the third account and files alone.
        assert.include(rule.serialize(), {
          transferAccountId: home.hnry.id,
          retargetedFromAccountId: null,
        })
        assert.include(row, { resolution: 'transfer_leg', needsReview: false })
        assert.equal(row.transfer.accountId, home.hnry.id)
      } else {
        // Once, without learning: the rule is untouched and keeps asking.
        assert.include(rule.serialize(), {
          transferAccountId: saverId,
          retargetedFromAccountId: home.savings.id,
        })
        assert.include(row, { resolution: 'needs_confirmation', needsReview: true })
        assert.include(row.reasons, 'transfer_rule_unproven')
      }
    }
  })

  test('test_a_longer_memo_filed_under_a_third_account_leaves_the_moved_rule_asking', async ({
    client,
    assert,
  }) => {
    // `Emergency (car)` reaches the moved `emergency` rule by its base key only.
    const { home, saverId, everyday, partners, later } = await movedRule(client, assert)
    const car: Movement = { ...partners, details: 'ONLINE D0000000005 Emergency (car)' }
    const history = new BankHistory(EVERYDAY_NUMBER, 100_000, [
      ...everyday.movements.filter((movement) => movement.details !== partners.details),
      car,
    ])
    const next = await uploadCsv(client, home.owner, history.export('2026-04-01', '2026-04-30'))
    next.assertStatus(201)
    const nextBatch = next.body().data[0]
    const asked = await rowWithDetails(client, home.owner, nextBatch.id, car.details)
    assert.equal(asked.resolution, 'needs_confirmation')
    assert.equal(asked.merchantFullKey, 'emergency car')

    const decided = await confirm(client, home.owner, nextBatch.id, [
      { rowId: asked.id, resolution: 'transfer_leg', transferAccountId: home.hnry.id },
    ])

    decided.assertStatus(200)
    const learned = await MerchantRule.query()
      .where('household_id', home.household.id)
      .where('pattern', 'emergency car')
      .firstOrFail()
    assert.equal(learned.transferAccountId, home.hnry.id, 'the longer memo has its own rule')
    const rule = await emergencyRule(home)
    assert.include(rule.serialize(), {
      transferAccountId: saverId,
      retargetedFromAccountId: home.savings.id,
    })
    const following = await uploadCsv(
      client,
      home.owner,
      history.export('2026-05-01', '2026-05-31')
    )
    following.assertStatus(201)
    const row = await rowWithDetails(client, home.owner, following.body().data[0].id, later.details)
    assert.include(row, { resolution: 'needs_confirmation', needsReview: true })
    assert.equal(row.transfer.accountId, saverId)
  })

  test('test_editing_a_moved_rules_priority_in_settings_keeps_it_asking', async ({
    client,
    assert,
  }) => {
    for (const editor of ['owner', 'member'] as const) {
      const { home, saverId, everyday, partners } = await movedRule(client, assert)
      const rule = await emergencyRule(home)
      for (const change of [
        { priority: rule.priority + 1 },
        {},
        { paidByUserId: home.member.id },
      ]) {
        const edited = await client
          .patch(`/api/v1/rules/${rule.id}`)
          .json(change)
          .actingAs(home[editor])
        edited.assertStatus(200)
        edited.assertBodyContains({ data: { origin: 'learned' } })
      }
      assert.equal(await movedFrom(home), home.savings.id, editor)

      const next = await uploadCsv(client, home.owner, everyday.export('2026-04-01', '2026-04-30'))

      next.assertStatus(201)
      const asked = await rowWithDetails(
        client,
        home.owner,
        next.body().data[0].id,
        partners.details
      )
      assert.include(asked, { resolution: 'needs_confirmation', needsReview: true }, editor)
      assert.equal(asked.transfer.accountId, saverId, editor)
    }
  })

  test('test_rewriting_a_moved_rules_account_in_settings_settles_it', async ({
    client,
    assert,
  }) => {
    const { home, everyday, partners } = await movedRule(client, assert)
    const rule = await emergencyRule(home)

    const edited = await client
      .patch(`/api/v1/rules/${rule.id}`)
      .json({ transferAccountId: home.savings.id })
      .actingAs(home.member)

    edited.assertStatus(200)
    edited.assertBodyContains({ data: { origin: 'user', transferAccountId: home.savings.id } })
    assert.isNull(await movedFrom(home))
    const next = await uploadCsv(client, home.owner, everyday.export('2026-04-01', '2026-04-30'))
    next.assertStatus(201)
    const alone = await rowWithDetails(client, home.owner, next.body().data[0].id, partners.details)
    assert.include(alone, { resolution: 'transfer_leg', needsReview: false })
    assert.equal(alone.transfer.accountId, home.savings.id)
  })

  test('test_the_owners_two_savers_claim_their_legs_end_to_end ({$self})')
    .with(['savings', 'transaction'] as const)
    .run(async ({ client, assert }, kind) => {
      // Each saver belongs to one member; besides the transfers each export
      // shows interest, a PayID gift and a fee. The sheet's default kind is
      // everyday (`transaction`): a saver created that way must behave the same.
      const home = await production(client, assert)
      const transfersBefore = await countOf(
        Transfer.query().where('household_id', home.household.id)
      )
      const untouched = await Promise.all(
        NEVER_EXPORTED.map(async (transfer) => {
          const leg = await legOf(home.household.id, transfer)
          return leg.serialize()
        })
      )
      const owners = { a: home.owner.id, b: home.member.id }
      const extras = (target: 'a' | 'b'): Movement[] => [
        {
          date: '2026-08-08',
          amountCents: target === 'a' ? 2_500 : 4_000,
          type: 'TRANSFER CREDIT',
          details: `PAYID FROM AUNTIE ${target === 'a' ? 'QUILL' : 'ROOK'} Birthday gift`,
          category: 'Transfers in',
        },
        {
          date: '2026-08-20',
          amountCents: -500,
          type: 'ACCOUNT FEE',
          details: 'MONTHLY ACCOUNT FEE',
          category: 'Fees',
        },
      ]

      for (const target of ['a', 'b'] as const) {
        const history = new BankHistory(NUMBERS[target], SAVINGS[target].openingCents, [
          ...SAVINGS[target].movements,
          ...extras(target),
        ])
        const created = await client
          .post('/api/v1/accounts')
          .json({
            name: `Saver ${target}`,
            kind,
            institution: 'NAB',
            ownerUserId: owners[target],
          })
          .actingAs(home.owner)
        created.assertStatus(201)
        const accountId: number = created.body().data.id
        const legsBefore = await countOf(
          Transaction.query().where('account_id', home.savings.id).where('kind', 'transfer')
        )
        const upload = await uploadCsv(
          client,
          home.owner,
          history.export(SAVINGS_EXPORT.from, SAVINGS_EXPORT.to),
          { accountId }
        )
        upload.assertStatus(201)
        const batch = upload.body().data[0]
        const rows = await showRows(client, home.owner, batch.id)
        assert.lengthOf(
          rows.filter((row) => row.resolution === 'needs_confirmation'),
          0,
          `${target}: zero asks`
        )
        assert.lengthOf(
          rows.filter((row) => row.resolution === 'transfer_leg'),
          0,
          `${target}: no new transfer proposed`
        )

        const done = await confirm(client, home.owner, batch.id)

        done.assertStatus(200)
        assert.include(done.body().data, { matched: 6, transfers: 0 }, target)
        assert.isTrue(done.body().data.reconciliation.balanced, `${target}: bank = ledger`)
        assert.equal(
          await countOf(
            Transaction.query().where('account_id', home.savings.id).where('kind', 'transfer')
          ),
          legsBefore - 6,
          `${target}: exactly 6 legs leave the old account`
        )
        const account = await Account.findOrFail(accountId)
        assert.equal(
          account.openingBalanceCents + (await ledgerSum(accountId)),
          history.balanceOn(SAVINGS_EXPORT.to),
          `${target}: ledger == bank, to the cent`
        )
        const income = await Transaction.query()
          .where('account_id', accountId)
          .where('kind', 'income')
        assert.sameMembers(
          income.map((row) => row.amountCents),
          [
            ...history.movements
              .filter((movement) => movement.type === 'INTEREST PAID')
              .map((movement) => movement.amountCents),
            extras(target)[0].amountCents,
          ],
          `${target}: interest and the gift are income`
        )
      }

      for (const [index, transfer] of NEVER_EXPORTED.entries()) {
        const leg = await legOf(home.household.id, transfer)
        assert.deepEqual(leg.serialize(), untouched[index], reference(transfer))
      }
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        transfersBefore
      )
      const rules = await MerchantRule.query()
        .where('household_id', home.household.id)
        .whereIn('pattern', ['bills', 'Linked Acc Trns'])
      const byPattern = new Map(rules.map((rule) => [rule.pattern, rule.transferAccountId]))
      const saverB = await Account.query()
        .where('household_id', home.household.id)
        .where('external_account_number', NUMBERS.b)
        .firstOrFail()
      assert.equal(byPattern.get('bills'), saverB.id)
      assert.equal(byPattern.get('Linked Acc Trns'), home.savings.id)

      // Each saver's second upload: October, after the everyday's last import
      // (26 September). Its credits from everyday may already be filed by a
      // later everyday import: they ask, and nothing lands anywhere else.
      for (const target of ['a', 'b'] as const) {
        const saver = await Account.query()
          .where('household_id', home.household.id)
          .where('external_account_number', NUMBERS[target])
          .firstOrFail()
        const lateCredits: Movement[] = [
          { date: '2026-10-12', cents: target === 'a' ? 12_500 : 9_500, ref: 'C0000009001' },
          { date: '2026-10-19', cents: target === 'a' ? 3_300 : 2_200, ref: 'C0000009002' },
          // NAB's own memo: the bank's default rule proposes the old savings account.
          {
            date: '2026-10-26',
            cents: target === 'a' ? 9_999 : 2_222,
            ref: 'C0000009003',
            memo: 'Linked Acc Trns PARKER QZ',
          },
        ].map(
          ({
            date,
            cents,
            ref,
            memo,
          }: {
            date: string
            cents: number
            ref: string
            memo?: string
          }) => ({
            date,
            amountCents: cents,
            type: 'TRANSFER CREDIT',
            details: `ONLINE ${ref.replace('C', target === 'a' ? 'K' : 'L')} ${memo ?? MEMOS[target]}`,
            category: 'Internal transfers',
          })
        )
        const history = new BankHistory(NUMBERS[target], SAVINGS[target].openingCents, [
          ...SAVINGS[target].movements,
          ...extras(target),
          ...lateCredits,
          {
            date: '2026-10-31',
            amountCents: 199,
            type: 'INTEREST PAID',
            details: 'INTEREST PAID',
            category: 'Interest',
          },
        ])
        const transfersNow = await countOf(
          Transfer.query().where('household_id', home.household.id)
        )
        const othersBefore = await Transaction.query()
          .where('household_id', home.household.id)
          .whereNot('account_id', saver.id)
          .orderBy('id')

        const second = await uploadCsv(
          client,
          home.owner,
          history.export('2026-10-01', '2026-10-31'),
          { accountId: saver.id }
        )

        second.assertStatus(201)
        const batch = second.body().data[0]
        const rows = await showRows(client, home.owner, batch.id)
        for (const credit of lateCredits) {
          const row = rows.find((candidate) => candidate.description === credit.details)
          // Asked: the account is unknown or only proposed, a person picks it.
          assert.equal(row.resolution, 'needs_confirmation', target)
        }
        assert.lengthOf(
          rows.filter((row) => row.resolution === 'transfer_leg'),
          0,
          `${target}: no phantom transfer`
        )
        const done = await confirm(
          client,
          home.owner,
          batch.id,
          rows
            .filter((row) => row.resolution === 'needs_confirmation')
            .map((row) => ({ rowId: row.id, resolution: 'ignored' }))
        )
        done.assertStatus(200)
        assert.include(done.body().data, { transfers: 0, created: 1 }, target)
        assert.equal(
          await countOf(Transfer.query().where('household_id', home.household.id)),
          transfersNow,
          `${target}: nothing phantom`
        )
        const othersAfter = await Transaction.query()
          .where('household_id', home.household.id)
          .whereNot('account_id', saver.id)
          .orderBy('id')
        assert.deepEqual(
          othersAfter.map((row) => row.serialize()),
          othersBefore.map((row) => row.serialize()),
          `${target}: no other account moves`
        )
      }
    })
})
