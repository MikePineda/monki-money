import { test } from '@japa/runner'
import type User from '#models/user'
import Account from '#models/account'
import Transfer from '#models/transfer'
import ImportRow from '#models/import_row'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import db from '@adonisjs/lucid/services/db'
import type { ApiClient } from '@japa/api-client'
import drive from '@adonisjs/drive/services/main'
import { freezeClock } from '#tests/helpers/ledger'
import { nabCsv } from '#tests/helpers/importing'
import { AccountFactory } from '#database/factories/account_factory'
import { BankHistory, type Movement, nabAmount, nabDate } from '#tests/helpers/nab_history'
import { EVERYDAY_NUMBER, countOf, nabHousehold, nabLine, uploadCsv } from '#tests/helpers/imports'

/**
 * The household's joint everyday account sends internal transfers to three
 * NAB savings accounts, but the app knew one: the first everyday import
 * parked every transfer's other leg in it (`source = import`, no bank row
 * of its own). Then the savings exports arrive: S1 is mapped to the
 * existing savings account, S2 and S3 to new ones. Every value is
 * synthetic; NAB writes these transfers as `TRANSFER DEBIT` /
 * `TRANSFER CREDIT`, `Internal transfers`, `ONLINE <ref> <memo>`.
 */

const TODAY = '2026-12-01T09:00:00+10:00'

const FIRST_EXPORT = { from: '2026-02-01', to: '2026-09-26' }
const RE_EXPORT = { from: '2026-09-19', to: '2026-11-26' }
/** Savings exports of the period the first everyday import covered. */
const SAVINGS_TO_SEPTEMBER = { from: '2026-01-20', to: '2026-09-30' }
/** Savings exports that also hold the months the everyday re-export adds. */
const SAVINGS_TO_NOVEMBER = { from: '2026-01-20', to: '2026-11-26' }

type Target = 's1' | 's2' | 's3'

interface InternalTransfer {
  date: string
  cents: number
  ref: string
  to: Target
}

const MEMOS: Record<Target, string> = { s1: 'Rainy day', s2: 'Bills', s3: 'Holiday' }
const NUMBERS: Record<Target, string> = { s1: '111222333', s2: '444555666', s3: '777888999' }

const TRANSFERS: InternalTransfer[] = [
  ...['02', '03', '04', '05', '06', '07'].map((month, index) => ({
    date: `2026-${month}-14`,
    cents: 20_000 + index * 1_000,
    ref: `A30000010${month}`,
    to: 's1' as const,
  })),
  ...['02', '03', '05', '06'].map((month, index) => ({
    date: `2026-${month}-20`,
    cents: 12_500 + index * 250,
    ref: `A30000020${month}`,
    to: 's2' as const,
  })),
  // Two equal transfers to S2 on one day.
  { date: '2026-04-20', cents: 12_000, ref: 'A3000002041', to: 's2' },
  { date: '2026-04-20', cents: 12_000, ref: 'A3000002042', to: 's2' },
  ...['02', '03', '04', '05', '06', '07', '08', '09'].map((month, index) => ({
    date: `2026-${month}-05`,
    cents: 7_000 + index * 333,
    ref: `A30000030${month}`,
    to: 's3' as const,
  })),
  { date: '2026-06-25', cents: 9_990, ref: 'A3000003061', to: 's3' },
  { date: '2026-08-25', cents: 9_995, ref: 'A3000003081', to: 's3' },
  // After the first everyday export.
  { date: '2026-10-14', cents: 26_000, ref: 'A3000001010', to: 's1' },
  { date: '2026-10-20', cents: 13_750, ref: 'A3000002010', to: 's2' },
  { date: '2026-10-05', cents: 9_700, ref: 'A3000003010', to: 's3' },
]

function details(transfer: InternalTransfer) {
  return `ONLINE ${transfer.ref} ${MEMOS[transfer.to]}`
}

