import { test } from '@japa/runner'
import type User from '#models/user'
import Account from '#models/account'
import Transfer from '#models/transfer'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import type { ApiClient } from '@japa/api-client'
import drive from '@adonisjs/drive/services/main'
import { freezeClock } from '#tests/helpers/ledger'
import { BankHistory, type Movement } from '#tests/helpers/nab_history'
import { EVERYDAY_NUMBER, countOf, nabHousehold, uploadCsv } from '#tests/helpers/imports'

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
})
