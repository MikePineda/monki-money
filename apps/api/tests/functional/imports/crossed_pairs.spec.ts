import { test } from '@japa/runner'
import Transfer from '#models/transfer'
import ImportRow from '#models/import_row'
import Transaction from '#models/transaction'
import type { ApiClient } from '@japa/api-client'
import drive from '@adonisjs/drive/services/main'
import { nabCsv } from '#tests/helpers/importing'
import { freezeClock } from '#tests/helpers/ledger'
import { BankHistory } from '#tests/helpers/nab_history'
import {
  EVERYDAY_NUMBER,
  SAVINGS_NUMBER,
  countOf,
  nabHousehold,
  uploadCsv,
} from '#tests/helpers/imports'

/**
 * Equal transfers between two accounts of one upload, some typed by hand
 * before. Equal amounts cross easily: the debit of one transfer and the
 * credit of another each match the same typed transfer. Whatever the
 * crossing, each bank row is counted once and nobody is left with a
 * refusal no honest answer gets past.
 */

const TODAY = '2026-05-01T09:00:00+10:00'
const CENTS = 6_400

type Home = Awaited<ReturnType<typeof nabHousehold>>
const SIDES = ['everyday', 'savings'] as const
type Side = (typeof SIDES)[number]
const otherSide = (side: Side): Side => (side === 'everyday' ? 'savings' : 'everyday')
const april = (day: number) => `2026-04-${String(day).padStart(2, '0')}`

/** A real transfer: the day each bank row shows, and the day it was typed (null: never). */
interface RealTransfer {
  reference: string
  memo: string
  debit: number
  credit: number
  typed: number | null
}

/** Types `transfer` by hand; answers its leg in each account. */
async function typeTransfer(client: ApiClient, home: Home, day: number) {
  const entered = await client
    .post('/api/v1/transfers')
    .json({
      fromAccountId: home.everyday.id,
      toAccountId: home.savings.id,
      date: april(day),
      amountCents: CENTS,
    })
    .actingAs(home.owner)
  entered.assertStatus(201)
  const latest = await Transfer.query()
    .where('household_id', home.household.id)
    .orderBy('id', 'desc')
    .firstOrFail()
  const legs = await Transaction.query().where('transfer_id', latest.id)
  const legIn = (side: Side) => legs.find((leg) => leg.accountId === home[side].id)!.id
  return { everyday: legIn('everyday'), savings: legIn('savings') }
}

/** One upload with both accounts' bank rows of `transfers`; the batch of each. */
async function stageBoth(client: ApiClient, home: Home, transfers: readonly RealTransfer[]) {
  const lines = SIDES.flatMap((side) =>
    new BankHistory(
      side === 'everyday' ? EVERYDAY_NUMBER : SAVINGS_NUMBER,
      100_000,
      transfers.map((transfer) => ({
        date: april(side === 'everyday' ? transfer.debit : transfer.credit),
        amountCents: side === 'everyday' ? -CENTS : CENTS,
        type: side === 'everyday' ? 'TRANSFER DEBIT' : 'TRANSFER CREDIT',
        details: `${transfer.reference ? `ONLINE ${transfer.reference} ` : ''}${transfer.memo}`,
        category: 'Internal transfers',
      }))
    ).exportLines('2026-04-01', '2026-04-30')
  )
  const upload = await uploadCsv(client, home.owner, nabCsv(lines))
  upload.assertStatus(201)
  const batches: any[] = upload.body().data
  const batchOf = (side: Side): number =>
    batches.find((batch) => batch.accountId === home[side].id).id
  return { everyday: batchOf('everyday'), savings: batchOf('savings') }
}

function rowOf(home: Home, side: Side, reference: string) {
  return ImportRow.query()
    .where('account_id', home[side].id)
    .whereLike('description_raw', `%${reference}%`)
    .firstOrFail()
}

function confirm(client: ApiClient, home: Home, batchId: number, decisions: object[] = []) {
  return client.post(`/api/v1/imports/${batchId}/confirm`).json({ decisions }).actingAs(home.owner)
}

