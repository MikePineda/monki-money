import { test } from '@japa/runner'
import type User from '#models/user'
import Transfer from '#models/transfer'
import ImportRow from '#models/import_row'
import Transaction from '#models/transaction'
import type { ApiClient } from '@japa/api-client'
import drive from '@adonisjs/drive/services/main'
import { nabCsv } from '#tests/helpers/importing'
import { freezeClock } from '#tests/helpers/ledger'
import {
  EVERYDAY_NUMBER,
  SAVINGS_NUMBER,
  countOf,
  nabHousehold,
  nabLine,
  uploadCsv,
} from '#tests/helpers/imports'

/**
 * Both sides of a transfer in one upload, each in its own batch: whatever a
 * person decides and whichever batch is confirmed first, every account ends
 * with what its bank says, or the confirm is refused naming the bank row
 * that blocks it, and the person can always go on from there.
 */

const TODAY = '2026-10-15T09:00:00+10:00'
const CENTS = 25_000

type Home = Awaited<ReturnType<typeof nabHousehold>>
type Side = 'everyday' | 'savings'
const SIDES = ['everyday', 'savings'] as const
const otherSide = (side: Side): Side => (side === 'everyday' ? 'savings' : 'everyday')

/** One internal transfer line: a debit of the everyday account or a credit of savings. */
function leg(side: Side, day: string, details: string) {
  return nabLine({
    date: `${day} Oct 26`,
    amount: side === 'everyday' ? '-250.00' : '250.00',
    account: side === 'everyday' ? EVERYDAY_NUMBER : SAVINGS_NUMBER,
    type: side === 'everyday' ? 'TRANSFER DEBIT' : 'TRANSFER CREDIT',
    details,
    category: 'Internal transfers',
  })
}

async function stage(client: ApiClient, home: Home, lines: string[], user: User = home.owner) {
  const upload = await uploadCsv(client, user, nabCsv(lines))
  upload.assertStatus(201)
  const batches: any[] = upload.body().data
  const batchOf = (side: Side): number =>
    batches.find((batch) => batch.accountId === home[side].id)?.id
  return { everyday: batchOf('everyday'), savings: batchOf('savings') }
}

/** The staged row of one account whose bank text starts with `details`. */
function rowOf(home: Home, side: Side, details: string) {
  return ImportRow.query()
    .where('account_id', home[side].id)
    .whereLike('description_raw', `${details}%`)
    .orderBy('id', 'desc')
    .firstOrFail()
}

function confirm(client: ApiClient, user: User, batchId: number, decisions: object[] = []) {
  return client.post(`/api/v1/imports/${batchId}/confirm`).json({ decisions }).actingAs(user)
}

async function decide(client: ApiClient, home: Home, row: ImportRow, decision: object) {
  const decided = await client
    .patch(`/api/v1/imports/${row.importBatchId}/rows/${row.id}`)
    .json(decision)
    .actingAs(home.owner)
  decided.assertStatus(200)
}

async function ledger(home: Home) {
  const sum = async (accountId: number) => {
    const rows = await Transaction.query().where('account_id', accountId)
    return rows.reduce((total, row) => total + row.amountCents, 0)
  }
  return {
    everyday: await sum(home.everyday.id),
    savings: await sum(home.savings.id),
    transfers: await countOf(Transfer.query().where('household_id', home.household.id)),
  }
}

