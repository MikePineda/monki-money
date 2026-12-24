import { test } from '@japa/runner'
import type User from '#models/user'
import Account from '#models/account'
import Transfer from '#models/transfer'
import ImportRow from '#models/import_row'
import Transaction from '#models/transaction'
import type { ApiClient } from '@japa/api-client'
import drive from '@adonisjs/drive/services/main'
import { freezeClock } from '#tests/helpers/ledger'
import { nabCsv } from '#tests/helpers/importing'
import { AccountFactory } from '#database/factories/account_factory'
import { BankHistory, type Movement } from '#tests/helpers/nab_history'
import {
  EVERYDAY_NUMBER,
  SAVINGS_NUMBER,
  countOf,
  nabHousehold,
  uploadCsv,
} from '#tests/helpers/imports'

/**
 * The catch-up after the first bank import: a household whose NAB everyday
 * account was imported once (February to late September, the last holds
 * still pending, its transfers to savings already in the ledger as legs),
 * then uploads an overlapping re-export of that account and the first
 * export of the savings account, in either order or in one file. Every
 * value is synthetic (holder `MORROW AJ`, invented references and merchants).
 */

const TODAY = '2026-12-01T09:00:00+10:00'

/** The everyday export already imported, and the two files of the catch-up. */
const FIRST_EXPORT = { from: '2026-02-01', to: '2026-09-26' }
const RE_EXPORT = { from: '2026-09-19', to: '2026-11-26' }
const SAVINGS_EXPORT = { from: '2026-01-20', to: '2026-11-26' }
/** A savings export that ends before the re-export's new months. */
const SAVINGS_EXPORT_TO_SEPTEMBER = { from: '2026-01-20', to: '2026-09-30' }

const HOLDER = 'MORROW AJ'

/** A movement between the everyday and the savings account (`cents` > 0: into savings). */
interface InternalTransfer {
  date: string
  cents: number
  ref: string
  /** The memo the person typed; null = NAB's own `Linked Acc Trns`. */
  memo: string | null
  /** The savings side's date, when the bank shows it later. */
  savingsDate?: string
}

const TRANSFERS: InternalTransfer[] = [
  // NAB's own memo, monthly.
  ...['02', '03', '04', '05', '06', '07', '08', '09', '10', '11'].map((month) => ({
    date: `2026-${month}-10`,
    cents: 50_000,
    ref: `A20000010${month}`,
    memo: null,
  })),
  // Money back from savings.
  { date: '2026-06-12', cents: -40_000, ref: 'A2000001101', memo: null },
  // Two equal transfers on one day.
  { date: '2026-08-03', cents: 10_000, ref: 'A2000001201', memo: null },
  { date: '2026-08-03', cents: 10_000, ref: 'A2000001202', memo: null },
  // Inside the overlap of the two everyday exports.
  { date: '2026-09-22', cents: 2_000, ref: 'A2000001301', memo: null },
  // Memos the person typed (decided by hand on the first import).
  { date: '2026-03-21', cents: 15_000, ref: 'A2000002001', memo: 'Holiday fund' },
  { date: '2026-04-22', cents: 7_500, ref: 'A2000002002', memo: 'xd' },
  { date: '2026-05-23', cents: 32_000, ref: 'A2000002003', memo: 'Car rego' },
  { date: '2026-06-24', cents: 15_000, ref: 'A2000002004', memo: 'Holiday fund' },
  { date: '2026-07-25', cents: 6_000, ref: 'A2000002005', memo: 'Gift' },
  {
    date: '2026-08-26',
    cents: 4_550,
    ref: 'A2000002006',
    memo: 'Bills buffer',
    savingsDate: '2026-08-27',
  },
  // A typed memo after the first import.
  { date: '2026-10-20', cents: 15_000, ref: 'A2000002007', memo: 'Holiday fund' },
]

const FREE_MEMO_PREFIX = 'ONLINE A2000002'

function everydayDetails(transfer: InternalTransfer) {
  return `ONLINE ${transfer.ref} ${transfer.memo ?? 'Linked Acc Trns'} ${HOLDER}`
}