async function ledger(home: Home) {
  const rows = await Transaction.query().where('household_id', home.household.id)
  const sum = (accountId: number) =>
    rows
      .filter((row) => row.accountId === accountId)
      .reduce((total, row) => total + row.amountCents, 0)
  return {
    everyday: sum(home.everyday.id),
    savings: sum(home.savings.id),
    transfers: await countOf(Transfer.query().where('household_id', home.household.id)),
    notTransfers: rows.filter((row) => row.kind !== 'transfer').length,
  }
}

const rightLedger = (transfers: number) => ({
  everyday: -transfers * CENTS,
  savings: transfers * CENTS,
  transfers,
  notTransfers: 0,
})

/** Deterministic numbers in [0, 1) (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A person's answers to the rows one batch asks about, knowing which typed
 * leg (`typedLeg`) each bank row really is: that leg when the row offers
 * it; "a transfer with the other account" for a row nobody typed; for a
 * typed one whose leg is not offered, another free leg offered (equal
 * amounts: any of them), else a transfer too.
 */
function honestAnswers(
  rows: readonly any[],
  typedLeg: (row: any) => number | null,
  otherAccountId: number
) {
  const taken = new Set<number>(
    rows
      .filter((row) => row.resolution === 'auto_matched')
      .map((row) => row.match.transactionId as number)
  )
  const asked = rows.filter((row) => row.resolution === 'needs_confirmation')
  const typedFirst = [...asked].sort(
    (a, b) => Number(typedLeg(a) === null) - Number(typedLeg(b) === null)
  )
  return typedFirst.map((row) => {
    const own = typedLeg(row)
    const offered: number[] = row.match
      ? [row.match, ...(row.match.alternatives ?? [])].map((match: any) => match.transactionId)
      : []
    const free = offered.filter((id) => !taken.has(id))
    const picked = own === null ? undefined : (free.find((id) => id === own) ?? free[0])
    if (picked === undefined) {
      return { rowId: row.id, resolution: 'transfer_leg', transferAccountId: otherAccountId }
    }
    taken.add(picked)
    return { rowId: row.id, resolution: 'auto_matched', matchTransactionId: picked }
  })
}

