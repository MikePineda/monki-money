import { test } from '@japa/runner'
import type User from '#models/user'
import Account from '#models/account'
import Transfer from '#models/transfer'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import type { ApiClient } from '@japa/api-client'
import drive from '@adonisjs/drive/services/main'
import TransactionSplit from '#models/transaction_split'
import { categoryBySlug, freezeClock } from '#tests/helpers/ledger'
import { BankHistory, type Movement } from '#tests/helpers/nab_history'
import {
  EVERYDAY_NUMBER,
  SAVINGS_NUMBER,
  countOf,
  nabHousehold,
  uploadCsv,
} from '#tests/helpers/imports'

/**
 * The transfer proof invariant (docs/import-pipeline.md): while staging a
 * file for account X, a row that would CREATE a transfer (no existing leg
 * claimed) is filed without a person only when X is an everyday account
 * already imported, the household has never confirmed an import of another
 * account, or a rule a person typed decides it. Every other door asks.
 *
 * The matrix opens every door the reviews found: account kind x
 * institution x opening balance date x how the account was created x
 * detection signal x the row dated before or after the everyday account's
 * last import. No row carries a reference that proves it.
 */

const TODAY = '2026-12-01T09:00:00+10:00'
const X_NUMBER = '555000555'
/** The everyday export confirmed before X's: its last day. */
const EVERYDAY_LAST = '2026-03-31'

const PAYROLL: Movement = {
  date: '2026-02-01',
  amountCents: 450_000,
  type: 'INTER-BANK CREDIT',
  details: 'ACME PAYROLL Acme Widgets Pt CARDHOLDER TWO',
  category: 'Income',
}

/**
 * The everyday account's first import: a person files `Bills` under the old
 * savings account (a learned rule), and NAB's own memo for holder MORROW AJ
 * goes there by the bank's default rule (the holder is then known there).
 */
const EVERYDAY = new BankHistory(EVERYDAY_NUMBER, 100_000, [
  PAYROLL,
  {
    date: '2026-03-05',
    amountCents: -8_000,
    type: 'TRANSFER DEBIT',
    details: 'ONLINE E0000000001 Bills',
    category: 'Internal transfers',
  },
  {
    date: '2026-03-07',
    amountCents: -5_000,
    type: 'TRANSFER DEBIT',
    details: 'ONLINE E0000000002 Linked Acc Trns MORROW AJ',
    category: 'Internal transfers',
  },
])

const SIGNALS = ['learned_rule', 'system_rule', 'linked_holder', 'bank_category'] as const
type Signal = (typeof SIGNALS)[number]
const TIMINGS = { before: '2026-03-20', after: '2026-04-10' } as const
type Timing = keyof typeof TIMINGS

/** One credit per signal and timing in X's export, each its own reference and amount. */
function signalRow(signal: Signal, timing: Timing): Movement {
  const index = SIGNALS.indexOf(signal) + (timing === 'after' ? 10 : 0)
  const ref = `F${String(index + 1).padStart(10, '0')}`
  const memo: Record<Signal, string> = {
    learned_rule: 'Bills',
    // A holder nobody confirmed: the bank's default `Linked Acc Trns` rule decides.
    system_rule: 'Linked Acc Trns PARKER QZ',
    linked_holder: 'Linked Acc Trns MORROW AJ',
    bank_category: 'Rainy day',
  }
  return {
    date: TIMINGS[timing],
    amountCents: 1_013 + index * 197,
    type: 'TRANSFER CREDIT',
    details: `ONLINE ${ref} ${memo[signal]}`,
    category: 'Internal transfers',
  }
}

const X_ROWS = SIGNALS.flatMap((signal) =>
  (Object.keys(TIMINGS) as Timing[]).map((timing) => ({
    signal,
    timing,
    movement: signalRow(signal, timing),
  }))
)
const X_HISTORY = new BankHistory(X_NUMBER, 30_000, [
  ...X_ROWS.map((entry) => entry.movement),
  {
    date: '2026-03-31',
    amountCents: 321,
    type: 'INTEREST PAID',
    details: 'INTEREST PAID',
    category: 'Interest',
  },
])

const KINDS = ['transaction', 'savings', 'wallet', 'cash'] as const
const INSTITUTIONS = ['NAB', 'National Australia Bank', 'NAB Bank', null, 'Westpac'] as const
const OPENINGS = ['set', 'null'] as const
const CREATED = ['settings', 'upload_mapping'] as const

interface Cell {
  label: string
  kind: (typeof KINDS)[number]
  institution: (typeof INSTITUTIONS)[number]
  opening: (typeof OPENINGS)[number]
  created: (typeof CREATED)[number]
}

const CELLS: Cell[] = KINDS.flatMap((kind) =>
  INSTITUTIONS.flatMap((institution) =>
    OPENINGS.flatMap((opening) =>
      CREATED.map((created) => ({
        label: [kind, institution ?? 'empty', `opening ${opening}`, created].join(' / '),
        kind,
        institution,
        opening,
        created,
      }))
    )
  )
)