function everydayHistory(): BankHistory {
  const movements: Movement[] = []
  for (let month = 2; month <= 11; month++) {
    const mm = String(month).padStart(2, '0')
    movements.push({
      date: `2026-${mm}-01`,
      amountCents: 300_000,
      type: 'INTER-BANK CREDIT',
      details: 'ACME PAYROLL Acme Widgets Pt CARDHOLDER TWO',
      category: 'Income',
    })
    for (const [day, card, cents] of [
      ['05', '1111', 8_000 + month * 113],
      ['19', '2222', 8_457 + month * 113],
    ] as const) {
      const purchaseDay = String(Number(day) - 2).padStart(2, '0')
      movements.push({
        date: `2026-${mm}-${day}`,
        amountCents: -cents,
        type: 'MISCELLANEOUS DEBIT',
        details: `V${card} ${purchaseDay}/${mm} FRESHCO MARKET NORTHVALE 70000${mm}${day}01`,
        category: 'Groceries',
        merchant: 'FreshCo Market (Northvale Village)',
      })
    }
  }
  // Rent the day after a transfer of the same amount (never its other leg).
  for (const month of ['02', '04', '10']) {
    movements.push({
      date: `2026-${month}-11`,
      amountCents: -50_000,
      type: 'MISCELLANEOUS DEBIT',
      details: `DEFT PAYMENTS RENT 00${month}`,
      category: 'Mortgage & rent',
    })
  }
  // Hnry pays invoices: six before the first export ended, two after.
  for (const [index, date] of [
    '2026-03-15',
    '2026-04-15',
    '2026-05-15',
    '2026-06-15',
    '2026-07-15',
    '2026-08-14',
    '2026-10-15',
    '2026-11-16',
  ].entries()) {
    movements.push({
      date,
      amountCents: 125_000 + index * 100,
      type: 'INTER-BANK CREDIT',
      details: `Hnry - INV-100010${index} HNRY Cardholder One`,
      category: 'Transfers in',
    })
  }
  movements.push({
    date: '2026-09-20',
    amountCents: -650,
    type: 'MISCELLANEOUS DEBIT',
    details: 'V1111 18/09 CORNER BAKERY SAMPLEVILLE 70000091801',
    category: 'Restaurants & takeaway',
    merchant: 'Corner Bakery',
  })
  for (const transfer of TRANSFERS) {
    movements.push({
      date: transfer.date,
      amountCents: -transfer.cents,
      type: transfer.cents > 0 ? 'TRANSFER DEBIT' : 'TRANSFER CREDIT',
      details: everydayDetails(transfer),
      category: 'Internal transfers',
    })
  }
  // Holds still pending when the first export was taken; they post later
  // with another type, text and date.
  movements.push(
    {
      date: '2026-09-28',
      amountCents: -900,
      type: 'MISCELLANEOUS DEBIT',
      details: 'V1111 24/09 KMART 9999 SAMPLEVILLE 70000092401',
      category: 'Other shopping',
      merchant: 'Kmart (Sampleville)',
      pending: {
        date: '2026-09-24',
        type: 'EFTPOS DEBIT',
        details: 'POS 24/09 KMART 9999 SAMPLEVILLE',
      },
    },
    {
      date: '2026-09-29',
      amountCents: -4_120,
      type: 'MISCELLANEOUS DEBIT',
      details: 'V2222 25/09 FRESHCO MARKET NORTHVALE 70000092501',
      category: 'Groceries',
      merchant: 'FreshCo Market (Northvale Village)',
      pending: {
        date: '2026-09-25',
        type: 'EFTPOS DEBIT',
        details: 'POS 25/09 FRESHCO MARKET NORTHVALE',
      },
    },
    {
      date: '2026-09-28',
      amountCents: -1_275,
      type: 'MISCELLANEOUS DEBIT',
      details: 'V1111 26/09 CORNER BAKERY SAMPLEVILLE 70000092601',
      category: 'Restaurants & takeaway',
      merchant: 'Corner Bakery',
      pending: {
        date: '2026-09-26',
        type: 'EFTPOS DEBIT',
        details: 'POS 26/09 CORNER BAKERY SAMPLEVILLE',
      },
    }
  )
  return new BankHistory(EVERYDAY_NUMBER, 200_000, movements)
}

/** How the savings export may write the bank's copy of an internal transfer. */
type SavingsText = 'nab_memo' | 'free_text' | 'no_category'
const SAVINGS_TEXTS: SavingsText[] = ['nab_memo', 'free_text', 'no_category']