test.group('Imports: equal transfers crossed between two accounts of one upload', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_equal_transfers_of_one_upload_always_end_as_the_real_ones', async ({
    client,
    assert,
  }) => {
    // 2 to 4 equal transfers within two weeks, some typed before in any
    // order, either account confirmed first.
    for (let seed = 1; seed <= 60; seed++) {
      const random = seeded(seed)
      const transfers = Array.from({ length: 2 + Math.floor(random() * 3) }, (_, index) => {
        const debit = 5 + Math.floor(random() * 14)
        return {
          reference: `M000000000${index + 1}`,
          memo: random() < 0.5 ? 'Linked Acc Trns MORROW AJ' : 'Monthly saving',
          debit,
          credit: debit + Math.floor(random() * 2),
          typed: random() < 0.6 ? debit - Math.floor(random() * 3) : null,
          typedOrder: random(),
        }
      })
      const first: Side = random() < 0.5 ? 'everyday' : 'savings'
      const where = `seed ${seed}, ${first} first: ${JSON.stringify(transfers)}`
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const typed = new Map<string, Record<Side, number>>()
      for (const transfer of [...transfers].sort((a, b) => a.typedOrder - b.typedOrder)) {
        if (transfer.typed === null) continue
        typed.set(transfer.reference, await typeTransfer(client, home, transfer.typed))
      }
      const batches = await stageBoth(client, home, transfers)

      for (const side of [first, otherSide(first)]) {
        const shown = await client.get(`/api/v1/imports/${batches[side]}`).actingAs(home.owner)
        shown.assertStatus(200)
        const bankRows = await ImportRow.query().where('import_batch_id', batches[side])
        const referenceOf = new Map(
          bankRows.map((row) => [row.id, /M\d{10}/.exec(row.descriptionRaw)![0]])
        )
        const open = shown.body().data.rows.filter((row: any) => row.confirmedAt === null)
        const answers = honestAnswers(
          open,
          (row) => typed.get(referenceOf.get(row.id)!)?.[side] ?? null,
          home[otherSide(side)].id
        )
        // A batch whose every row the other one already took has nothing left to say.
        const done = await confirm(client, home, batches[side], answers)
        assert.equal(done.status(), 200, `${where} ${side}: ${JSON.stringify(done.body())}`)
        assert.isTrue(done.body().data.reconciliation.balanced, `${where} ${side}`)
      }
      assert.deepEqual(await ledger(home), rightLedger(transfers.length), where)
    }
  }).timeout(120_000)

  const A: RealTransfer = {
    reference: 'N0000000001',
    memo: 'Monthly saving',
    debit: 10,
    credit: 10,
    typed: 10,
  }
  const B: RealTransfer = { ...A, reference: 'N0000000002', debit: 16, credit: 16, typed: null }

  test('test_a_debit_whose_credit_matched_a_typed_transfer_is_that_transfers_debit ({$self})')
    .with([...SIDES])
    .run(async ({ client, assert }, first) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const legs = await typeTransfer(client, home, 10)
      const batches = await stageBoth(client, home, [A])
      const second = otherSide(first)
      const matched = await rowOf(home, first, A.reference)
      const row = await rowOf(home, second, A.reference)
      const one = await confirm(client, home, batches[first], [
        { rowId: matched.id, resolution: 'auto_matched', matchTransactionId: legs[first] },
      ])
      one.assertStatus(200)

      const two = await confirm(client, home, batches[second], [
        { rowId: row.id, resolution: 'transfer_leg', transferAccountId: home[first].id },
      ])

      two.assertStatus(200)
      two.assertBodyContains({ data: { matched: 1, transfers: 0 } })
      await row.refresh()
      assert.equal(row.transactionId, legs[second], 'linked to the typed leg')
      assert.equal(row.resolution, 'auto_matched')
      assert.deepEqual(await ledger(home), rightLedger(1))
    })

  test('test_a_debit_turned_down_for_a_typed_transfer_its_credit_matched_is_linked_to_it', async ({
    client,
    assert,
  }) => {
    // No references. The person says the debit is another transfer than the
    // typed one, whose savings side the credit already took. Nothing proves
    // which debit the typed one is: the ledger keeps one transfer per pair
    // of bank rows, and the next export brings the other pair.
    const unreferenced = (debit: number, credit: number): RealTransfer => ({
      ...A,
      reference: '',
      debit,
      credit,
    })
    const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
    const legs = await typeTransfer(client, home, 10)
    const batches = await stageBoth(client, home, [unreferenced(10, 11)])
    const debit = await ImportRow.query().where('import_batch_id', batches.everyday).firstOrFail()
    const credit = await ImportRow.query().where('import_batch_id', batches.savings).firstOrFail()
    assert.equal(debit.matchTransactionId, legs.everyday, 'the typed transfer is proposed')
    assert.equal(credit.matchTransactionId, legs.savings)

    const one = await confirm(client, home, batches.everyday, [
      { rowId: debit.id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
    ])
    one.assertStatus(200)
    const two = await confirm(client, home, batches.savings)
    two.assertStatus(200)

    await debit.refresh()
    assert.equal(debit.transactionId, legs.everyday)
    assert.deepEqual(await ledger(home), rightLedger(1))

    const next = await stageBoth(client, home, [unreferenced(10, 11), unreferenced(12, 13)])
    for (const side of SIDES) {
      const rows = await ImportRow.query()
        .where('import_batch_id', next[side])
        .where('resolution', 'needs_confirmation')
      const done = await confirm(
        client,
        home,
        next[side],
        rows.map((row) => ({
          rowId: row.id,
          resolution: 'transfer_leg',
          transferAccountId: home[otherSide(side)].id,
        }))
      )
      done.assertStatus(200)
      assert.isTrue(done.body().data.reconciliation.balanced, side)
    }
    assert.deepEqual(await ledger(home), rightLedger(2))
  })

  /** A's debit and B's credit are matched to the typed transfer: B's debit and A's credit are left. */
  async function crossed(client: ApiClient) {
    const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
    const legs = await typeTransfer(client, home, 10)
    const batches = await stageBoth(client, home, [A, B])
    const rows = {
      debitA: await rowOf(home, 'everyday', A.reference),
      debitB: await rowOf(home, 'everyday', B.reference),
      creditA: await rowOf(home, 'savings', A.reference),
      creditB: await rowOf(home, 'savings', B.reference),
    }
    const match = (row: ImportRow, matchTransactionId: number) => ({
      rowId: row.id,
      resolution: 'auto_matched',
      matchTransactionId,
    })
    const transferTo = (row: ImportRow, accountId: number) => ({
      rowId: row.id,
      resolution: 'transfer_leg',
      transferAccountId: accountId,
    })
    const answers = {
      everyday: [match(rows.debitA, legs.everyday), transferTo(rows.debitB, home.savings.id)],
      // A's credit lets go of the typed leg before B's takes it.
      savings: [transferTo(rows.creditA, home.everyday.id), match(rows.creditB, legs.savings)],
    }
    const decide = async (side: Side) => {
      const decided = await client
        .patch(`/api/v1/imports/${batches[side]}/rows`)
        .json({ changes: answers[side] })
        .actingAs(home.owner)
      decided.assertStatus(200)
    }
    return { home, batches, rows, decide }
  }

  test('test_what_two_crossed_pairs_leave_over_is_one_transfer ({$self} first)')
    .with([...SIDES])
    .run(async ({ client, assert }, first) => {
      const { home, batches, rows, decide } = await crossed(client)
      await decide('everyday')
      await decide('savings')

      for (const side of [first, otherSide(first)]) {
        const done = await confirm(client, home, batches[side])
        done.assertStatus(200)
        assert.isTrue(done.body().data.reconciliation.balanced, side)
      }

      assert.deepEqual(await ledger(home), rightLedger(2))
      for (const row of Object.values(rows)) await row.refresh()
      const transferOf = async (row: ImportRow) => {
        const leg = await Transaction.findOrFail(row.transactionId)
        return leg.transferId
      }
      assert.equal(await transferOf(rows.debitA), await transferOf(rows.creditB))
      assert.equal(await transferOf(rows.debitB), await transferOf(rows.creditA))
    })

  test('test_a_crossed_transfer_is_refused_when_the_row_left_over_is_something_else ({label})')
    .with([
      { label: 'an income, confirmed', third: false, confirmed: true },
      { label: 'an income, only decided', third: false, confirmed: false },
      { label: 'a transfer with a third account, confirmed', third: true, confirmed: true },
      { label: 'a transfer with a third account, only decided', third: true, confirmed: false },
    ])
    .run(async ({ client, assert }, cell) => {
      const { home, batches, rows, decide } = await crossed(client)
      await decide('everyday')
      await decide('savings')
      const somethingElse = await client
        .patch(`/api/v1/imports/${batches.savings}/rows/${rows.creditA.id}`)
        .json(
          cell.third
            ? { resolution: 'transfer_leg', transferAccountId: home.hnry.id }
            : { resolution: 'new' }
        )
        .actingAs(home.owner)
      somethingElse.assertStatus(200)
      if (cell.confirmed) {
        const filed = await confirm(client, home, batches.savings)
        filed.assertStatus(200)
      }
      const before = await ledger(home)

      const refused = await confirm(client, home, batches.everyday)

      refused.assertStatus(422)
      refused.assertBodyContains({
        code: 'E_IMPORT_TRANSFER_CLAIMED',
        rowId: rows.debitB.id,
        otherAccountId: home.savings.id,
        otherRow: rows.creditA.rowIndex + 1,
      })
      assert.deepEqual(await ledger(home), before, 'nothing is applied')
      // The way out: say what the debit is, or make the credit the transfer again.
      if (cell.confirmed) {
        const done = await confirm(client, home, batches.everyday, [
          { rowId: rows.debitB.id, resolution: 'new' },
        ])
        done.assertStatus(200)
        assert.include(await ledger(home), { everyday: -2 * CENTS, savings: 2 * CENTS })
      } else {
        const back = await client
          .patch(`/api/v1/imports/${batches.savings}/rows/${rows.creditA.id}`)
          .json({
            resolution: 'transfer_leg',
            transferAccountId: home.everyday.id,
          })
          .actingAs(home.owner)
        back.assertStatus(200)
        for (const side of SIDES) {
          const done = await confirm(client, home, batches[side])
          done.assertStatus(200)
        }
        assert.deepEqual(await ledger(home), rightLedger(2))
      }
    })
})