test.group('Imports: both sides of a transfer in one upload', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  /**
   * Two equal debits and one credit, no reference. The first debit of the
   * file takes the credit at staging, while the credit points at the second
   * one (closest day): nobody points back, so a person decides all three.
   */
  test('test_two_equal_debits_and_one_credit_make_one_transfer ({label})')
    .with([
      { label: 'everyday first, oldest first', first: 'everyday', day: '01' },
      { label: 'everyday first, newest first', first: 'everyday', day: '03' },
      { label: 'savings first, oldest first', first: 'savings', day: '01' },
      { label: 'savings first, newest first', first: 'savings', day: '03' },
    ] as const)
    .run(async ({ client, assert }, cell) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const batches = await stage(client, home, [
        leg('everyday', cell.day, 'Holiday fund'),
        leg('everyday', '02', 'Rent top up'),
        leg('savings', '02', 'From everyday'),
      ])
      const moved = await rowOf(home, 'everyday', 'Holiday fund')
      const spent = await rowOf(home, 'everyday', 'Rent top up')
      const credit = await rowOf(home, 'savings', 'From everyday')
      assert.equal(moved.transferLegHash, credit.externalHash, 'the first debit names the credit')
      assert.equal(credit.transferLegHash, spent.externalHash, 'the credit names the second one')
      for (const row of [moved, spent, credit]) assert.equal(row.resolution, 'needs_confirmation')

      const toSavings = { resolution: 'transfer_leg', transferAccountId: home.savings.id }
      const toEveryday = { resolution: 'transfer_leg', transferAccountId: home.everyday.id }
      await decide(client, home, moved, toSavings)
      await decide(client, home, spent, { resolution: 'new' })
      if (cell.first === 'savings') await decide(client, home, credit, toEveryday)

      const first = await confirm(client, home.owner, batches[cell.first])
      first.assertStatus(200)
      await credit.refresh()
      if (credit.confirmedAt === null) await decide(client, home, credit, toEveryday)
      const second = await confirm(client, home.owner, batches[otherSide(cell.first)])
      second.assertStatus(200)

      assert.deepEqual(await ledger(home), {
        everyday: -2 * CENTS,
        savings: CENTS,
        transfers: 1,
      })
      // Everyday first, the credit still asked until its own batch answered
      // (a confirm never answers the other batch): it is linked only now.
      await moved.refresh()
      await credit.refresh()
      const legs = await Transaction.query().where('kind', 'transfer')
      assert.sameMembers(
        legs.map((row) => row.id),
        [moved.transactionId!, credit.transactionId!],
        'the debit the person chose and the credit'
      )
    })

  /**
   * It used to take the debit it names, silently. Only dates say which of
   * the two debits it is, so both keep asking and the person's answer
   * decides; the other one is spending, and its `new` is not refused even
   * when it is applied before the debit that takes the leg.
   */
  test('test_a_credit_confirmed_first_leaves_both_debits_asking ({$self} is the transfer)')
    .with(['Holiday fund', 'Rent top up'])
    .run(async ({ client, assert }, chosen) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const batches = await stage(client, home, [
        leg('everyday', '01', 'Holiday fund'),
        leg('everyday', '02', 'Rent top up'),
        leg('savings', '02', 'From everyday'),
      ])
      const credit = await rowOf(home, 'savings', 'From everyday')
      const done = await confirm(client, home.owner, batches.savings, [
        { rowId: credit.id, resolution: 'transfer_leg', transferAccountId: home.everyday.id },
      ])
      done.assertStatus(200)
      const debits = [
        await rowOf(home, 'everyday', 'Holiday fund'),
        await rowOf(home, 'everyday', 'Rent top up'),
      ]
      for (const debit of debits) {
        assert.equal(debit.resolution, 'needs_confirmation')
        assert.isNull(debit.transactionId)
      }
      const rest = await confirm(
        client,
        home.owner,
        batches.everyday,
        debits.map((debit) =>
          debit.descriptionRaw.startsWith(chosen)
            ? {
                rowId: debit.id,
                resolution: 'transfer_leg',
                transferAccountId: home.savings.id,
              }
            : { rowId: debit.id, resolution: 'new' }
        )
      )
      rest.assertStatus(200)
      rest.assertBodyContains({ data: { created: 1, matched: 1, transfers: 0 } })
      assert.deepEqual(await ledger(home), {
        everyday: -2 * CENTS,
        savings: CENTS,
        transfers: 1,
      })
    })

  /**
   * The same reference on both sides. One is filed as something else, and
   * the other batch is confirmed untouched: its transfer would add a leg
   * beside that bank row. Refused before or after that row reached the
   * ledger, naming both rows, and every way out works.
   */
  const REFERENCE = 'ONLINE C1000000010'
  const WAYS_OUT = ['new', 'ignored', 'another_account', 'reset', 'cancel'] as const
  const CLAIMED = (['everyday', 'savings'] as const).flatMap((first) =>
    (['new', 'third_account'] as const).flatMap((filedAs) =>
      (['confirmed', 'only_decided'] as const).flatMap((state) =>
        WAYS_OUT.map((wayOut) => ({
          label: `${first} ${filedAs} ${state} / ${wayOut}`,
          first,
          filedAs,
          state,
          wayOut,
        }))
      )
    )
  )

  test('test_a_transfer_beside_a_bank_row_filed_as_something_else_is_refused ({label})')
    .with(CLAIMED)
    .run(async ({ client, assert }, cell) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const second = otherSide(cell.first)
      const lines = [
        leg('everyday', '01', `${REFERENCE} Monthly saving`),
        leg('savings', '02', `${REFERENCE} Monthly saving`),
      ]
      const batches = await stage(client, home, lines)
      const filed = await rowOf(home, cell.first, REFERENCE)
      const refused = await rowOf(home, second, REFERENCE)
      assert.equal(refused.resolution, 'transfer_leg', 'the reference proves the pair')
      await decide(
        client,
        home,
        filed,
        cell.filedAs === 'new'
          ? { resolution: 'new' }
          : { resolution: 'transfer_leg', transferAccountId: home.hnry.id }
      )
      if (cell.state === 'confirmed') {
        const done = await confirm(client, home.owner, batches[cell.first])
        done.assertStatus(200)
      }
      const before = await ledger(home)

      const untouched = await confirm(client, home.owner, batches[second])

      untouched.assertStatus(422)
      untouched.assertBodyContains({
        code: 'E_IMPORT_TRANSFER_CLAIMED',
        rowId: refused.id,
        row: refused.rowIndex + 1,
        date: refused.date,
        amountCents: refused.amountCents,
        otherAccountId: home[cell.first].id,
        otherAccount: home[cell.first].name,
        otherRow: filed.rowIndex + 1,
        otherDate: filed.date,
        isPrivate: false,
      })
      assert.include(untouched.body().message, home[cell.first].name)
      assert.deepEqual(await ledger(home), before, 'nothing is applied')

      // The bank's amount of each account, the filed one once it is confirmed.
      const own = { everyday: -CENTS, savings: CENTS }
      const expected = { everyday: 0, savings: 0, [cell.first]: own[cell.first] }
      if (cell.wayOut === 'cancel') {
        const cancelled = await client
          .post(`/api/v1/imports/${batches[second]}/cancel`)
          .actingAs(home.owner)
        cancelled.assertStatus(200)
      } else {
        if (cell.wayOut === 'reset') {
          // Back to the proposal, still refused; then another decision.
          await decide(client, home, refused, { resolution: 'new' })
          await decide(client, home, refused, { reset: true })
          const again = await confirm(client, home.owner, batches[second])
          again.assertStatus(422)
        }
        const decision =
          cell.wayOut === 'another_account'
            ? { resolution: 'transfer_leg', transferAccountId: home.hnry.id }
            : { resolution: cell.wayOut === 'ignored' ? 'ignored' : 'new' }
        const done = await confirm(client, home.owner, batches[second], [
          { rowId: refused.id, ...decision },
        ])
        done.assertStatus(200)
        if (cell.wayOut !== 'ignored') expected[second] = own[second]
      }
      if (cell.state === 'only_decided') {
        const done = await confirm(client, home.owner, batches[cell.first])
        done.assertStatus(200)
      }
      const after = await ledger(home)
      assert.include(after, expected)
      const toThird = Number(cell.filedAs !== 'new') + Number(cell.wayOut === 'another_account')
      assert.equal(after.transfers, toThird)
    })

  /** A transfer typed by hand in the app. */
  async function typeTransfer(
    client: ApiClient,
    home: Home,
    from: number,
    to: number,
    day: string
  ) {
    const typed = await client
      .post('/api/v1/transfers')
      .json({
        fromAccountId: from,
        toAccountId: to,
        date: `2026-10-${day}`,
        amountCents: CENTS,
      })
      .actingAs(home.owner)
    typed.assertStatus(201)
  }

  /** Stages a later savings export and confirms it, taking the leg it proposes when it asks. */
  async function nextSavingsExport(client: ApiClient, home: Home, lines: string[]) {
    const { savings } = await stage(client, home, lines)
    const rows = await ImportRow.query()
      .where('import_batch_id', savings)
      .where('resolution', 'needs_confirmation')
    const done = await confirm(
      client,
      home.owner,
      savings,
      rows.map((row) => ({
        rowId: row.id,
        resolution: 'auto_matched',
        matchTransactionId: row.matchTransactionId,
      }))
    )
    done.assertStatus(200)
  }

  /**
   * The savings credit really came from a third account (the wallet), and
   * the debit's own credit is not in the export yet. Without a reference
   * only the dates tie the two rows: the person said what each one is.
   */
  const THIRD = SIDES.flatMap((first) =>
    (['typed', 'chosen'] as const).flatMap((filed) =>
      (['', 'ONLINE C1000000011 '] as const).map((reference) => ({
        label: `${first} first, ${filed}, ${reference ? 'same reference' : 'no reference'}`,
        first,
        filed,
        reference,
      }))
    )
  )

  test('test_a_credit_from_a_third_account_blocks_the_debit_only_with_the_same_reference ({label})')
    .with(THIRD)
    .run(async ({ client, assert }, { first, filed, reference }) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      if (filed === 'typed') {
        await typeTransfer(client, home, home.hnry.id, home.savings.id, '02')
      }
      const creditLine = leg('savings', '02', `${reference}Top up`)
      const batches = await stage(client, home, [
        leg('everyday', '01', `${reference}Monthly saving`),
        creditLine,
      ])
      const debit = await rowOf(home, 'everyday', `${reference}Monthly saving`)
      const credit = await rowOf(home, 'savings', `${reference}Top up`)
      assert.isTrue(
        debit.transferLegHash === credit.externalHash ||
          credit.transferLegHash === debit.externalHash,
        'staging ties the two rows'
      )
      if (filed === 'typed') {
        assert.equal(credit.resolution, 'auto_matched', "the wallet's typed transfer")
      } else {
        await decide(client, home, credit, {
          resolution: 'transfer_leg',
          transferAccountId: home.hnry.id,
        })
      }
      await decide(client, home, debit, {
        resolution: 'transfer_leg',
        transferAccountId: home.savings.id,
      })

      if (reference) {
        if (first === 'savings') {
          const done = await confirm(client, home.owner, batches.savings)
          done.assertStatus(200)
        }
        const refused = await confirm(client, home.owner, batches.everyday)
        refused.assertStatus(422)
        refused.assertBodyContains({ code: 'E_IMPORT_TRANSFER_CLAIMED', rowId: debit.id })
        return
      }
      for (const side of [first, otherSide(first)]) {
        const done = await confirm(client, home.owner, batches[side])
        done.assertStatus(200)
      }
      const right = { everyday: -CENTS, savings: 2 * CENTS, transfers: 2 }
      assert.deepEqual(await ledger(home), right)

      await nextSavingsExport(client, home, [leg('savings', '03', 'Monthly saving'), creditLine])
      assert.deepEqual(await ledger(home), right, "the debit's own credit is its leg's bank row")
    })

  /**
   * As above, but the credit was filed as new (an income). The debit's
   * transfer stays refused: if both rows are one movement it would count
   * twice. If they are not, the person ignores the debit and types that
   * transfer in the app; the next exports then find everything in place.
   */
  const IGNORED = SIDES.flatMap((first) =>
    (['03', '08'] as const).map((day) => ({
      label: `${first} first, its credit shows on the ${day}`,
      first,
      day,
    }))
  )

  test('test_a_debit_refused_for_an_income_ends_right_ignored_and_typed_by_hand ({label})')
    .with(IGNORED)
    .run(async ({ client, assert }, { first, day }) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const debitLine = leg('everyday', '01', 'Monthly saving')
      const creditLine = leg('savings', '02', 'Top up')
      const batches = await stage(client, home, [debitLine, creditLine])
      const debit = await rowOf(home, 'everyday', 'Monthly saving')
      const credit = await rowOf(home, 'savings', 'Top up')
      await decide(client, home, credit, { resolution: 'new' })
      if (first === 'savings') {
        const income = await confirm(client, home.owner, batches.savings)
        income.assertStatus(200)
      }
      const refused = await confirm(client, home.owner, batches.everyday, [
        { rowId: debit.id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
      ])
      refused.assertStatus(422)
      refused.assertBodyContains({ code: 'E_IMPORT_TRANSFER_CLAIMED', rowId: debit.id })
      assert.include(
        refused.body().message,
        'If they are not the same, ignore this one and add it by hand.'
      )

      const ignored = await confirm(client, home.owner, batches.everyday, [
        { rowId: debit.id, resolution: 'ignored' },
      ])
      ignored.assertStatus(200)
      await typeTransfer(client, home, home.everyday.id, home.savings.id, '01')
      if (first === 'everyday') {
        const income = await confirm(client, home.owner, batches.savings)
        income.assertStatus(200)
      }
      const right = { everyday: -CENTS, savings: 2 * CENTS, transfers: 1 }
      assert.deepEqual(await ledger(home), right)

      await nextSavingsExport(client, home, [leg('savings', day, 'Monthly saving'), creditLine])
      assert.deepEqual(await ledger(home), right, 'the late credit is the typed leg')
      const late = await rowOf(home, 'savings', 'Monthly saving')
      const typedLeg = await Transaction.query()
        .where('account_id', home.savings.id)
        .where('kind', 'transfer')
        .firstOrFail()
      assert.equal(late.transactionId, typedLeg.id)
      const again = await stage(client, home, [debitLine])
      const repeated = await rowOf(home, 'everyday', 'Monthly saving')
      assert.equal(repeated.resolution, 'duplicate')
      assert.isDefined(again.everyday)
      assert.deepEqual(await ledger(home), right, 'the ignored debit never comes back')
    })

  const toOther = (home: Home, row: ImportRow, side: Side) => ({
    rowId: row.id,
    resolution: 'transfer_leg',
    transferAccountId: home[otherSide(side)].id,
  })

  /** The two rows of a pair only their dates tie, staged; nobody answered yet. */
  async function datePair(client: ApiClient, home: Home) {
    const lines = {
      everyday: leg('everyday', '01', 'Monthly saving'),
      savings: leg('savings', '02', 'Top up'),
    }
    const batches = await stage(client, home, [lines.everyday, lines.savings])
    const rows = {
      everyday: await rowOf(home, 'everyday', 'Monthly saving'),
      savings: await rowOf(home, 'savings', 'Top up'),
    }
    return { batches, rows, lines }
  }

  test('test_confirming_one_account_never_answers_what_the_other_still_asks ({$self} first)')
    .with([...SIDES])
    .run(async ({ client, assert }, first) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const { batches, rows } = await datePair(client, home)
      const second = otherSide(first)

      const one = await confirm(client, home.owner, batches[first], [
        toOther(home, rows[first], first),
      ])
      one.assertStatus(200)

      await rows[second].refresh()
      assert.equal(rows[second].resolution, 'needs_confirmation', 'it keeps asking')
      assert.isNull(rows[second].transactionId)
      const untouched = await confirm(client, home.owner, batches[second])
      untouched.assertStatus(422)
      untouched.assertBodyContains({ code: 'E_IMPORT_ROWS_UNDECIDED' })
      // The same transfer: its bank row takes the leg the first confirm made.
      const two = await confirm(client, home.owner, batches[second], [
        toOther(home, rows[second], second),
      ])
      two.assertStatus(200)
      two.assertBodyContains({ data: { matched: 1, transfers: 0 } })
      assert.deepEqual(await ledger(home), { everyday: -CENTS, savings: CENTS, transfers: 1 })
    })

  test('test_a_wallet_credit_still_asked_is_never_taken_by_an_equal_debit ({$self} first)')
    .with([...SIDES])
    .run(async ({ client, assert }, first) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const { batches, rows } = await datePair(client, home)
      const answers = {
        everyday: toOther(home, rows.everyday, 'everyday'),
        savings: { ...toOther(home, rows.savings, 'savings'), transferAccountId: home.hnry.id },
      }
      for (const side of [first, otherSide(first)]) {
        const done = await confirm(client, home.owner, batches[side], [answers[side]])
        done.assertStatus(200)
      }
      assert.deepEqual(await ledger(home), { everyday: -CENTS, savings: 2 * CENTS, transfers: 2 })
    })

  /**
   * One side is filed as a transfer, so the other account already holds its
   * leg; then that account's own bank row is called new. If they are one
   * movement it would count twice; nothing tells, so it is refused, and
   * the message's ways out end right whichever is true.
   */
  const CALLED_NEW = SIDES.flatMap((first) =>
    (['the same movement', "someone else's"] as const).map((truth) => ({
      label: `${first} first, ${truth}`,
      first,
      same: truth === 'the same movement',
    }))
  )

  test('test_a_row_called_new_beside_its_own_transfer_leg_is_refused ({label})')
    .with(CALLED_NEW)
    .run(async ({ client, assert }, { first, same }) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const { batches, rows, lines } = await datePair(client, home)
      const second = otherSide(first)
      const signed = { everyday: -CENTS, savings: CENTS }
      const one = await confirm(client, home.owner, batches[first], [
        toOther(home, rows[first], first),
      ])
      one.assertStatus(200)

      const refused = await confirm(client, home.owner, batches[second], [
        { rowId: rows[second].id, resolution: 'new' },
      ])

      refused.assertStatus(422)
      refused.assertBodyContains({
        code: 'E_IMPORT_TRANSFER_CLAIMED',
        rowId: rows[second].id,
        otherAccountId: home[first].id,
        otherRow: rows[first].rowIndex + 1,
      })
      const ignored = await confirm(client, home.owner, batches[second], [
        { rowId: rows[second].id, resolution: 'ignored' },
      ])
      ignored.assertStatus(200)
      const right = { everyday: -CENTS, savings: CENTS, transfers: 1 }
      if (same) {
        assert.include(
          refused.body().message,
          'If that money is already in both accounts, ignore this one.'
        )
        assert.deepEqual(await ledger(home), right)
        return
      }
      assert.include(
        refused.body().message,
        'If they are not the same, ignore this one and add it by hand.'
      )
      const typed = await client
        .post('/api/v1/transactions')
        .json({
          accountId: home[second].id,
          kind: second === 'savings' ? 'income' : 'expense',
          date: rows[second].date,
          amountCents: CENTS,
          payee: 'Corner stall',
        })
        .actingAs(home.owner)
      typed.assertStatus(201)
      right[second] += signed[second]
      assert.deepEqual(await ledger(home), right)

      // The transfer's own bank row shows up later and takes its leg.
      const late = await stage(client, home, [leg(second, '03', 'Late side'), lines[second]])
      const lateRow = await rowOf(home, second, 'Late side')
      const waiting = await Transaction.query()
        .where('account_id', home[second].id)
        .where('kind', 'transfer')
        .firstOrFail()
      assert.equal(lateRow.matchTransactionId, waiting.id, 'its leg is offered')
      const done = await confirm(client, home.owner, late[second], [
        { rowId: lateRow.id, resolution: 'auto_matched', matchTransactionId: waiting.id },
      ])
      done.assertStatus(200)
      assert.deepEqual(await ledger(home), right)
      assert.equal(done.body().data.status, 'completed')
    })

  /**
   * Two debits and a credit; the bank's dates tie the credit to the debit
   * the person calls spending, not to the one that was the transfer. The
   * refusal comes to whichever of the tied two is confirmed last.
   */
  test('test_the_credit_of_a_debit_it_is_not_tied_to_ends_right ({$self} first)')
    .with([...SIDES])
    .run(async ({ client, assert }, first) => {
      const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
      const batches = await stage(client, home, [
        leg('everyday', '02', 'Rent top up'),
        leg('everyday', '01', 'Holiday fund'),
        leg('savings', '02', 'From everyday'),
      ])
      const moved = await rowOf(home, 'everyday', 'Holiday fund')
      const spent = await rowOf(home, 'everyday', 'Rent top up')
      const credit = await rowOf(home, 'savings', 'From everyday')
      assert.equal(credit.transferLegHash, spent.externalHash)
      const right = { everyday: -2 * CENTS, savings: CENTS, transfers: 1 }
      const ignored = (row: ImportRow) => ({ rowId: row.id, resolution: 'ignored' })

      if (first === 'everyday') {
        const one = await confirm(client, home.owner, batches.everyday, [
          { rowId: spent.id, resolution: 'new' },
          toOther(home, moved, 'everyday'),
        ])
        one.assertStatus(200)
        const refused = await confirm(client, home.owner, batches.savings, [
          toOther(home, credit, 'savings'),
        ])
        refused.assertStatus(422)
        refused.assertBodyContains({ code: 'E_IMPORT_TRANSFER_CLAIMED', rowId: credit.id })
        // The transfer of `moved` already put that money in both accounts.
        const done = await confirm(client, home.owner, batches.savings, [ignored(credit)])
        done.assertStatus(200)
        assert.deepEqual(await ledger(home), right)
        return
      }
      const one = await confirm(client, home.owner, batches.savings, [
        toOther(home, credit, 'savings'),
      ])
      one.assertStatus(200)
      const refused = await confirm(client, home.owner, batches.everyday, [
        { rowId: spent.id, resolution: 'new' },
        ignored(moved),
      ])
      refused.assertStatus(422)
      refused.assertBodyContains({ code: 'E_IMPORT_TRANSFER_CLAIMED', rowId: spent.id })
      // `moved` is in both accounts already; `spent` is another movement, typed by hand.
      const done = await confirm(client, home.owner, batches.everyday, [
        ignored(spent),
        ignored(moved),
      ])
      done.assertStatus(200)
      const typed = await client
        .post('/api/v1/transactions')
        .json({
          accountId: home.everyday.id,
          kind: 'expense',
          date: spent.date,
          amountCents: CENTS,
          payee: 'Corner stall',
        })
        .actingAs(home.owner)
      typed.assertStatus(201)
      assert.deepEqual(await ledger(home), right)
    })

  test('test_a_debit_refused_with_its_transfer_already_typed_ends_right_just_ignored', async ({
    client,
    assert,
  }) => {
    // Same reference. The transfer is typed, and so is an equal one from the
    // wallet, which the credit matched: the money is already in both accounts.
    const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
    await typeTransfer(client, home, home.everyday.id, home.savings.id, '01')
    await typeTransfer(client, home, home.hnry.id, home.savings.id, '02')
    const batches = await stage(client, home, [
      leg('everyday', '01', `${REFERENCE} Monthly saving`),
      leg('savings', '02', `${REFERENCE} Monthly saving`),
    ])
    const debit = await rowOf(home, 'everyday', REFERENCE)
    const credit = await rowOf(home, 'savings', REFERENCE)
    const wallet = await Transaction.query()
      .where('account_id', home.savings.id)
      .where('date', '2026-10-02')
      .firstOrFail()
    await decide(client, home, credit, {
      resolution: 'auto_matched',
      matchTransactionId: wallet.id,
    })
    const refused = await confirm(client, home.owner, batches.everyday, [
      toOther(home, debit, 'everyday'),
    ])
    refused.assertStatus(422)
    refused.assertBodyContains({ code: 'E_IMPORT_TRANSFER_CLAIMED', rowId: debit.id })

    const ignored = await confirm(client, home.owner, batches.everyday, [
      { rowId: debit.id, resolution: 'ignored' },
    ])
    ignored.assertStatus(200)
    const done = await confirm(client, home.owner, batches.savings)
    done.assertStatus(200)
    assert.deepEqual(await ledger(home), { everyday: -CENTS, savings: 2 * CENTS, transfers: 2 })
  })

  test('test_a_refused_side_cancelled_and_uploaded_again_pairs_with_the_filed_row', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
    const credit = leg('savings', '02', `${REFERENCE} Monthly saving`)
    const batches = await stage(client, home, [
      leg('everyday', '01', `${REFERENCE} Monthly saving`),
      credit,
    ])
    const debit = await rowOf(home, 'everyday', REFERENCE)
    const spent = await confirm(client, home.owner, batches.everyday, [
      { rowId: debit.id, resolution: 'new' },
    ])
    spent.assertStatus(200)
    const refused = await confirm(client, home.owner, batches.savings)
    refused.assertStatus(422)
    const cancelled = await client
      .post(`/api/v1/imports/${batches.savings}/cancel`)
      .actingAs(home.owner)
    cancelled.assertStatus(200)

    const again = await stage(client, home, [credit])
    const done = await confirm(client, home.owner, again.savings)

    done.assertStatus(200)
    assert.deepEqual(await ledger(home), { everyday: -CENTS, savings: CENTS, transfers: 1 })
  })

  test('test_a_side_ignored_and_confirmed_never_blocks_the_transfer', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
    const batches = await stage(client, home, [
      leg('everyday', '01', `${REFERENCE} Monthly saving`),
      leg('savings', '02', `${REFERENCE} Monthly saving`),
    ])
    const debit = await rowOf(home, 'everyday', REFERENCE)
    const skipped = await confirm(client, home.owner, batches.everyday, [
      { rowId: debit.id, resolution: 'ignored' },
    ])
    skipped.assertStatus(200)

    const done = await confirm(client, home.owner, batches.savings)

    done.assertStatus(200)
    assert.deepEqual(await ledger(home), { everyday: -CENTS, savings: CENTS, transfers: 1 })
  })

  test('test_the_refusal_never_shows_the_partners_private_row', async ({ client, assert }) => {
    const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
    const secret = await client
      .post('/api/v1/transactions')
      .json({
        accountId: home.savings.id,
        kind: 'income',
        date: '2026-10-02',
        amountCents: CENTS,
        payee: 'Ring fund',
        isPrivate: true,
      })
      .actingAs(home.member)
    secret.assertStatus(201)
    const batches = await stage(client, home, [
      leg('everyday', '01', `${REFERENCE} Monthly saving`),
      leg('savings', '02', `${REFERENCE} Monthly saving`),
    ])
    const credit = await rowOf(home, 'savings', REFERENCE)
    const debit = await rowOf(home, 'everyday', REFERENCE)
    const matched = await confirm(client, home.member, batches.savings, [
      {
        rowId: credit.id,
        resolution: 'auto_matched',
        matchTransactionId: secret.body().data.id,
      },
    ])
    matched.assertStatus(200)
    const toSavings = [
      { rowId: debit.id, resolution: 'transfer_leg', transferAccountId: home.savings.id },
    ]

    const hidden = await confirm(client, home.owner, batches.everyday, toSavings)

    hidden.assertStatus(422)
    hidden.assertBodyContains({
      code: 'E_IMPORT_TRANSFER_CLAIMED',
      rowId: debit.id,
      otherAccountId: home.savings.id,
      otherRow: null,
      otherDate: null,
      isPrivate: true,
    })
    assert.notMatch(JSON.stringify(hidden.body()), /Ring fund|2026-10-02|2 October/)
    const shown = await confirm(client, home.member, batches.everyday, toSavings)
    shown.assertStatus(422)
    shown.assertBodyContains({ otherDate: '2026-10-02', isPrivate: false })

    assert.include(hidden.body().message, 'If they are the same, keep this one as new')
    const kept = await confirm(client, home.owner, batches.everyday, [
      { rowId: debit.id, resolution: 'new' },
    ])
    kept.assertStatus(200)
    assert.deepEqual(await ledger(home), { everyday: -CENTS, savings: CENTS, transfers: 0 })
  })

  test('test_a_private_leg_refuses_the_copy_as_transfer_and_as_new_and_ignoring_it_ends_right', async ({
    client,
    assert,
  }) => {
    // The transfer is whole, with a leg here the owner cannot see.
    const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
    const { batches, rows } = await datePair(client, home)
    const one = await confirm(client, home.member, batches.savings, [
      toOther(home, rows.savings, 'savings'),
    ])
    one.assertStatus(200)
    await Transaction.query()
      .where('account_id', home.everyday.id)
      .update({ is_private: true, paid_by_user_id: home.member.id })

    // Literally what the message says: as new, and ignored if that was done already.
    for (const answer of [
      toOther(home, rows.everyday, 'everyday'),
      { rowId: rows.everyday.id, resolution: 'new' },
    ]) {
      const refused = await confirm(client, home.owner, batches.everyday, [answer])
      refused.assertStatus(422)
      refused.assertBodyContains({ code: 'E_IMPORT_TRANSFER_CLAIMED', isPrivate: true })
      assert.include(
        refused.body().message,
        'keep this one as new, or ignore it if you already did.'
      )
    }
    const ignored = await confirm(client, home.owner, batches.everyday, [
      { rowId: rows.everyday.id, resolution: 'ignored' },
    ])
    ignored.assertStatus(200)
    assert.deepEqual(await ledger(home), { everyday: -CENTS, savings: CENTS, transfers: 1 })
  })

  test('test_the_partner_confirming_never_files_beside_the_uploaders_private_row', async ({
    client,
    assert,
  }) => {
    // The member's own private savings income, proven by the bank, is the
    // debit's other side. The owner cannot turn it into a leg.
    const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
    const credits = await stage(
      client,
      home,
      [leg('savings', '02', `${REFERENCE} Monthly saving`)],
      home.member
    )
    const credit = await rowOf(home, 'savings', REFERENCE)
    const filed = await confirm(client, home.member, credits.savings, [
      { rowId: credit.id, resolution: 'new' },
    ])
    filed.assertStatus(200)
    await Transaction.query()
      .where('account_id', home.savings.id)
      .update({ is_private: true, paid_by_user_id: home.member.id })
    const debits = await stage(
      client,
      home,
      [leg('everyday', '01', `${REFERENCE} Monthly saving`)],
      home.member
    )

    const byOwner = await confirm(client, home.owner, debits.everyday)

    byOwner.assertStatus(422)
    byOwner.assertBodyContains({ code: 'E_IMPORT_TRANSFER_CLAIMED', isPrivate: true })
    const byUploader = await confirm(client, home.member, debits.everyday)
    byUploader.assertStatus(200)
    assert.deepEqual(await ledger(home), { everyday: -CENTS, savings: CENTS, transfers: 1 })
  })
})