function savingsHistory(text: SavingsText): BankHistory {
  const movements: Movement[] = [
    {
      date: '2026-01-22',
      amountCents: 25_000,
      type: 'DIRECT CREDIT',
      details: 'GOVT REBATE 0001234567',
      category: 'Transfers in',
    },
    {
      date: '2026-07-08',
      amountCents: -30_000,
      type: 'TRANSFER DEBIT',
      details: 'ONLINE A2000009001 Bond J SMITHERS',
      category: 'Transfers out',
    },
  ]
  for (const [month, day] of [
    ['01', 31],
    ['02', 28],
    ['03', 31],
    ['04', 30],
    ['05', 31],
    ['06', 30],
    ['07', 31],
    ['08', 31],
    ['09', 30],
    ['10', 31],
  ] as const) {
    movements.push({
      date: `2026-${month}-${day}`,
      amountCents: 900 + Number(month) * 41,
      type: 'INTEREST PAID',
      details: 'INTEREST PAID',
      category: 'Other income',
    })
  }
  for (const transfer of TRANSFERS) {
    const direction = transfer.cents > 0 ? 'Everyday to savings' : 'Savings to everyday'
    movements.push({
      date: transfer.savingsDate ?? transfer.date,
      amountCents: transfer.cents,
      type: transfer.cents > 0 ? 'TRANSFER CREDIT' : 'TRANSFER DEBIT',
      details:
        text === 'nab_memo'
          ? everydayDetails(transfer)
          : `INTERNET TRANSFER ${transfer.ref} ${direction}`,
      category: text === 'no_category' ? '' : 'Internal transfers',
    })
  }
  return new BankHistory(SAVINGS_NUMBER, 1_000_000, movements)
}

const EVERYDAY = everydayHistory()

/** The internal transfers each export of the everyday account covers. */
function transfersIn(range: { from: string; to: string }) {
  return TRANSFERS.filter((transfer) => transfer.date >= range.from && transfer.date <= range.to)
}

async function showRows(client: ApiClient, user: User, batchId: number) {
  const detail = await client.get(`/api/v1/imports/${batchId}`).actingAs(user)
  detail.assertStatus(200)
  return detail.body().data as { rows: any[]; [key: string]: any }
}

/** A match a person accepts: the row's proposed ledger row, as the review screen sends it. */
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
 * Production today: everyday (number known), savings (no number, no
 * opening), the Hnry wallet and cash; the first everyday export imported,
 * its typed-memo transfers decided to savings by a person.
 */