/**
 * The second matrix: X is an everyday or a savings account at the bank,
 * the row a debit or a credit, in X's first or second upload, opened by a
 * learned rule, a linked holder, the bank's category, a pairing with a
 * row typed by hand in a third account (the Hnry wallet) or a pairing with
 * a row typed in the rule's account four days later (no reference proves
 * that late other side, so a person decides). Only a debit of
 * an everyday account already imported, whose rule or holder names the
 * other account, files alone; every credit from an account at the bank
 * asks (an earlier import may have filed it already).
 */
const SIGNS = ['debit', 'credit'] as const
const UPLOADS = ['first', 'second'] as const
const DOORS = ['learned_rule', 'linked_holder', 'bank_category', 'pairing', 'late_pairing'] as const

interface LateCell {
  label: string
  kind: 'transaction' | 'savings'
  sign: (typeof SIGNS)[number]
  upload: (typeof UPLOADS)[number]
  door: (typeof DOORS)[number]
}

const LATE_CELLS: LateCell[] = (['transaction', 'savings'] as const).flatMap((kind) =>
  SIGNS.flatMap((sign) =>
    UPLOADS.flatMap((upload) =>
      DOORS.map((door) => ({
        label: [kind, sign, `${upload} upload`, door].join(' / '),
        kind,
        sign,
        upload,
        door,
      }))
    )
  )
)

/** The late row of a cell (after the everyday account's last import), its own reference. */
function lateRow(cell: LateCell): Movement {
  const memo: Record<LateCell['door'], string> = {
    learned_rule: 'Bills',
    linked_holder: 'Linked Acc Trns MORROW AJ',
    bank_category: 'Rainy day',
    pairing: 'Rainy day',
    late_pairing: 'Bills',
  }
  const cents = 3_377 + DOORS.indexOf(cell.door) * 101
  return {
    date: TIMINGS.after,
    amountCents: cell.sign === 'debit' ? -cents : cents,
    type: cell.sign === 'debit' ? 'TRANSFER DEBIT' : 'TRANSFER CREDIT',
    details: `ONLINE G${String(DOORS.indexOf(cell.door) + 1).padStart(10, '0')} ${memo[cell.door]}`,
    category: 'Internal transfers',
  }
}

/** Interest in March: X's first upload, when the cell's row comes in the second. */
const X_INTEREST: Movement = {
  date: '2026-03-31',
  amountCents: 321,
  type: 'INTEREST PAID',
  details: 'INTEREST PAID',
  category: 'Interest',
}

async function showRows(client: ApiClient, user: User, batchId: number): Promise<any[]> {
  const detail = await client.get(`/api/v1/imports/${batchId}`).actingAs(user)
  detail.assertStatus(200)
  return detail.body().data.rows
}

function confirm(client: ApiClient, user: User, batchId: number, decisions: object[] = []) {
  return client.post(`/api/v1/imports/${batchId}/confirm`).json({ decisions }).actingAs(user)
}