function everydayHistory(): BankHistory {
  const movements: Movement[] = []
  for (let month = 2; month <= 11; month++) {
    const mm = String(month).padStart(2, '0')
    movements.push({
      date: `2026-${mm}-01`,
      amountCents: 400_000,
      type: 'INTER-BANK CREDIT',
      details: 'ACME PAYROLL Acme Widgets Pt CARDHOLDER TWO',
      category: 'Income',
    })
    movements.push({
      date: `2026-${mm}-09`,
      amountCents: -(9_000 + month * 77),
      type: 'MISCELLANEOUS DEBIT',
      details: `V1111 07/${mm} FRESHCO MARKET NORTHVALE 70000${mm}0901`,
      category: 'Groceries',
      merchant: 'FreshCo Market (Northvale Village)',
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
  return new BankHistory(EVERYDAY_NUMBER, 300_000, movements)
}

function savingsHistory(target: Target): BankHistory {
  const movements: Movement[] = TRANSFERS.filter((transfer) => transfer.to === target).map(
    (transfer) => ({
      date: transfer.date,
      amountCents: transfer.cents,
      type: 'TRANSFER CREDIT',
      details: details(transfer),
      category: 'Internal transfers',
    })
  )
  const interest = (date: string, cents: number): Movement => ({
    date,
    amountCents: cents,
    type: 'INTEREST PAID',
    details: 'INTEREST PAID',
    category: 'Interest',
  })
  if (target === 's1') {
    movements.push(
      interest('2026-03-31', 1_234),
      interest('2026-06-30', 1_250),
      interest('2026-09-30', 1_301)
    )
    return new BankHistory(NUMBERS.s1, 500_000, movements)
  }
  if (target === 's2') {
    movements.push(
      interest('2026-03-31', 310),
      interest('2026-06-30', 322),
      interest('2026-09-30', 335)
    )
    for (const date of ['2026-02-27', '2026-05-27', '2026-08-27']) {
      movements.push({
        date,
        amountCents: 500,
        type: 'MISCELLANEOUS CREDIT',
        details: 'FEE REBATE',
        category: 'Fees',
      })
    }
    movements.push({
      date: '2026-07-03',
      amountCents: 2_000,
      type: 'MISCELLANEOUS CREDIT',
      details: 'LOAN OFFSET CREDIT',
      category: 'Loans',
    })
    return new BankHistory(NUMBERS.s2, 80_000, movements)
  }
  movements.push(interest('2026-06-30', 140), interest('2026-09-30', 155))
  return new BankHistory(NUMBERS.s3, 150_000, movements)
}

const EVERYDAY = everydayHistory()
const SAVINGS: Record<Target, BankHistory> = {
  s1: savingsHistory('s1'),
  s2: savingsHistory('s2'),
  s3: savingsHistory('s3'),
}

function inFirstExport(transfer: InternalTransfer) {
  return transfer.date >= FIRST_EXPORT.from && transfer.date <= FIRST_EXPORT.to
}

async function showRows(client: ApiClient, user: User, batchId: number): Promise<any[]> {
  const detail = await client.get(`/api/v1/imports/${batchId}`).actingAs(user)
  detail.assertStatus(200)
  return detail.body().data.rows
}

/** A match a person accepts as proposed. */
function acceptMatches(rows: any[]) {
  return rows
    .filter((row) => row.resolution === 'needs_confirmation' && row.match !== null)
    .map((row) => ({
      rowId: row.id,
      resolution: 'auto_matched',
      matchTransactionId: row.match.transactionId,
    }))
}

function confirm(client: ApiClient, user: User, batchId: number, decisions: object[] = []) {
  return client.post(`/api/v1/imports/${batchId}/confirm`).json({ decisions }).actingAs(user)
}

/**
 * Production: everyday (number known), one NAB savings account (no number,
 * no opening), the Hnry wallet and cash. The first everyday export was
 * confirmed: every internal transfer guessed to the savings account, the
 * `Bills` ones decided there by a person (which taught a rule).
 */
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
  const bills = rows.filter((row) => row.description.endsWith(MEMOS.s2))
  assert.lengthOf(bills, 6)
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

  const parked = await Transaction.query()
    .where('account_id', home.savings.id)
    .where('kind', 'transfer')
  assert.lengthOf(parked, TRANSFERS.filter(inFirstExport).length, 'every leg parked in savings')

  return {
    ...home,
    transfersBefore: await countOf(Transfer.query().where('household_id', home.household.id)),
    everydaySum: await ledgerSum(home.everyday.id),
    everydayRows: await countOf(Transaction.query().where('account_id', home.everyday.id)),
  }
}

type Production = Awaited<ReturnType<typeof production>>

async function ledgerSum(accountId: number) {
  const rows = await Transaction.query().where('account_id', accountId)
  return rows.reduce((total, row) => total + row.amountCents, 0)
}

/** The savings leg the first import parked for `transfer`. */
function parkedLeg(home: Production, transfer: InternalTransfer) {
  return Transaction.query()
    .where('household_id', home.household.id)
    .where('kind', 'transfer')
    .whereNot('account_id', home.everyday.id)
    .where('amount_cents', transfer.cents)
    .where('date', transfer.date)
    .orderBy('id')
}

/** A new NAB savings account, as the "Which account is each number?" step creates it. */
async function newSavingsAccount(client: ApiClient, user: User, name: string): Promise<number> {
  const response = await client
    .post('/api/v1/accounts')
    .json({ name, kind: 'savings', institution: 'NAB' })
    .actingAs(user)
  response.assertStatus(201)
  return response.body().data.id
}

/** Stages a savings export mapped to `accountId`; returns the batch and its rows. */
async function stageSavings(
  client: ApiClient,
  home: Production,
  target: Target,
  accountId: number,
  range = SAVINGS_TO_SEPTEMBER
) {
  const upload = await uploadCsv(client, home.owner, SAVINGS[target].export(range.from, range.to), {
    accountId,
  })
  upload.assertStatus(201)
  const batch = upload.body().data[0]
  return { batch, rows: await showRows(client, home.owner, batch.id) }
}

/** Stages and confirms a savings export, accepting the proposed matches. */
async function importSavings(
  client: ApiClient,
  home: Production,
  target: Target,
  accountId: number,
  range = SAVINGS_TO_SEPTEMBER,
  extraDecisions: (rows: any[]) => object[] = () => []
) {
  const { batch, rows } = await stageSavings(client, home, target, accountId, range)
  const done = await confirm(client, home.owner, batch.id, [
    ...acceptMatches(rows),
    ...extraDecisions(rows),
  ])
  done.assertStatus(200)
  return { batch, rows, result: done.body().data }
}

/** Every account ends where its bank says, one transfer per movement. */
async function assertReconciled(
  assert: any,
  home: Production,
  accounts: Record<Target, number>,
  asOf: string,
  everydayAsOf = FIRST_EXPORT.to
) {
  for (const target of ['s1', 's2', 's3'] as const) {
    const account = await Account.findOrFail(accounts[target])
    assert.equal(
      account.openingBalanceCents + (await ledgerSum(account.id)),
      SAVINGS[target].balanceOn(asOf),
      `${target} ledger == bank`
    )
    assert.equal(account.externalAccountNumber, NUMBERS[target])
  }
  const everyday = await Account.findOrFail(home.everyday.id)
  assert.equal(
    everyday.openingBalanceCents + (await ledgerSum(everyday.id)),
    EVERYDAY.balanceOn(everydayAsOf),
    'everyday ledger == bank'
  )
  // No leg left without a bank row of its own.
  const legs = await Transaction.query()
    .where('household_id', home.household.id)
    .where('kind', 'transfer')
  for (const leg of legs) {
    const banked = await countOf(
      ImportRow.query()
        .where('transaction_id', leg.id)
        .where('account_id', leg.accountId)
        .whereNot('resolution', 'superseded')
    )
    assert.equal(banked, 1, `leg ${leg.id} (${leg.date} ${leg.amountCents}) has one bank row`)
  }
}

/** One savings row written by hand (NAB's columns), for the scenarios the histories do not cover. */
function savingsLine(target: Target, date: string, cents: number, text: string, balance: number) {
  return nabLine({
    date: nabDate(date),
    amount: nabAmount(cents),
    account: NUMBERS[target],
    type: cents > 0 ? 'TRANSFER CREDIT' : 'TRANSFER DEBIT',
    details: text,
    balance: nabAmount(balance),
    category: 'Internal transfers',
  })
}

/** Uploads hand-written rows of one savings account mapped to `accountId`; returns the batch and rows. */
async function stageLines(
  client: ApiClient,
  home: Production,
  accountId: number,
  lines: string[]
): Promise<{ batch: any; rows: any[] }> {
  const upload = await uploadCsv(client, home.owner, nabCsv(lines), { accountId })
  upload.assertStatus(201)
  const batch = upload.body().data[0]
  return { batch, rows: await showRows(client, home.owner, batch.id) }
}

/** The transfer to S3 of 05 Sept (93.31): its leg sits in savings after the first import. */
const SEPT_HOLIDAY = TRANSFERS.find((transfer) => transfer.date === '2026-09-05')!

test.group(
  'Imports: transfers parked in one savings account, claimed by the right one',
  (group) => {
    group.each.setup(() => {
      drive.fake()
      const restoreClock = freezeClock(TODAY)
      return () => {
        drive.restore()
        restoreClock()
      }
    })

    test('test_first_savings_export_matches_its_own_parked_legs_and_leaves_the_rest', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const others = TRANSFERS.filter((transfer) => transfer.to !== 's1' && inFirstExport(transfer))

      const { batch, rows } = await stageSavings(client, home, 's1', home.savings.id)

      for (const transfer of TRANSFERS.filter((t) => t.to === 's1' && inFirstExport(t))) {
        const [leg] = await parkedLeg(home, transfer)
        const row = rows.find((candidate) => candidate.description === details(transfer))
        assert.include(row, { resolution: 'auto_matched' }, transfer.ref)
        assert.equal(row.match.transactionId, leg.id)
      }
      for (const row of rows.filter((candidate) => candidate.description === 'INTEREST PAID')) {
        assert.include(row, { resolution: 'new', transfer: null })
      }

      const done = await confirm(client, home.owner, batch.id, acceptMatches(rows))

      done.assertStatus(200)
      const account = await Account.findOrFail(home.savings.id)
      const parkedSum = others
        .filter((transfer) => transfer.date > account.openingBalanceDate!)
        .reduce((total, transfer) => total + transfer.cents, 0)
      // It cannot balance yet: the other accounts' legs still sit here, and
      // the result says so instead of blaming older movements.
      assert.deepInclude(done.body().data.reconciliation, {
        expectedBalanceCents: SAVINGS.s1.balanceOn(SAVINGS_TO_SEPTEMBER.to),
        differenceCents: -parkedSum,
        balanced: false,
        missingBefore: null,
        parkedLegCount: others.length,
      })
      // A reloaded result page reads what the confirm stored.
      const reloaded = await client.get(`/api/v1/imports/${batch.id}`).actingAs(home.owner)
      reloaded.assertStatus(200)
      assert.deepInclude(reloaded.body().data.reconciliation, {
        balanced: false,
        missingBefore: null,
        parkedLegCount: others.length,
        retargetedRuleCount: 0,
      })
      for (const transfer of others) {
        const [leg] = await parkedLeg(home, transfer)
        assert.equal(leg.accountId, home.savings.id, 'the other legs stay where they are')
      }
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        home.transfersBefore
      )
    })

    test('test_a_new_savings_account_claims_the_transfers_parked_in_savings', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      await importSavings(client, home, 's1', home.savings.id)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')

      const { batch, rows } = await stageSavings(client, home, 's2', s2)

      const claims = TRANSFERS.filter((t) => t.to === 's2' && inFirstExport(t))
      for (const transfer of claims) {
        const row = rows.find((candidate) => candidate.description === details(transfer))
        assert.include(row.reasons, 'transfer_filed_elsewhere', transfer.ref)
        const legs = await parkedLeg(home, transfer)
        assert.include(
          legs.map((leg) => leg.id),
          row.match?.transactionId,
          `${transfer.ref} proposes its parked leg`
        )
      }
      // The bank reference tells the two equal transfers of one day apart.
      assert.lengthOf(
        rows.filter((row) => row.resolution === 'needs_confirmation'),
        0,
        'nothing asks'
      )
      assert.lengthOf(
        rows.filter((row) => row.resolution === 'auto_matched'),
        claims.length
      )
      for (const transfer of claims.filter((claim) => claim.date === '2026-04-20')) {
        const row = rows.find((candidate) => candidate.description === details(transfer))
        const leg = await Transaction.findOrFail(row.match.transactionId)
        const everydayRow = await ImportRow.query()
          .where('account_id', home.everyday.id)
          .whereIn(
            'transaction_id',
            Transaction.query().where('transfer_id', leg.transferId!).select('id')
          )
          .firstOrFail()
        assert.equal(everydayRow.descriptionRaw, details(transfer), 'each claims its own twin')
      }
      for (const row of rows.filter((candidate) => !candidate.description.startsWith('ONLINE'))) {
        assert.include(row, { resolution: 'new' }, row.description)
      }
      assert.isTrue(batch.reconciliation.balanced, 'the review already balances')

      const done = await confirm(client, home.owner, batch.id, acceptMatches(rows))

      done.assertStatus(200)
      assert.isTrue(done.body().data.reconciliation.balanced)
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        home.transfersBefore,
        'never a second transfer'
      )
      for (const transfer of claims) {
        const legs = await parkedLeg(home, transfer)
        for (const leg of legs) {
          assert.equal(leg.accountId, s2, `${transfer.ref} moved to S2`)
          assert.isFalse(leg.needsReview, 'the bank confirmed where it went')
          const pair = await Transfer.findOrFail(leg.transferId)
          assert.equal(pair.toAccountId, s2)
          assert.equal(pair.fromAccountId, home.everyday.id)
          const everydayLeg = await Transaction.query()
            .where('transfer_id', pair.id)
            .whereNot('id', leg.id)
            .firstOrFail()
          assert.isFalse(everydayLeg.needsReview)
        }
      }
      assert.equal(await ledgerSum(home.everyday.id), home.everydaySum, 'everyday untouched')
      // The rule a person taught for `Bills` follows the bank, not the old guess.
      const rule = await MerchantRule.query()
        .where('household_id', home.household.id)
        .where('match_type', 'merchant')
        .where('pattern', 'bills')
        .firstOrFail()
      assert.equal(rule.transferAccountId, s2)
    })

    test('test_a_near_date_claim_on_another_accounts_leg_is_never_automatic', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      await importSavings(client, home, 's1', home.savings.id)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      const [parked] = await parkedLeg(home, SEPT_HOLIDAY)
      assert.equal(SEPT_HOLIDAY.cents, 9_331)

      // S2 shows +93.31 on 06 Sept from a source the ledger does not have
      // (another reference), and the same amount without any reference.
      const { batch, rows } = await stageLines(client, home, s2, [
        savingsLine('s2', '2026-09-06', 9_331, 'ONLINE B9999999999 From rainy day', 18_662),
        savingsLine('s2', '2026-09-06', 9_331, 'INTERNET TRANSFER From rainy day', 9_331),
      ])

      const [otherReference, unreferenced] = rows
      assert.isNull(otherReference.match, 'another reference: provably another transfer')
      assert.notEqual(otherReference.resolution, 'auto_matched')
      assert.include(unreferenced, { resolution: 'needs_confirmation' })
      assert.equal(unreferenced.match.transactionId, parked.id)
      assert.includeMembers(unreferenced.reasons, ['possible_match', 'transfer_filed_elsewhere'])
      // What a person chooses by: where it is filed and the bank's other side.
      assert.equal(unreferenced.match.transaction.accountId, home.savings.id)
      assert.deepEqual(unreferenced.match.provenSide, {
        accountId: home.everyday.id,
        date: SEPT_HOLIDAY.date,
        description: details(SEPT_HOLIDAY),
        isPrivate: false,
      })
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        home.transfersBefore
      )
      await parked.refresh()
      assert.equal(parked.accountId, home.savings.id, 'nothing moved while staged')
      assert.exists(batch)
    })

    test('test_a_claim_overridden_to_new_or_ignored_leaves_the_leg_and_both_balances', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      const [parked] = await parkedLeg(home, SEPT_HOLIDAY)
      const savingsBefore = await ledgerSum(home.savings.id)

      for (const resolution of ['new', 'ignored'] as const) {
        const { batch, rows } = await stageLines(client, home, s2, [
          savingsLine(
            's2',
            resolution === 'new' ? '2026-09-06' : '2026-09-07',
            9_331,
            `INTERNET TRANSFER ${resolution}`,
            resolution === 'new' ? 9_331 : 18_662
          ),
        ])
        const [row] = rows
        assert.equal(row.match?.transactionId, parked.id, resolution)

        const done = await confirm(client, home.owner, batch.id, [
          {
            rowId: row.id,
            resolution,
            ...(resolution === 'new' ? { categoryId: null } : {}),
          },
        ])

        done.assertStatus(200)
        await parked.refresh()
        assert.equal(parked.accountId, home.savings.id, `${resolution}: the leg stays`)
        assert.equal(await ledgerSum(home.savings.id), savingsBefore)
      }
      const account = await Account.findOrFail(s2)
      assert.equal(account.openingBalanceCents + (await ledgerSum(s2)), 9_331, 'S2 == bank')
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        home.transfersBefore
      )
      assert.equal(await ledgerSum(home.everyday.id), home.everydaySum)
    })

    test('test_a_claim_picked_by_hand_moves_the_leg_but_retargets_no_rule', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      const [bills] = TRANSFERS.filter((transfer) => transfer.to === 's2')
      const [leg] = await parkedLeg(home, bills)

      // The bank's copy without the reference: nothing proves which leg it is.
      const { batch, rows } = await stageLines(client, home, s2, [
        savingsLine('s2', bills.date, bills.cents, 'INTERNET TRANSFER Bills', bills.cents),
      ])
      const [row] = rows
      assert.include(row, { resolution: 'needs_confirmation' })
      assert.equal(row.match.transactionId, leg.id)

      const done = await confirm(client, home.owner, batch.id, acceptMatches(rows))

      done.assertStatus(200)
      await leg.refresh()
      assert.equal(leg.accountId, s2, 'the person moved it')
      const rule = await MerchantRule.query()
        .where('household_id', home.household.id)
        .where('match_type', 'merchant')
        .where('pattern', 'bills')
        .firstOrFail()
      assert.equal(rule.transferAccountId, home.savings.id, 'a pick teaches no rule')
    })

    test('test_two_staged_batches_claiming_one_leg_fail_the_second_by_row', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      const s3 = await newSavingsAccount(client, home.owner, 'Holiday saver')
      const [parked] = await parkedLeg(home, SEPT_HOLIDAY)
      const line = (target: Target) =>
        savingsLine(target, SEPT_HOLIDAY.date, 9_331, 'INTERNET TRANSFER Holiday', 9_331)
      const second = await stageLines(client, home, s2, [line('s2')])
      const third = await stageLines(client, home, s3, [line('s3')])
      for (const staged of [second, third]) {
        assert.equal(staged.rows[0].match.transactionId, parked.id, 'both propose the leg')
      }

      const first = await confirm(client, home.owner, second.batch.id, acceptMatches(second.rows))
      first.assertStatus(200)
      const refused = await confirm(client, home.owner, third.batch.id, acceptMatches(third.rows))

      refused.assertStatus(422)
      refused.assertBodyContains({
        code: 'E_IMPORT_MATCH_UNAVAILABLE',
        rowId: third.rows[0].id,
        row: 1,
        date: SEPT_HOLIDAY.date,
        amountCents: 9_331,
      })
      assert.include(refused.body().message, '1')
      // The date reads as the locale writes it, never raw ISO.
      assert.include(refused.body().message, '5 September 2026')
      assert.notInclude(refused.body().message, SEPT_HOLIDAY.date)
      await home.owner.merge({ locale: 'es' }).save()
      const enEspanol = await confirm(client, home.owner, third.batch.id, acceptMatches(third.rows))
      enEspanol.assertStatus(422)
      assert.include(enEspanol.body().message, '5 de septiembre de 2026')
      await parked.refresh()
      assert.equal(parked.accountId, s2, 'claimed once')
      assert.equal(await countOf(Transaction.query().where('account_id', s3)), 0)
      const [stillStaged] = await showRows(client, home.owner, third.batch.id)
      assert.isNull(stillStaged.confirmedAt, 'nothing of the batch was applied')
      // Decided already: an old decision on the leg fails the same way.
      const decided = await client
        .patch(`/api/v1/imports/${third.batch.id}/rows/${third.rows[0].id}`)
        .json({ resolution: 'new' })
        .actingAs(home.owner)
      decided.assertStatus(200)
      const done = await confirm(client, home.owner, third.batch.id)
      done.assertStatus(200)
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        home.transfersBefore
      )
    })

    test('test_a_wrong_pick_at_confirm_keeps_its_own_error', async ({ client, assert }) => {
      const home = await production(client, assert)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      const [parked] = await parkedLeg(home, SEPT_HOLIDAY)
      const { batch, rows } = await stageLines(client, home, s2, [
        savingsLine('s2', SEPT_HOLIDAY.date, 9_331, 'INTERNET TRANSFER Holiday', 9_331),
      ])
      const [row] = rows
      const everydayRow = await Transaction.query()
        .where('account_id', home.everyday.id)
        .where('kind', 'expense')
        .firstOrFail()
      const [otherAmount] = await parkedLeg(home, TRANSFERS[0])
      assert.notEqual(otherAmount.amountCents, 9_331)

      for (const [pick, rule] of [
        [everydayRow.id, 'sameAccount'],
        [otherAmount.id, 'amountMismatch'],
      ] as const) {
        const refused = await confirm(client, home.owner, batch.id, [
          { rowId: row.id, resolution: 'auto_matched', matchTransactionId: pick },
        ])

        refused.assertStatus(422)
        assert.notEqual(refused.body().code, 'E_IMPORT_MATCH_UNAVAILABLE', rule)
        refused.assertBodyContains({ errors: [{ field: 'matchTransactionId', rule }] })
      }
      await parked.refresh()
      assert.equal(parked.accountId, home.savings.id, 'nothing applied')
    })

    test('test_each_candidate_shows_its_own_other_side_and_a_private_one_shows_nothing', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      const twins = TRANSFERS.filter((transfer) => transfer.date === '2026-04-20')
      const legs = await parkedLeg(home, twins[0])
      assert.lengthOf(legs, 2)
      const debitOf = (leg: Transaction) =>
        Transaction.query()
          .where('transfer_id', leg.transferId!)
          .whereNot('id', leg.id)
          .firstOrFail()
      const debits = await Promise.all(legs.map(debitOf))
      // The bank's copies without the reference: nothing tells the twins apart.
      const { batch, rows } = await stageLines(client, home, s2, [
        savingsLine('s2', '2026-04-20', 12_000, 'INTERNET TRANSFER Bills', 12_000),
        savingsLine('s2', '2026-04-20', 12_000, 'INTERNET TRANSFER Bills', 24_000),
      ])

      for (const row of rows) {
        assert.include(row, { resolution: 'needs_confirmation' })
        const offered = [row.match, ...row.match.alternatives]
        assert.sameMembers(
          offered.map((option: any) => option.transactionId),
          legs.map((leg) => leg.id)
        )
        for (const option of offered) {
          const index = legs.findIndex((leg) => leg.id === option.transactionId)
          assert.deepEqual(option.provenSide, {
            accountId: home.everyday.id,
            date: '2026-04-20',
            description: debits[index].rawDescription,
            isPrivate: false,
          })
          assert.include(option.transaction, { amountCents: 12_000, accountId: home.savings.id })
        }
      }

      // The other member's private debit: its side shows that it is private, nothing else.
      await Transaction.query()
        .whereIn(
          'id',
          debits.map((debit) => debit.id)
        )
        .update({ is_private: true, paid_by_user_id: home.member.id })
      const [again] = await showRows(client, home.owner, batch.id)
      for (const option of [again.match, ...again.match.alternatives]) {
        assert.deepEqual(option.provenSide, {
          accountId: null,
          date: null,
          description: null,
          isPrivate: true,
        })
      }
    })

    test('test_private_inactive_and_payslip_legs_are_never_offered_a_proven_other_bank_one_is', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const s3 = await newSavingsAccount(client, home.owner, 'Holiday saver')
      const holidays = TRANSFERS.filter((t) => t.to === 's3' && inFirstExport(t)).slice(0, 4)
      const legs = await Promise.all(
        holidays.map(async (t) => {
          const [leg] = await parkedLeg(home, t)
          return leg
        })
      )
      const [privateLeg, inactiveLeg, otherBankLeg, payslipLeg] = legs
      const moveTo = async (leg: Transaction, accountId: number) => {
        await Transaction.query().where('id', leg.id).update({ account_id: accountId })
        await Transfer.query().where('id', leg.transferId!).update({ to_account_id: accountId })
      }
      await Transaction.query()
        .where('id', privateLeg.id)
        .update({ is_private: true, paid_by_user_id: home.member.id })
      const closed = await AccountFactory.merge({
        householdId: home.household.id,
        name: 'Old saver',
        kind: 'savings',
        institution: 'NAB',
        isActive: false,
      }).create()
      await moveTo(inactiveLeg, closed.id)
      const otherBank = await AccountFactory.merge({
        householdId: home.household.id,
        name: 'Other bank saver',
        kind: 'savings',
        institution: 'ING',
      }).create()
      await moveTo(otherBankLeg, otherBank.id)
      await db.table('payslips').insert({
        household_id: home.household.id,
        account_id: home.everyday.id,
        date: payslipLeg.date,
        gross_cents: payslipLeg.amountCents,
        net_cents: payslipLeg.amountCents,
        transfer_id: payslipLeg.transferId,
        created_at: new Date(),
        updated_at: new Date(),
      })

      const { rows } = await stageSavings(client, home, 's3', s3)

      const offered = new Set(rows.map((row) => row.match?.transactionId))
      for (const [index, leg] of legs.entries()) {
        const label = ['private', 'inactive', 'other bank', 'payslip'][index]
        // The bank reference proves the claim: its institution text does not matter.
        if (label === 'other bank') assert.isTrue(offered.has(leg.id), label)
        else assert.isFalse(offered.has(leg.id), label)
      }
      // The other S3 legs are claimed as before.
      const rest = TRANSFERS.filter((t) => t.to === 's3' && inFirstExport(t)).slice(4)
      for (const transfer of rest) {
        const [leg] = await parkedLeg(home, transfer)
        assert.isTrue(offered.has(leg.id), transfer.ref)
      }
    })

    test('test_matching_a_leg_clears_only_the_review_flag_its_guessed_account_set', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      const s3 = await newSavingsAccount(client, home.owner, 'Holiday saver')
      const otherLegOf = async (leg: Transaction) =>
        Transaction.query()
          .where('transfer_id', leg.transferId!)
          .whereNot('id', leg.id)
          .firstOrFail()
      // Bills: decided by a person, then flagged for another cause.
      const [bills] = TRANSFERS.filter((transfer) => transfer.to === 's2')
      const [billsLeg] = await parkedLeg(home, bills)
      const billsDebit = await otherLegOf(billsLeg)
      await Transaction.query().where('id', billsDebit.id).update({ needs_review: true })
      // Holiday: guessed (both legs flagged); its everyday leg is a hold the bank dropped.
      const [holiday] = TRANSFERS.filter((transfer) => transfer.to === 's3')
      const [holidayLeg] = await parkedLeg(home, holiday)
      assert.isTrue(holidayLeg.needsReview, 'the guess flagged it')
      const holidayDebit = await otherLegOf(holidayLeg)
      await Transaction.query().where('id', holidayDebit.id).update({ status: 'pending' })
      const [holiday2] = TRANSFERS.filter((transfer) => transfer.to === 's3').slice(1)
      const [guessedLeg] = await parkedLeg(home, holiday2)
      const guessedDebit = await otherLegOf(guessedLeg)
      assert.isTrue(guessedDebit.needsReview)

      await importSavings(client, home, 's2', s2)
      await importSavings(client, home, 's3', s3)

      for (const leg of [
        billsLeg,
        holidayLeg,
        guessedLeg,
        billsDebit,
        holidayDebit,
        guessedDebit,
      ]) {
        await leg.refresh()
      }
      assert.isTrue(billsDebit.needsReview, 'a flag set for another cause stays')
      assert.isTrue(holidayDebit.needsReview, 'a dropped hold stays in review')
      assert.isFalse(holidayLeg.needsReview, 'the bank showed where it went')
      assert.isFalse(guessedLeg.needsReview)
      assert.isFalse(guessedDebit.needsReview, 'the guess is no longer one')
    })

    test('test_a_learned_rule_does_not_file_a_later_savings_credit_as_a_transfer', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const keepAsIncome = (rows: any[]) =>
        rows
          .filter((row) => row.resolution === 'needs_confirmation' && row.match === null)
          .map((row) => ({ rowId: row.id, resolution: 'new' }))
      await importSavings(client, home, 's1', home.savings.id, SAVINGS_TO_NOVEMBER, keepAsIncome)
      const savingsSum = await ledgerSum(home.savings.id)
      const transfers = await countOf(Transfer.query().where('household_id', home.household.id))
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      const october = TRANSFERS.find((transfer) => transfer.date === '2026-10-20')!

      const { batch, rows } = await stageSavings(client, home, 's2', s2, SAVINGS_TO_NOVEMBER)

      const row = rows.find((candidate) => candidate.description === details(october))
      // The `bills` rule was learned on the everyday memo and names savings:
      // no movement there proves it, so a person decides.
      assert.include(row, { resolution: 'needs_confirmation', needsReview: true })
      assert.include(row.reasons, 'transfer_rule_unproven')
      assert.equal(row.transfer.accountId, home.savings.id, 'proposed, not decided')
      const blocked = await confirm(client, home.owner, batch.id, acceptMatches(rows))
      blocked.assertStatus(422)
      blocked.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        transfers,
        'no phantom transfer'
      )
      assert.equal(await ledgerSum(home.savings.id), savingsSum, 'S1 untouched')
    })

    test('test_a_leg_with_a_bank_row_of_its_own_is_never_claimed', async ({ client, assert }) => {
      const home = await production(client, assert)
      await importSavings(client, home, 's1', home.savings.id)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      // S2 shows a credit equal to a transfer S1's own row already matched.
      const [first] = TRANSFERS
      const [owned] = await parkedLeg(home, first)
      const csv = nabCsv([
        nabLine({
          date: '14 Feb 26',
          amount: '200.00',
          account: NUMBERS.s2,
          type: 'TRANSFER CREDIT',
          details: details(first),
          balance: '1200.00',
          category: 'Internal transfers',
        }),
      ])

      const upload = await uploadCsv(client, home.owner, csv, { accountId: s2 })

      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const [row] = await showRows(client, home.owner, batch.id)
      assert.isNull(row.match, 'S1 owns that leg')
      const forced = await confirm(client, home.owner, batch.id, [
        { rowId: row.id, resolution: 'auto_matched', matchTransactionId: owned.id },
      ])
      forced.assertStatus(422)
      await owned.refresh()
      assert.equal(owned.accountId, home.savings.id)
    })

    test('test_after_every_savings_export_each_account_reconciles_and_no_transfer_is_added', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)

      await importSavings(client, home, 's1', home.savings.id)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      await importSavings(client, home, 's2', s2)
      const s3 = await newSavingsAccount(client, home.owner, 'Holiday saver')
      const third = await importSavings(client, home, 's3', s3)

      assert.isTrue(third.result.reconciliation.balanced)
      await assertReconciled(assert, home, { s1: home.savings.id, s2, s3 }, SAVINGS_TO_SEPTEMBER.to)
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        home.transfersBefore
      )
      assert.equal(await ledgerSum(home.everyday.id), home.everydaySum)
      assert.equal(
        await countOf(Transaction.query().where('account_id', home.everyday.id)),
        home.everydayRows
      )
    })

    test('test_the_savings_exports_in_reverse_order_end_in_the_same_ledger', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)

      const s3 = await newSavingsAccount(client, home.owner, 'Holiday saver')
      await importSavings(client, home, 's3', s3)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      await importSavings(client, home, 's2', s2)
      const first = await importSavings(client, home, 's1', home.savings.id)

      assert.isTrue(first.result.reconciliation.balanced, 'nothing foreign left in savings')
      await assertReconciled(assert, home, { s1: home.savings.id, s2, s3 }, SAVINGS_TO_SEPTEMBER.to)
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        home.transfersBefore
      )
    })

    test('test_an_everyday_re_export_after_the_savings_exports_links_their_rows', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const later = TRANSFERS.filter((transfer) => transfer.date > FIRST_EXPORT.to)
      // A savings row whose everyday side is not in the ledger yet: a person
      // adds it as income for now.
      const keepAsIncome = (rows: any[]) =>
        rows
          .filter((row) => row.resolution === 'needs_confirmation' && row.match === null)
          .map((row) => ({ rowId: row.id, resolution: 'new' }))

      const s1 = await importSavings(
        client,
        home,
        's1',
        home.savings.id,
        SAVINGS_TO_NOVEMBER,
        keepAsIncome
      )
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      await importSavings(client, home, 's2', s2, SAVINGS_TO_NOVEMBER, keepAsIncome)
      const s3 = await newSavingsAccount(client, home.owner, 'Holiday saver')
      await importSavings(client, home, 's3', s3, SAVINGS_TO_NOVEMBER, keepAsIncome)
      assert.isTrue(s1.rows.some((row) => row.date === '2026-10-14'))

      const upload = await uploadCsv(
        client,
        home.owner,
        EVERYDAY.export(RE_EXPORT.from, RE_EXPORT.to)
      )
      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const rows = await showRows(client, home.owner, batch.id)
      const accounts = { s1: home.savings.id, s2, s3 }
      for (const transfer of later) {
        const row = rows.find((candidate) => candidate.description === details(transfer))
        if (row.resolution === 'auto_matched') {
          // The savings import already made the transfer: this row is the
          // bank copy of its leg here, or claims the leg it filed under
          // another account (the learned `Bills` rule still named savings
          // while S2's own export was staged).
          const leg = await Transaction.findOrFail(row.match.transactionId)
          assert.equal(leg.kind, 'transfer', transfer.ref)
          if (leg.accountId !== home.everyday.id) {
            assert.include(row.reasons, 'transfer_filed_elsewhere', transfer.ref)
          }
          continue
        }
        // The savings row a person kept as income becomes the other leg.
        assert.include(row, { resolution: 'transfer_leg' }, transfer.ref)
        assert.equal(row.transfer.accountId, accounts[transfer.to], transfer.ref)
        assert.isNotNull(row.transfer.legTransactionId, 'the savings row already in the ledger')
      }
      const done = await confirm(client, home.owner, batch.id)
      done.assertStatus(200)
      assert.isTrue(done.body().data.reconciliation.balanced)

      await assertReconciled(assert, home, accounts, SAVINGS_TO_NOVEMBER.to, RE_EXPORT.to)
      assert.equal(
        await countOf(Transfer.query().where('household_id', home.household.id)),
        home.transfersBefore + later.length
      )
    })

    test('test_with_three_savings_accounts_a_new_everyday_transfer_is_not_sent_to_the_first', async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      await importSavings(client, home, 's1', home.savings.id)
      const s2 = await newSavingsAccount(client, home.owner, 'Bills saver')
      await importSavings(client, home, 's2', s2)
      const s3 = await newSavingsAccount(client, home.owner, 'Holiday saver')
      await importSavings(client, home, 's3', s3)

      const upload = await uploadCsv(
        client,
        home.owner,
        EVERYDAY.export('2026-09-27', '2026-10-31')
      )
      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const rows = await showRows(client, home.owner, batch.id)
      const row = (target: Target) =>
        rows.find((candidate) => candidate.description.endsWith(MEMOS[target]))

      // A memo a person taught follows the account the bank proved, but a
      // rule a claim moved only proposes it until a person confirms one row.
      assert.include(row('s2'), { resolution: 'needs_confirmation' })
      assert.include(row('s2').reasons, 'transfer_rule_unproven')
      assert.equal(row('s2').transfer.accountId, s2)
      assert.sameMembers(row('s2').transfer.candidateAccountIds, [s2, home.savings.id])
      // Any other internal transfer: the app cannot tell which account, it asks.
      for (const target of ['s1', 's3'] as const) {
        assert.include(row(target), { resolution: 'needs_confirmation' }, target)
        assert.isNull(row(target).transfer.accountId)
        assert.include(row(target).reasons, 'transfer_destination_unknown')
      }

      // The person files the holiday transfer under the first savings account by mistake.
      const done = await confirm(client, home.owner, batch.id, [
        { rowId: row('s2').id, resolution: 'transfer_leg', transferAccountId: s2 },
        { rowId: row('s1').id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
        { rowId: row('s3').id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
      ])
      done.assertStatus(200)

      // S3's next export claims it back.
      const holiday = TRANSFERS.find((transfer) => transfer.date === '2026-10-05')!
      const next = await importSavings(client, home, 's3', s3, {
        from: '2026-10-01',
        to: '2026-10-31',
      })
      const claim = next.rows.find((candidate) => candidate.description === details(holiday))
      assert.include(claim, { resolution: 'auto_matched' })
      assert.include(claim.reasons, 'transfer_filed_elsewhere')
      const [leg] = await parkedLeg(home, holiday)
      assert.equal(leg.accountId, s3)
    })
  }
)