async function production(client: ApiClient, assert: any) {
  const home = await nabHousehold()
  const cash = await AccountFactory.merge({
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
  const { rows } = await showRows(client, home.owner, batch.id)
  const typed = rows.filter((row) => row.description.startsWith(FREE_MEMO_PREFIX))
  assert.lengthOf(typed, 6)
  // Money back from savings: a credit from an account at the bank only
  // proposes it, even on the household's first upload; the person confirms.
  const fromSavings = rows.filter(
    (row) =>
      row.resolution === 'needs_confirmation' &&
      row.amountCents > 0 &&
      row.transfer?.accountId === home.savings.id
  )
  assert.lengthOf(fromSavings, 1)
  const done = await confirm(
    client,
    home.owner,
    batch.id,
    [...typed, ...fromSavings].map((row) => ({
      rowId: row.id,
      resolution: 'transfer_leg',
      transferAccountId: home.savings.id,
    }))
  )
  done.assertStatus(200)
  assert.isTrue(done.body().data.reconciliation.balanced, 'the first import reconciles')

  const legs = await Transaction.query()
    .where('account_id', home.savings.id)
    .where('kind', 'transfer')
    .orderBy('date')
    .orderBy('id')
  assert.lengthOf(legs, transfersIn(FIRST_EXPORT).length)
  assert.isTrue(legs.every((leg) => leg.source === 'import'))
  const pending = await Transaction.query()
    .where('account_id', home.everyday.id)
    .where('status', 'pending')
  assert.lengthOf(pending, 3)

  return { ...home, cash, firstBatchId: batch.id as number, savingsLegs: legs, pending }
}

type Production = Awaited<ReturnType<typeof production>>

async function transferCount(householdId: number) {
  return countOf(Transfer.query().where('household_id', householdId))
}

/** Sum of an account's ledger rows (no opening balance). */
async function ledgerSum(accountId: number) {
  const rows = await Transaction.query().where('account_id', accountId)
  return rows.reduce((total, row) => total + row.amountCents, 0)
}

/**
 * Re-export of the everyday account, staged and confirmed as proposed. A
 * pairing with a savings row no reference proves (a savings export that
 * writes no `ONLINE` reference and no category) is proposed: a person
 * confirms it.
 */
async function catchUpEveryday(client: ApiClient, assert: any, home: Production) {
  const upload = await uploadCsv(client, home.owner, EVERYDAY.export(RE_EXPORT.from, RE_EXPORT.to))
  upload.assertStatus(201)
  const batch = upload.body().data[0]
  const { rows } = await showRows(client, home.owner, batch.id)
  const paired = rows.filter(
    (row) => row.resolution === 'needs_confirmation' && row.transfer?.legTransactionId
  )
  const done = await confirm(client, home.owner, batch.id, [
    ...acceptMatches(rows),
    ...paired.map((row) => ({
      rowId: row.id,
      resolution: 'transfer_leg',
      transferAccountId: row.transfer.accountId,
    })),
  ])
  done.assertStatus(200)
  assert.isTrue(done.body().data.reconciliation.balanced, 'the re-export reconciles')
  return { batch, rows }
}

/** First savings export, mapped to the savings account, matches accepted. */
async function catchUpSavings(
  client: ApiClient,
  assert: any,
  home: Production,
  savings: BankHistory,
  range = SAVINGS_EXPORT
) {
  const upload = await uploadCsv(client, home.owner, savings.export(range.from, range.to), {
    accountId: home.savings.id,
  })
  upload.assertStatus(201)
  const batch = upload.body().data[0]
  const { rows } = await showRows(client, home.owner, batch.id)
  // A transfer nothing in the ledger proves yet (dated after the everyday
  // account's last import) only proposes its other account: a person confirms it.
  const asked = rows.filter(
    (row) =>
      row.resolution === 'needs_confirmation' && row.match === null && row.transfer?.accountId
  )
  const done = await confirm(client, home.owner, batch.id, [
    ...acceptMatches(rows),
    ...asked.map((row) => ({
      rowId: row.id,
      resolution: 'transfer_leg',
      transferAccountId: row.transfer.accountId,
    })),
  ])
  done.assertStatus(200)
  assert.deepInclude(done.body().data.reconciliation, {
    expectedBalanceCents: savings.balanceOn(range.to),
    balanced: true,
  })
  return { batch, rows, asked }
}

/** Both accounts end where the bank says, with one transfer per movement. */
async function assertCaughtUp(assert: any, home: Production, savings: BankHistory) {
  const everyday = await Account.findOrFail(home.everyday.id)
  const saved = await Account.findOrFail(home.savings.id)
  assert.equal(
    everyday.openingBalanceCents + (await ledgerSum(everyday.id)),
    EVERYDAY.balanceOn(RE_EXPORT.to),
    'everyday ledger == bank'
  )
  assert.equal(
    saved.openingBalanceCents + (await ledgerSum(saved.id)),
    savings.balanceOn(SAVINGS_EXPORT.to),
    'savings ledger == bank'
  )
  assert.equal(saved.openingBalanceCents, 1_000_000)
  assert.equal(saved.openingBalanceDate, '2026-01-21')
  assert.equal(
    await countOf(
      Transfer.query()
        .where('household_id', home.household.id)
        .where((pair) => pair.where('from_account_id', saved.id).orWhere('to_account_id', saved.id))
    ),
    TRANSFERS.length,
    'one transfer per movement between the accounts'
  )
  // Every bank row of both accounts became exactly one ledger row.
  for (const accountId of [everyday.id, saved.id]) {
    const linked = await ImportRow.query()
      .where('account_id', accountId)
      .whereNotIn('resolution', ['duplicate', 'superseded'])
      .whereNotNull('transaction_id')
    const ids = linked.map((row) => row.transactionId)
    assert.equal(new Set(ids).size, ids.length, `no ledger row of ${accountId} counted twice`)
    assert.equal(
      await countOf(Transaction.query().where('account_id', accountId)),
      ids.length,
      `every ledger row of ${accountId} is one bank row`
    )
  }
}

/** Re-uploading a file already confirmed brings nothing new. */
async function assertReuploadIsDuplicates(
  client: ApiClient,
  assert: any,
  home: Production,
  csv: Buffer
) {
  const before = await countOf(Transaction.query().where('household_id', home.household.id))
  const upload = await uploadCsv(client, home.owner, csv)
  upload.assertStatus(201)
  for (const batch of upload.body().data) {
    assert.equal(batch.status, 'completed')
    assert.equal(batch.counts.duplicate, batch.counts.rows)
  }
  assert.equal(await countOf(Transaction.query().where('household_id', home.household.id)), before)
}

test.group('Imports: catching up the everyday re-export and the first savings export', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_overlapping_re_export_dedupes_upgrades_pending_holds_and_reconciles', async ({
    client,
    assert,
  }) => {
    const home = await production(client, assert)
    const transfersBefore = await transferCount(home.household.id)

    const upload = await uploadCsv(
      client,
      home.owner,
      EVERYDAY.export(RE_EXPORT.from, RE_EXPORT.to)
    )

    upload.assertStatus(201)
    const batch = upload.body().data[0]
    const { rows } = await showRows(client, home.owner, batch.id)
    const overlap = EVERYDAY.postedBetween(RE_EXPORT.from, FIRST_EXPORT.to)
    assert.lengthOf(
      rows.filter((row) => row.resolution === 'duplicate'),
      overlap.length,
      'rows already posted in the first export'
    )
    for (const hold of home.pending) {
      const posted = rows.filter(
        (row) => row.amountCents === hold.amountCents && row.match?.transactionId === hold.id
      )
      assert.lengthOf(posted, 1, `the posted copy of ${hold.rawDescription}`)
      assert.include(posted[0], { resolution: 'auto_matched', needsReview: false })
      assert.isTrue(posted[0].match.upgradesPending)
    }
    const byDetails = (prefix: string) => rows.find((row) => row.description.startsWith(prefix))
    for (const transfer of transfersIn({ from: '2026-09-27', to: RE_EXPORT.to })) {
      const row = byDetails(`ONLINE ${transfer.ref}`)
      assert.include(row, { resolution: 'transfer_leg', needsReview: false }, transfer.ref)
      assert.equal(row.transfer.accountId, home.savings.id)
    }
    for (const prefix of ['Hnry - INV-1000106', 'Hnry - INV-1000107']) {
      assert.include(byDetails(prefix), { resolution: 'transfer_leg', needsReview: false })
      assert.equal(byDetails(prefix).transfer.accountId, home.hnry.id)
    }
    assert.include(byDetails('DEFT PAYMENTS RENT 0010'), { resolution: 'new' })
    assert.lengthOf(
      rows.filter((row) => row.resolution === 'needs_confirmation'),
      0,
      'nothing waits for a person'
    )
    assert.deepInclude(batch.reconciliation, {
      expectedBalanceCents: EVERYDAY.balanceOn(RE_EXPORT.to),
      balanced: true,
    })

    const done = await confirm(client, home.owner, batch.id)

    done.assertStatus(200)
    assert.deepInclude(done.body().data.reconciliation, {
      expectedBalanceCents: EVERYDAY.balanceOn(RE_EXPORT.to),
      computedBalanceCents: EVERYDAY.balanceOn(RE_EXPORT.to),
      balanced: true,
    })
    for (const hold of home.pending) {
      await hold.refresh()
      assert.equal(hold.status, 'cleared')
      assert.equal(
        await countOf(
          Transaction.query()
            .where('account_id', home.everyday.id)
            .where('amount_cents', hold.amountCents)
        ),
        1,
        'the posted copy upgraded the hold, it did not add a row'
      )
    }
    const superseded = await ImportRow.query()
      .where('import_batch_id', home.firstBatchId)
      .where('resolution', 'superseded')
    assert.lengthOf(superseded, 3)
    // Three new transfers to savings and two from Hnry.
    assert.equal(await transferCount(home.household.id), transfersBefore + 5)

    await assertReuploadIsDuplicates(
      client,
      assert,
      home,
      EVERYDAY.export(RE_EXPORT.from, RE_EXPORT.to)
    )
    await assertReuploadIsDuplicates(
      client,
      assert,
      home,
      EVERYDAY.export(FIRST_EXPORT.from, FIRST_EXPORT.to)
    )
  })

  for (const text of SAVINGS_TEXTS) {
    test(`test_savings_export_matches_legs_created_by_the_other_accounts_import (${text})`, async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const savings = savingsHistory(text)
      const csv = savings.export(SAVINGS_EXPORT_TO_SEPTEMBER.from, SAVINGS_EXPORT_TO_SEPTEMBER.to)
      const transfersBefore = await transferCount(home.household.id)
      const everydayBefore = await ledgerSum(home.everyday.id)
      const everydayRows = await countOf(Transaction.query().where('account_id', home.everyday.id))

      const unknown = await uploadCsv(client, home.owner, csv)
      unknown.assertStatus(422)
      unknown.assertBodyContains({
        code: 'E_IMPORT_UNKNOWN_ACCOUNTS',
        accountNumbers: [SAVINGS_NUMBER],
      })

      const upload = await uploadCsv(client, home.owner, csv, { accountId: home.savings.id })

      upload.assertStatus(201)
      const batch = upload.body().data[0]
      await home.savings.refresh()
      assert.equal(home.savings.externalAccountNumber, SAVINGS_NUMBER)
      assert.equal(batch.reconciliation.openingBalanceCents, 1_000_000)
      const { rows } = await showRows(client, home.owner, batch.id)
      for (const leg of home.savingsLegs) {
        const copies = rows.filter((row) => row.match?.transactionId === leg.id)
        assert.lengthOf(copies, 1, `one bank row is the copy of the leg of ${leg.date}`)
        assert.oneOf(copies[0].resolution, ['auto_matched', 'needs_confirmation'], leg.date)
      }
      // What the review asks: with the bank's reference on both sides,
      // nothing (it tells the two equal legs of one day apart); with the
      // transfer signal only, one of those two; without either, every leg.
      const asked = rows.filter((row) => row.resolution === 'needs_confirmation')
      if (text === 'no_category') {
        assert.lengthOf(asked, home.savingsLegs.length)
      } else if (text === 'nab_memo') {
        assert.lengthOf(asked, 0)
      } else {
        assert.lengthOf(asked, 1)
        assert.equal(asked[0].date, '2026-08-03')
      }
      // The default `Linked Acc Trns` rule names the savings account itself:
      // it never decides a savings row.
      assert.isTrue(rows.every((row) => row.transfer === null || row.transfer.ruleId === null))
      const unmatched = rows.filter((row) => row.match === null)
      assert.lengthOf(unmatched, rows.length - home.savingsLegs.length)
      for (const row of unmatched) {
        assert.include(row, { resolution: 'new', transfer: null }, row.description)
      }
      assert.isTrue(batch.reconciliation.balanced, 'the staged batch already reconciles')

      const done = await confirm(client, home.owner, batch.id, acceptMatches(rows))

      done.assertStatus(200)
      assert.deepInclude(done.body().data.reconciliation, {
        expectedBalanceCents: savings.balanceOn(SAVINGS_EXPORT_TO_SEPTEMBER.to),
        computedBalanceCents: savings.balanceOn(SAVINGS_EXPORT_TO_SEPTEMBER.to),
        balanced: true,
      })
      const account = await Account.findOrFail(home.savings.id)
      assert.equal(account.openingBalanceCents, 1_000_000)
      assert.equal(account.openingBalanceDate, '2026-01-21', 'the day before the earliest row')
      assert.equal(
        account.openingBalanceCents + (await ledgerSum(account.id)),
        savings.balanceOn(SAVINGS_EXPORT_TO_SEPTEMBER.to)
      )
      assert.equal(await transferCount(home.household.id), transfersBefore, 'no second transfer')
      for (const leg of home.savingsLegs) {
        await leg.refresh()
        assert.include(leg.serialize(), { kind: 'transfer', status: 'cleared' })
        assert.isNotNull(leg.bankDate, 'the bank row stamped its date on the leg')
      }
      assert.equal(await ledgerSum(home.everyday.id), everydayBefore, 'everyday untouched')
      assert.equal(
        await countOf(Transaction.query().where('account_id', home.everyday.id)),
        everydayRows
      )

      await assertReuploadIsDuplicates(client, assert, home, csv)
    })
  }

  for (const text of SAVINGS_TEXTS) {
    test(`test_savings_export_before_the_re_export_catches_up_both_accounts (${text})`, async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const savings = savingsHistory(text)

      const { asked } = await catchUpSavings(client, assert, home, savings)
      for (const row of asked) {
        assert.include(row.reasons, 'transfer_rule_unproven', 'a savings row never files alone')
      }
      await catchUpEveryday(client, assert, home)

      await assertCaughtUp(assert, home, savings)
      await assertReuploadIsDuplicates(
        client,
        assert,
        home,
        savings.export(SAVINGS_EXPORT.from, SAVINGS_EXPORT.to)
      )
      await assertReuploadIsDuplicates(
        client,
        assert,
        home,
        EVERYDAY.export(RE_EXPORT.from, RE_EXPORT.to)
      )
    })

    test(`test_savings_export_after_the_re_export_catches_up_both_accounts (${text})`, async ({
      client,
      assert,
    }) => {
      const home = await production(client, assert)
      const savings = savingsHistory(text)

      await catchUpEveryday(client, assert, home)
      await catchUpSavings(client, assert, home, savings)

      await assertCaughtUp(assert, home, savings)
      await assertReuploadIsDuplicates(
        client,
        assert,
        home,
        savings.export(SAVINGS_EXPORT.from, SAVINGS_EXPORT.to)
      )
    })
  }

  test('test_both_exports_in_one_file_need_the_savings_number_then_catch_up_both', async ({
    client,
    assert,
  }) => {
    const home = await production(client, assert)
    const savings = savingsHistory('nab_memo')
    const both = nabCsv([
      ...EVERYDAY.exportLines(RE_EXPORT.from, RE_EXPORT.to),
      ...savings.exportLines(SAVINGS_EXPORT.from, SAVINGS_EXPORT.to),
    ])

    const unknown = await uploadCsv(client, home.owner, both)
    unknown.assertStatus(422)
    unknown.assertBodyContains({
      code: 'E_IMPORT_UNKNOWN_ACCOUNTS',
      accountNumbers: [SAVINGS_NUMBER],
    })
    // `accountId` maps one number only: the file needs the number set on the account.
    const mapped = await uploadCsv(client, home.owner, both, { accountId: home.savings.id })
    mapped.assertStatus(422)
    const numbered = await client
      .patch(`/api/v1/accounts/${home.savings.id}`)
      .json({ externalAccountNumber: SAVINGS_NUMBER })
      .actingAs(home.owner)
    numbered.assertStatus(200)

    const upload = await uploadCsv(client, home.owner, both)

    upload.assertStatus(201)
    const batches: any[] = upload.body().data
    assert.lengthOf(batches, 2)
    for (const batch of batches) {
      const { rows } = await showRows(client, home.owner, batch.id)
      const done = await confirm(client, home.owner, batch.id, acceptMatches(rows))
      done.assertStatus(200)
      assert.isTrue(done.body().data.reconciliation.balanced, `batch of ${batch.accountId}`)
    }
    await assertCaughtUp(assert, home, savings)
    await assertReuploadIsDuplicates(client, assert, home, both)
  })
})