/** The household after its everyday account's first import was confirmed. */
async function everydayImported(client: ApiClient, assert: any) {
  const home = await nabHousehold()
  const upload = await uploadCsv(client, home.owner, EVERYDAY.export('2026-02-01', EVERYDAY_LAST))
  upload.assertStatus(201)
  const batch = upload.body().data[0]
  const rows = await showRows(client, home.owner, batch.id)
  const bills = rows.find((row) => row.description.endsWith('Bills'))
  const done = await confirm(client, home.owner, batch.id, [
    { rowId: bills.id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
  ])
  done.assertStatus(200)
  assert.isTrue(done.body().data.reconciliation.balanced)
  const learned = await MerchantRule.query()
    .where('household_id', home.household.id)
    .where('pattern', 'bills')
    .firstOrFail()
  assert.equal(learned.origin, 'learned')
  assert.equal(learned.transferAccountId, home.savings.id)
  return home
}

async function transferCount(householdId: number) {
  return countOf(Transfer.query().where('household_id', householdId))
}

/** Ledger rows (count and sum) of every account but `accountId`. */
async function elsewhere(householdId: number, accountId: number) {
  const rows = await Transaction.query()
    .where('household_id', householdId)
    .whereNot('account_id', accountId)
  return { count: rows.length, cents: rows.reduce((total, row) => total + row.amountCents, 0) }
}

test.group('Imports: a row with no proof never files a new transfer by itself', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_unproven_transfer_rows_ask_whatever_the_door ({label})')
    .with(CELLS)
    .run(async ({ client, assert }, cell) => {
      const home = await everydayImported(client, assert)
      const created = await client
        .post('/api/v1/accounts')
        .json({
          name: 'Account X',
          kind: cell.kind,
          institution: cell.institution,
          ...(cell.opening === 'set'
            ? { openingBalanceCents: 30_000, openingBalanceDate: '2026-01-19' }
            : {}),
          ...(cell.created === 'upload_mapping' ? { externalAccountNumber: X_NUMBER } : {}),
        })
        .actingAs(home.owner)
      created.assertStatus(201)
      const accountId: number = created.body().data.id
      const transfersBefore = await transferCount(home.household.id)
      const othersBefore = await elsewhere(home.household.id, accountId)

      const upload = await uploadCsv(
        client,
        home.owner,
        X_HISTORY.export('2026-03-01', '2026-04-30'),
        cell.created === 'settings' ? { accountId } : {}
      )

      upload.assertStatus(201)
      const batch = upload.body().data[0]
      assert.equal(batch.accountId, accountId)
      const rows = await showRows(client, home.owner, batch.id)
      for (const { signal, timing, movement } of X_ROWS) {
        const row = rows.find((candidate) => candidate.description === movement.details)
        const where = `${signal} ${timing}`
        assert.notEqual(row.resolution, 'transfer_leg', where)
        // Asks: a proposed account carries the reason, an unknown one is picked anyway.
        assert.equal(row.resolution, 'needs_confirmation', where)
        if (row.transfer?.accountId) assert.include(row.reasons, 'transfer_rule_unproven', where)
      }
      // The file's bank decides: an account with no institution takes the importer's bank.
      const account = await Account.findOrFail(accountId)
      assert.equal(account.institution, cell.institution ?? 'NAB')

      const untouched = await confirm(client, home.owner, batch.id)
      untouched.assertStatus(422)
      untouched.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })
      assert.equal(await transferCount(home.household.id), transfersBefore)

      const skipped = await confirm(
        client,
        home.owner,
        batch.id,
        rows
          .filter((row) => row.resolution === 'needs_confirmation')
          .map((row) => ({ rowId: row.id, resolution: 'ignored' }))
      )
      skipped.assertStatus(200)
      assert.equal(await transferCount(home.household.id), transfersBefore, 'no new transfer')
      assert.deepEqual(
        await elsewhere(home.household.id, accountId),
        othersBefore,
        'no leg appears in any other account'
      )
    })

  test('test_the_households_very_first_everyday_import_files_its_transfers_alone', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const history = new BankHistory(EVERYDAY_NUMBER, 100_000, [
      PAYROLL,
      {
        date: '2026-03-07',
        amountCents: -5_000,
        type: 'TRANSFER DEBIT',
        details: 'ONLINE E0000000002 Linked Acc Trns MORROW AJ',
        category: 'Internal transfers',
      },
    ])

    const upload = await uploadCsv(client, home.owner, history.export('2026-02-01', '2026-03-31'))

    upload.assertStatus(201)
    const batch = upload.body().data[0]
    const rows = await showRows(client, home.owner, batch.id)
    const row = rows.find((candidate) => candidate.description.includes('MORROW'))
    assert.include(row, { resolution: 'transfer_leg', needsReview: false })
    assert.deepEqual(row.reasons, [])
    const done = await confirm(client, home.owner, batch.id)
    done.assertStatus(200)
    assert.equal(done.body().data.transfers, 1)
    assert.isTrue(done.body().data.reconciliation.balanced)
  })

  test('test_an_everyday_accounts_later_imports_file_transfers_as_before', async ({
    client,
    assert,
  }) => {
    const home = await everydayImported(client, assert)
    const later = new BankHistory(EVERYDAY_NUMBER, 100_000, [
      ...EVERYDAY.movements,
      {
        date: '2026-04-05',
        amountCents: -8_100,
        type: 'TRANSFER DEBIT',
        details: 'ONLINE E0000000101 Bills',
        category: 'Internal transfers',
      },
      {
        date: '2026-04-07',
        amountCents: -5_100,
        type: 'TRANSFER DEBIT',
        details: 'ONLINE E0000000102 Linked Acc Trns MORROW AJ',
        category: 'Internal transfers',
      },
      {
        date: '2026-04-09',
        amountCents: -2_100,
        type: 'TRANSFER DEBIT',
        details: 'ONLINE E0000000103 Linked Acc Trns PARKER QZ',
        category: 'Internal transfers',
      },
    ])
    const transfersBefore = await transferCount(home.household.id)

    const upload = await uploadCsv(client, home.owner, later.export('2026-04-01', '2026-04-30'))

    upload.assertStatus(201)
    const batch = upload.body().data[0]
    const rows = await showRows(client, home.owner, batch.id)
    for (const memo of ['Bills', 'MORROW AJ', 'PARKER QZ']) {
      const row = rows.find((candidate) => candidate.description.endsWith(memo))
      assert.include(row, { resolution: 'transfer_leg', needsReview: false }, memo)
      assert.equal(row.transfer.accountId, home.savings.id, memo)
    }
    const done = await confirm(client, home.owner, batch.id)
    done.assertStatus(200)
    assert.equal(await transferCount(home.household.id), transfersBefore + 3)
    assert.isTrue(done.body().data.reconciliation.balanced)
  })
  test('test_late_rows_ask_by_sign_upload_and_door ({label})')
    .with(LATE_CELLS)
    .run(async ({ client, assert }, cell) => {
      const home = await everydayImported(client, assert)
      const created = await client
        .post('/api/v1/accounts')
        .json({ name: 'Account X', kind: cell.kind, institution: 'NAB' })
        .actingAs(home.owner)
      created.assertStatus(201)
      const accountId: number = created.body().data.id
      const late = lateRow(cell)
      const history = new BankHistory(X_NUMBER, 30_000, [X_INTEREST, late])
      if (cell.upload === 'second') {
        const first = await uploadCsv(
          client,
          home.owner,
          history.export('2026-03-01', '2026-03-31'),
          {
            accountId,
          }
        )
        first.assertStatus(201)
        const done = await confirm(client, home.owner, first.body().data[0].id)
        done.assertStatus(200)
      }
      let typed: Transaction | null = null
      if (cell.door === 'pairing' || cell.door === 'late_pairing') {
        // Typed by hand the next day in the wallet, or four days later in the
        // rule's account: the opposite amount, not a transfer.
        const entered = await client
          .post('/api/v1/transactions')
          .json({
            kind: late.amountCents < 0 ? 'income' : 'expense',
            accountId: cell.door === 'pairing' ? home.hnry.id : home.savings.id,
            date: cell.door === 'pairing' ? '2026-04-11' : '2026-04-14',
            amountCents: Math.abs(late.amountCents),
            payee: 'Grocermart',
          })
          .actingAs(home.owner)
        entered.assertStatus(201)
        typed = await Transaction.findOrFail(entered.body().data.id)
        assert.equal(typed.amountCents, -late.amountCents)
      }
      const transfersBefore = await transferCount(home.household.id)
      const othersBefore = await elsewhere(home.household.id, accountId)

      const upload = await uploadCsv(
        client,
        home.owner,
        history.export(cell.upload === 'second' ? '2026-04-01' : '2026-03-01', '2026-04-30'),
        { accountId }
      )

      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const rows = await showRows(client, home.owner, batch.id)
      const row = rows.find((candidate) => candidate.description === late.details)
      const alone =
        cell.kind === 'transaction' &&
        cell.upload === 'second' &&
        cell.sign === 'debit' &&
        (cell.door === 'learned_rule' || cell.door === 'linked_holder')
      if (alone) {
        assert.include(row, { resolution: 'transfer_leg', needsReview: false })
        assert.equal(row.transfer.accountId, home.savings.id)
        return
      }
      assert.equal(row.resolution, 'needs_confirmation')
      if (row.transfer?.accountId) assert.include(row.reasons, 'transfer_rule_unproven')

      const untouched = await confirm(client, home.owner, batch.id)
      untouched.assertStatus(422)
      untouched.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })
      const skipped = await confirm(
        client,
        home.owner,
        batch.id,
        rows
          .filter((candidate) => candidate.resolution === 'needs_confirmation')
          .map((candidate) => ({ rowId: candidate.id, resolution: 'ignored' }))
      )
      skipped.assertStatus(200)
      assert.equal(await transferCount(home.household.id), transfersBefore, 'no new transfer')
      assert.deepEqual(await elsewhere(home.household.id, accountId), othersBefore)
      if (typed) {
        const after = await Transaction.findOrFail(typed.id)
        assert.include(after.serialize(), { kind: typed.kind, transferId: null })
      }
    })

  test('test_pairing_with_a_hand_typed_expense_in_the_wallet_leaves_it_an_expense', async ({
    client,
    assert,
  }) => {
    // The fourth review's blocker 3: a savings credit from MORROW AJ dated
    // after the everyday's last import, and a Grocermart expense of the same
    // amount typed in the Hnry wallet the next day.
    const home = await everydayImported(client, assert)
    const created = await client
      .post('/api/v1/accounts')
      .json({ name: 'Saver X', kind: 'savings', institution: 'NAB' })
      .actingAs(home.owner)
    created.assertStatus(201)
    const accountId: number = created.body().data.id
    const entered = await client
      .post('/api/v1/transactions')
      .json({
        kind: 'expense',
        accountId: home.hnry.id,
        date: '2026-04-11',
        amountCents: 3_377,
        payee: 'Grocermart',
      })
      .actingAs(home.owner)
    entered.assertStatus(201)
    const expense = await Transaction.findOrFail(entered.body().data.id)
    const credit: Movement = {
      date: '2026-04-10',
      amountCents: 3_377,
      type: 'TRANSFER CREDIT',
      details: 'ONLINE H0000000001 Linked Acc Trns MORROW AJ',
      category: 'Internal transfers',
    }
    const history = new BankHistory(X_NUMBER, 30_000, [credit])
    const transfersBefore = await transferCount(home.household.id)

    const upload = await uploadCsv(client, home.owner, history.export('2026-04-01', '2026-04-30'), {
      accountId,
    })

    upload.assertStatus(201)
    const batch = upload.body().data[0]
    const [row] = await showRows(client, home.owner, batch.id)
    assert.include(row, { resolution: 'needs_confirmation', needsReview: true })
    assert.include(row.reasons, 'transfer_rule_unproven')
    const blocked = await confirm(client, home.owner, batch.id)
    blocked.assertStatus(422)
    const done = await confirm(client, home.owner, batch.id, [
      { rowId: row.id, resolution: 'transfer_leg', transferAccountId: home.everyday.id },
    ])
    done.assertStatus(200)
    assert.equal(await transferCount(home.household.id), transfersBefore + 1)
    const after = await Transaction.findOrFail(expense.id)
    assert.deepEqual(after.serialize(), expense.serialize(), 'the wallet expense stays an expense')
  })

  test('test_typed_transfers_the_bank_dates_a_day_later_are_never_filed_again ({label})')
    .with([
      { label: 'no references, later one typed first', referenced: false, typed: ['09', '08'] },
      { label: 'no references, earlier one typed first', referenced: false, typed: ['08', '09'] },
      { label: 'references, later one typed first', referenced: true, typed: ['09', '08'] },
      { label: 'references, earlier one typed first', referenced: true, typed: ['08', '09'] },
    ])
    .run(async ({ client, assert }, { referenced, typed }) => {
      // Equal transfers typed on 8 and 9 April, dated 9 and 10 by the bank,
      // and a third debit of 5 April nobody typed.
      const home = await everydayImported(client, assert)
      const cents = 6_400
      const transfersBefore = await transferCount(home.household.id)
      const before = await elsewhere(home.household.id, home.everyday.id)
      for (const day of typed) {
        const entered = await client
          .post('/api/v1/transfers')
          .json({
            fromAccountId: home.everyday.id,
            toAccountId: home.savings.id,
            date: `2026-04-${day}`,
            amountCents: cents,
          })
          .actingAs(home.owner)
        entered.assertStatus(201)
      }
      const later = new BankHistory(EVERYDAY_NUMBER, 100_000, [
        ...EVERYDAY.movements,
        ...['05', '09', '10'].map((day) => ({
          date: `2026-04-${day}`,
          amountCents: -cents,
          type: 'TRANSFER DEBIT',
          details: `${referenced ? `ONLINE K00000000${day} ` : ''}Bills`,
          category: 'Internal transfers',
        })),
      ])

      const upload = await uploadCsv(client, home.owner, later.export('2026-04-01', '2026-04-30'))

      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const rows = await showRows(client, home.owner, batch.id)
      const untyped = rows.find((row) => row.date === '2026-04-05')
      assert.include(untyped, { resolution: 'transfer_leg', match: null }, 'its own transfer')
      // Both legs may be the 10 April debit's: the person takes the one proposed.
      const asked = rows.filter((row) => row.resolution === 'needs_confirmation')
      assert.deepEqual(
        asked.map((row) => row.date),
        typed[0] === '09' ? [] : ['2026-04-10']
      )
      const done = await confirm(
        client,
        home.owner,
        batch.id,
        asked.map((row) => ({
          rowId: row.id,
          resolution: 'auto_matched',
          matchTransactionId: row.match.transactionId,
        }))
      )
      done.assertStatus(200)
      assert.isTrue(done.body().data.reconciliation.balanced, 'everyday is what the bank says')
      assert.equal(await transferCount(home.household.id), transfersBefore + 3)
      const after = await elsewhere(home.household.id, home.everyday.id)
      assert.equal(after.cents - before.cents, 3 * cents, 'savings got each transfer once')
      const everyday = await Transaction.query()
        .where('account_id', home.everyday.id)
        .where('amount_cents', -cents)
      assert.lengthOf(everyday, 3)
    })

  test('test_a_credit_whose_debit_matched_a_typed_transfer_is_offered_to_the_other_debit ({label})')
    .with(
      [
        { days: 'debits 14 and 15', first: '15', second: '14' },
        { days: 'debits 16 and 17', first: '17', second: '16' },
      ].flatMap((dates) =>
        ['Bills', 'Rainy day'].map((memo) => ({
          ...dates,
          memo,
          label: `${dates.days}, ${memo === 'Bills' ? 'learned rule' : 'no rule'}`,
        }))
      )
    )
    .run(async ({ client, assert }, { first, second, memo }) => {
      // Two equal transfers, R1 and R2. Savings showed R2's credit first (kept
      // as new); R1 was typed by hand on the 14th. The everyday file brings both.
      const home = await everydayImported(client, assert)
      const cents = 6_400
      const row = (side: 'debit' | 'credit', day: string, reference: string): Movement => ({
        date: `2026-04-${day}`,
        amountCents: side === 'debit' ? -cents : cents,
        type: side === 'debit' ? 'TRANSFER DEBIT' : 'TRANSFER CREDIT',
        details: `ONLINE ${reference} ${memo}`,
        category: 'Internal transfers',
      })
      const [R1, R2] = ['L0000000001', 'L0000000002']
      const before = await elsewhere(home.household.id, home.everyday.id)
      const transfersBefore = await transferCount(home.household.id)

      const savings = new BankHistory(SAVINGS_NUMBER, 30_000, [row('credit', second, R2)])
      const shown = await uploadCsv(
        client,
        home.owner,
        savings.export('2026-04-10', '2026-04-30'),
        { accountId: home.savings.id }
      )
      shown.assertStatus(201)
      const savingsBatch = shown.body().data[0]
      const [credit] = await showRows(client, home.owner, savingsBatch.id)
      const kept = await confirm(client, home.owner, savingsBatch.id, [
        { rowId: credit.id, resolution: 'new' },
      ])
      kept.assertStatus(200)
      const entered = await client
        .post('/api/v1/transfers')
        .json({
          fromAccountId: home.everyday.id,
          toAccountId: home.savings.id,
          date: '2026-04-14',
          amountCents: cents,
        })
        .actingAs(home.owner)
      entered.assertStatus(201)

      const everyday = new BankHistory(EVERYDAY_NUMBER, 100_000, [
        ...EVERYDAY.movements,
        row('debit', second, R2),
        row('debit', first, R1),
      ])
      const upload = await uploadCsv(
        client,
        home.owner,
        everyday.export('2026-04-01', '2026-04-30')
      )
      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const rows = await showRows(client, home.owner, batch.id)
      const asks = rows.find((entry) => entry.date === `2026-04-${first}`)
      const matched = rows.find((entry) => entry.date === `2026-04-${second}`)
      assert.equal(matched.resolution, 'auto_matched')
      assert.equal(asks.resolution, 'needs_confirmation')
      assert.include(asks.reasons, 'transfer_rule_unproven')
      assert.equal(asks.transfer.accountId, home.savings.id)
      const income = await Transaction.query()
        .where('account_id', home.savings.id)
        .where('source', 'import')
        .where('amount_cents', cents)
        .firstOrFail()
      assert.equal(asks.transfer.legTransactionId, income.id, "R2's credit is proposed")

      const untouched = await confirm(client, home.owner, batch.id)
      untouched.assertStatus(422)
      untouched.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })

      // The way out: the person accepts the proposed transfer.
      const done = await confirm(client, home.owner, batch.id, [
        { rowId: asks.id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
      ])
      done.assertStatus(200)
      assert.isTrue(done.body().data.reconciliation.balanced, 'everyday is what the bank says')
      const after = await elsewhere(home.household.id, home.everyday.id)
      assert.equal(after.cents - before.cents, 2 * cents, 'savings got each transfer once')
      assert.equal(await transferCount(home.household.id), transfersBefore + 2)
      await income.refresh()
      assert.equal(income.kind, 'transfer', 'the credit is the second transfer, not an income')
    })

  test('test_a_credit_whose_debit_matched_a_typed_expense_is_offered_to_the_other_debit ({label})')
    .with([
      { label: 'the expense was one of these transfers', wasTransfer: true },
      { label: 'the expense was something else', wasTransfer: false },
    ])
    .run(async ({ client, assert }, { wasTransfer }) => {
      // As above, but what was typed by hand is an expense with the bank's
      // payee. Nothing in the data tells whether that money went to savings.
      const home = await everydayImported(client, assert)
      const cents = 6_400
      const movement = (side: 'debit' | 'credit', day: string, reference: string): Movement => ({
        date: `2026-04-${day}`,
        amountCents: side === 'debit' ? -cents : cents,
        type: side === 'debit' ? 'TRANSFER DEBIT' : 'TRANSFER CREDIT',
        details: `ONLINE ${reference} Bills`,
        category: 'Internal transfers',
      })
      const before = await elsewhere(home.household.id, home.everyday.id)
      const transfersBefore = await transferCount(home.household.id)
      const savings = new BankHistory(SAVINGS_NUMBER, 30_000, [
        movement('credit', '14', 'L0000000002'),
      ])
      const shown = await uploadCsv(
        client,
        home.owner,
        savings.export('2026-04-10', '2026-04-30'),
        { accountId: home.savings.id }
      )
      shown.assertStatus(201)
      const savingsBatch = shown.body().data[0]
      const [credit] = await showRows(client, home.owner, savingsBatch.id)
      const kept = await confirm(client, home.owner, savingsBatch.id, [
        { rowId: credit.id, resolution: 'new' },
      ])
      kept.assertStatus(200)
      const typed = await client
        .post('/api/v1/transactions')
        .json({
          accountId: home.everyday.id,
          kind: 'expense',
          date: '2026-04-14',
          amountCents: cents,
          payee: 'Bills',
        })
        .actingAs(home.owner)
      typed.assertStatus(201)

      const everyday = new BankHistory(EVERYDAY_NUMBER, 100_000, [
        ...EVERYDAY.movements,
        movement('debit', '14', 'L0000000002'),
        movement('debit', '15', 'L0000000001'),
      ])
      const upload = await uploadCsv(
        client,
        home.owner,
        everyday.export('2026-04-01', '2026-04-30')
      )
      upload.assertStatus(201)
      const batch = upload.body().data[0]
      const rows = await showRows(client, home.owner, batch.id)
      const asks = rows.find((entry) => entry.date === '2026-04-15')
      const matched = rows.find((entry) => entry.date === '2026-04-14')
      assert.equal(matched.resolution, 'auto_matched')
      assert.equal(matched.match.transactionId, typed.body().data.id)
      assert.equal(asks.resolution, 'needs_confirmation')
      const untouched = await confirm(client, home.owner, batch.id)
      untouched.assertStatus(422)
      untouched.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })

      const toSavings = { resolution: 'transfer_leg', transferAccountId: home.savings.id }
      const done = await confirm(client, home.owner, batch.id, [
        { rowId: asks.id, ...toSavings },
        // Both debits went to savings: the typed expense is neither row's copy.
        ...(wasTransfer ? [{ rowId: matched.id, ...toSavings }] : []),
      ])
      done.assertStatus(200)
      if (wasTransfer) {
        // The same movement typed as an expense: the person deletes it.
        const deleted = await client
          .delete(`/api/v1/transactions/${typed.body().data.id}`)
          .actingAs(home.owner)
        assert.oneOf(deleted.status(), [200, 204])
      } else {
        assert.isTrue(done.body().data.reconciliation.balanced, 'everyday is what the bank says')
      }
      const own = await Transaction.query()
        .where('account_id', home.everyday.id)
        .where('amount_cents', -cents)
      assert.lengthOf(own, 2, 'everyday holds each debit once')
      const transfers = wasTransfer ? 2 : 1
      const after = await elsewhere(home.household.id, home.everyday.id)
      assert.equal(after.cents - before.cents, transfers * cents, 'savings got each transfer once')
      assert.equal(await transferCount(home.household.id), transfersBefore + transfers)
    })

  test('test_a_proven_leg_in_another_savings_wins_over_a_late_income_in_the_rules_account', async ({
    client,
    assert,
  }) => {
    // `Bills` names the old savings account, which holds an unrelated income
    // of the same amount five days later; the bank's own credit sits in Saver X.
    const home = await everydayImported(client, assert)
    const created = await client
      .post('/api/v1/accounts')
      .json({ name: 'Saver X', kind: 'savings', institution: 'NAB' })
      .actingAs(home.owner)
    created.assertStatus(201)
    const accountId: number = created.body().data.id
    const bills = (amountCents: number): Movement => ({
      date: '2026-04-10',
      amountCents,
      type: amountCents < 0 ? 'TRANSFER DEBIT' : 'TRANSFER CREDIT',
      details: 'ONLINE J0000000001 Bills',
      category: 'Internal transfers',
    })
    const saver = new BankHistory(X_NUMBER, 30_000, [bills(6_400)])
    const credits = await uploadCsv(client, home.owner, saver.export('2026-04-01', '2026-04-30'), {
      accountId,
    })
    credits.assertStatus(201)
    const [creditRow] = await showRows(client, home.owner, credits.body().data[0].id)
    const filed = await confirm(client, home.owner, credits.body().data[0].id, [
      { rowId: creditRow.id, resolution: 'new' },
    ])
    filed.assertStatus(200)
    const entered = await client
      .post('/api/v1/transactions')
      .json({
        kind: 'income',
        accountId: home.savings.id,
        date: '2026-04-15',
        amountCents: 6_400,
        payee: 'Garage sale',
      })
      .actingAs(home.owner)
    entered.assertStatus(201)
    const later = new BankHistory(EVERYDAY_NUMBER, 100_000, [...EVERYDAY.movements, bills(-6_400)])

    const upload = await uploadCsv(client, home.owner, later.export('2026-04-01', '2026-04-30'))

    upload.assertStatus(201)
    const batch = upload.body().data[0]
    const [row] = await showRows(client, home.owner, batch.id)
    assert.include(row, { resolution: 'transfer_leg', needsReview: false })
    assert.equal(row.transfer.accountId, accountId)
    const done = await confirm(client, home.owner, batch.id)
    done.assertStatus(200)
    const income = await Transaction.findOrFail(entered.body().data.id)
    assert.include(income.serialize(), { kind: 'income', transferId: null })
    const saverRows = await Transaction.query().where('account_id', accountId)
    assert.lengthOf(saverRows, 1)
    assert.equal(saverRows[0].kind, 'transfer')
  })

  test('test_a_reference_on_one_side_only_never_turns_a_persons_split_expense_into_a_leg', async ({
    client,
    assert,
  }) => {
    // Savings shows NAB's own memo with no reference; a person filed it as a
    // split expense. The everyday credit of the same amount carries a
    // reference: the bank writes it on both sides of its own transfers, so
    // the savings row is not this credit's other side.
    const home = await everydayImported(client, assert)
    const savingsHistory = new BankHistory(SAVINGS_NUMBER, 30_000, [
      {
        date: '2026-04-10',
        amountCents: -5_000,
        type: 'TRANSFER DEBIT',
        details: 'Linked Acc Trns MORROW AJ',
        category: 'Internal transfers',
      },
    ])
    const savingsUpload = await uploadCsv(
      client,
      home.owner,
      savingsHistory.export('2026-04-01', '2026-04-30'),
      { accountId: home.savings.id }
    )
    savingsUpload.assertStatus(201)
    const savingsBatch = savingsUpload.body().data[0]
    const [savingsRow] = await showRows(client, home.owner, savingsBatch.id)
    const groceries = await categoryBySlug(home.household.id, 'groceries')
    const restaurants = await categoryBySlug(home.household.id, 'restaurants-takeaway')
    const filed = await confirm(client, home.owner, savingsBatch.id, [
      {
        rowId: savingsRow.id,
        resolution: 'new',
        splits: [
          { categoryId: groceries.id, amountCents: 3_000 },
          { categoryId: restaurants.id, amountCents: 2_000 },
        ],
      },
    ])
    filed.assertStatus(200)
    const expense = await Transaction.query()
      .where('account_id', home.savings.id)
      .where('amount_cents', -5_000)
      .where('kind', 'expense')
      .firstOrFail()
    assert.isTrue(expense.isSplit)

    const later = new BankHistory(EVERYDAY_NUMBER, 100_000, [
      ...EVERYDAY.movements,
      {
        date: '2026-04-10',
        amountCents: 5_000,
        type: 'TRANSFER CREDIT',
        details: 'ONLINE E0000000201 Linked Acc Trns MORROW AJ',
        category: 'Internal transfers',
      },
    ])
    const transfersBefore = await transferCount(home.household.id)

    const upload = await uploadCsv(client, home.owner, later.export('2026-04-01', '2026-04-30'))

    upload.assertStatus(201)
    const batch = upload.body().data[0]
    const [row] = await showRows(client, home.owner, batch.id)
    assert.include(row, { resolution: 'needs_confirmation', needsReview: true })
    assert.include(row.reasons, 'transfer_rule_unproven')
    const untouched = await confirm(client, home.owner, batch.id)
    untouched.assertStatus(422)
    untouched.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })
    const done = await confirm(client, home.owner, batch.id, [{ rowId: row.id, resolution: 'new' }])
    done.assertStatus(200)
    assert.equal(await transferCount(home.household.id), transfersBefore)
    const after = await Transaction.findOrFail(expense.id)
    assert.include(after.serialize(), { kind: 'expense', transferId: null, isSplit: true })
    assert.equal(await countOf(TransactionSplit.query().where('transaction_id', expense.id)), 2)
  })

  test('test_a_credit_from_the_banks_savings_asks_even_on_the_households_first_upload', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const history = new BankHistory(EVERYDAY_NUMBER, 100_000, [
      PAYROLL,
      {
        date: '2026-03-07',
        amountCents: 2_222,
        type: 'TRANSFER CREDIT',
        details: 'ONLINE E0000000003 Linked Acc Trns MORROW AJ',
        category: 'Internal transfers',
      },
      // Positive control: money from the Hnry wallet (another institution) files alone.
      {
        date: '2026-03-09',
        amountCents: 120_000,
        type: 'INTER-BANK CREDIT',
        details: 'Hnry - INV-0042 Client Pty',
        category: 'Transfers in',
      },
    ])

    const upload = await uploadCsv(client, home.owner, history.export('2026-02-01', '2026-03-31'))

    upload.assertStatus(201)
    const batch = upload.body().data[0]
    const rows = await showRows(client, home.owner, batch.id)
    const fromSavings = rows.find((row) => row.description.includes('MORROW'))
    assert.include(fromSavings, { resolution: 'needs_confirmation', needsReview: true })
    assert.include(fromSavings.reasons, 'transfer_rule_unproven')
    assert.equal(fromSavings.transfer.accountId, home.savings.id, 'proposed, not decided')
    const fromWallet = rows.find((row) => row.description.startsWith('Hnry'))
    assert.include(fromWallet, { resolution: 'transfer_leg', needsReview: false })
    assert.equal(fromWallet.transfer.accountId, home.hnry.id)
    const savingsBefore = await elsewhere(home.household.id, home.everyday.id)
    const done = await confirm(client, home.owner, batch.id, [
      { rowId: fromSavings.id, resolution: 'ignored' },
    ])
    done.assertStatus(200)
    assert.equal(done.body().data.transfers, 1, 'only the wallet transfer')
    const after = await elsewhere(home.household.id, home.everyday.id)
    assert.equal(after.cents - savingsBefore.cents, -120_000, 'nothing lands in savings')
  })

  test('test_an_everyday_credit_from_the_wallet_still_files_alone_on_later_imports', async ({
    client,
    assert,
  }) => {
    const home = await everydayImported(client, assert)
    const later = new BankHistory(EVERYDAY_NUMBER, 100_000, [
      ...EVERYDAY.movements,
      {
        date: '2026-04-09',
        amountCents: 120_000,
        type: 'INTER-BANK CREDIT',
        details: 'Hnry - INV-0043 Client Pty',
        category: 'Transfers in',
      },
      {
        date: '2026-04-11',
        amountCents: 4_444,
        type: 'TRANSFER CREDIT',
        details: 'ONLINE E0000000104 Linked Acc Trns MORROW AJ',
        category: 'Internal transfers',
      },
    ])

    const upload = await uploadCsv(client, home.owner, later.export('2026-04-01', '2026-04-30'))

    upload.assertStatus(201)
    const rows = await showRows(client, home.owner, upload.body().data[0].id)
    const fromWallet = rows.find((row) => row.description.startsWith('Hnry'))
    assert.include(fromWallet, { resolution: 'transfer_leg', needsReview: false })
    assert.equal(fromWallet.transfer.accountId, home.hnry.id)
    const fromSavings = rows.find((row) => row.description.includes('MORROW'))
    assert.include(fromSavings, { resolution: 'needs_confirmation', needsReview: true })
    assert.equal(fromSavings.transfer.accountId, home.savings.id)
  })
})