/**
 * A savings credit the bank dates a few days after the everyday debit it
 * belongs to, in a savings export that runs past the everyday account's
 * last imported day. The same bank reference on both rows proves the pair
 * whatever the gap (within a week); a credit without it is only offered to
 * a person. Either way the money is never filed twice.
 */
const LATE_CREDIT_CELLS = (['same', 'none'] as const).flatMap((reference) =>
  (['everyday_first', 'savings_first'] as const).flatMap((order) =>
    ([3, 5] as const).map((gap) => ({
      label: `${order} / reference ${reference} / ${gap} days later`,
      reference,
      order,
      gap,
    }))
  )
)

const LATE_DEBIT: Movement = {
  date: '2026-03-30',
  amountCents: -8_000,
  type: 'TRANSFER DEBIT',
  details: 'ONLINE E0000000301 Linked Acc Trns MORROW AJ',
  category: 'Internal transfers',
}
const EARLY_PAYROLL: Movement = {
  date: '2026-03-02',
  amountCents: 450_000,
  type: 'INTER-BANK CREDIT',
  details: 'ACME PAYROLL Acme Widgets Pt CARDHOLDER TWO',
  category: 'Income',
}

function lateCredit(reference: 'same' | 'none', gap: number): Movement {
  const day = String(30 + gap - 31).padStart(2, '0')
  return {
    date: `2026-04-${day}`,
    amountCents: 8_000,
    type: 'TRANSFER CREDIT',
    details: `${reference === 'same' ? 'ONLINE E0000000301 ' : ''}Linked Acc Trns MORROW AJ`,
    category: 'Internal transfers',
  }
}

test.group('Imports: a late savings credit is never filed twice', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_a_late_savings_credit_never_duplicates_its_transfer ({label})')
    .with(LATE_CREDIT_CELLS)
    .run(async ({ client, assert }, cell) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const credit = lateCredit(cell.reference, cell.gap)
      const everyday = new BankHistory(EVERYDAY_NUMBER, 100_000, [EARLY_PAYROLL, LATE_DEBIT])
      const savings = new BankHistory(SAVINGS_NUMBER, 30_000, [credit])
      const stage = async (csv: Buffer) => {
        const upload = await uploadCsv(client, home.owner, csv)
        upload.assertStatus(201)
        const [batch] = upload.body().data
        const shown = await showRows(client, home.owner, batch.id)
        return { batch, rows: shown.rows as any[] }
      }
      const transfers = () => countOf(Transfer.query().where('household_id', home.household.id))
      const savingsCents = async () => {
        const rows = await Transaction.query().where('account_id', home.savings.id)
        return rows.reduce((total, row) => total + row.amountCents, 0)
      }

      if (cell.order === 'everyday_first') {
        const first = await stage(everyday.export('2026-03-01', '2026-03-31'))
        const done = await confirm(client, home.owner, first.batch.id)
        done.assertStatus(200)
        assert.equal(await transfers(), 1)

        const { batch, rows } = await stage(savings.export(credit.date, '2026-04-30'))
        const [row] = rows
        if (cell.reference === 'same') {
          assert.equal(row.resolution, 'auto_matched', 'the reference proves the leg')
          const matched = await confirm(client, home.owner, batch.id)
          matched.assertStatus(200)
        } else {
          assert.equal(row.resolution, 'needs_confirmation', 'offered to a person only')
          assert.isNotNull(row.match?.transactionId ?? null, 'the leg is proposed')
          const untouched = await confirm(client, home.owner, batch.id)
          untouched.assertStatus(422)
          const accepted = await confirm(client, home.owner, batch.id, [
            {
              rowId: row.id,
              resolution: 'auto_matched',
              matchTransactionId: row.match.transactionId,
            },
          ])
          accepted.assertStatus(200)
        }
      } else {
        const opening = await stage(everyday.export('2026-03-01', '2026-03-20'))
        const opened = await confirm(client, home.owner, opening.batch.id)
        opened.assertStatus(200)
        const filed = await stage(savings.export('2026-03-15', '2026-04-30'))
        const [income] = filed.rows
        const kept = await confirm(client, home.owner, filed.batch.id, [
          { rowId: income.id, resolution: 'new' },
        ])
        kept.assertStatus(200)

        const { batch, rows } = await stage(everyday.export('2026-03-21', '2026-03-31'))
        const row = rows.find((candidate) => candidate.amountCents === LATE_DEBIT.amountCents)
        if (cell.reference === 'same') {
          assert.equal(row.resolution, 'transfer_leg', 'the reference proves the pairing')
          assert.isNotNull(row.transfer.legTransactionId)
        } else {
          assert.equal(row.resolution, 'needs_confirmation', 'nothing proves it: a person decides')
          assert.include(row.reasons, 'transfer_rule_unproven')
          const untouched = await confirm(client, home.owner, batch.id)
          untouched.assertStatus(422)
          return
        }
        const done = await confirm(client, home.owner, batch.id)
        done.assertStatus(200)
      }
      assert.equal(await transfers(), 1, 'one transfer')
      assert.equal(await savingsCents(), 8_000, 'savings holds the money once')
    })
})
