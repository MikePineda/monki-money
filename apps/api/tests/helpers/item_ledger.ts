import type Transaction from '#models/transaction'
import { createHousehold } from '#tests/helpers/household'
import { categoryBySlug } from '#tests/helpers/ledger'
import { TransactionFactory, TransferFactory } from '#database/factories/transaction_factory'

/** "Now" of the item and merchant tests: mid October 2026, Brisbane time. */
export const ITEM_NOW = '2026-10-15T09:00:00+10:00'

type Line = { memo: string | null; amountCents: number; categoryId: number }

async function split(row: Transaction, lines: Line[]) {
  await row
    .related('splits')
    .createMany(
      lines.map((line, index) => ({ householdId: row.householdId, sortOrder: index, ...line }))
    )
  await row.merge({ isSplit: true, categoryId: null }).save()
  return row
}

/**
 * A synthetic household of two (Alex owns it, Sam is the member) whose
 * receipts were itemised. In the default window (May to October 2026):
 *
 * - `receipt`: Corner Grocer, 2026-10-10, 100.00 split into 'Potato chips
 *   family pack' 40.00 (snacks), 'Pale ale 6 pack' 15.00 (alcohol) and
 *   'Fruit and veg' 45.00 (groceries).
 * - `noted`: Corner Grocer, 2026-09-05, 20.00 groceries, not split, note
 *   'Chips and dip for the party'.
 * - `cafe`: 'Chips Ahoy Cafe', 2026-10-02, 9.00, no note (its payee says chips).
 * - `bottleShop`: Harbour Bottle Shop, 2026-08-20, 30.00 alcohol, paid by Sam.
 * - `samsSecret`: Sam's private split row (payee 'Secret Snacks Co'),
 *   2026-10-11, 50.00: 'Salt and vinegar chips' 20.00 + 'Gift wrap' 30.00.
 * - `alexsSecret`: Alex's private Corner Grocer row, 2026-10-12, 12.00,
 *   uncategorized, note 'chips for the surprise'.
 * - A 5.00 transfer to savings with the memo 'chips money' (2026-10-03).
 *
 * Out of the window: a 2026-03-01 Corner Grocer row with the note 'chips'.
 * And another household with its own Corner Grocer row noted 'chips',
 * which must never show up.
 */
export async function itemisedLedger() {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [{ name: 'Everyday' }, { name: 'Savings', kind: 'savings' }],
  })
  const { household, owner, member, accounts } = fixture
  const [snacks, alcohol, groceries, gifts] = await Promise.all(
    ['snacks', 'alcohol', 'groceries', 'gifts'].map((slug) => categoryBySlug(household.id, slug))
  )
  const base = {
    householdId: household.id,
    accountId: accounts[0].id,
    createdByUserId: owner.id,
    paidByUserId: owner.id,
  }

  const receipt = await split(
    await TransactionFactory.merge({
      ...base,
      date: '2026-10-10',
      amountCents: -10_000,
      payee: 'Corner Grocer',
    }).create(),
    [
      { memo: 'Potato chips family pack', amountCents: -4_000, categoryId: snacks.id },
      { memo: 'Pale ale 6 pack', amountCents: -1_500, categoryId: alcohol.id },
      { memo: 'Fruit and veg', amountCents: -4_500, categoryId: groceries.id },
    ]
  )
  const noted = await TransactionFactory.merge({
    ...base,
    date: '2026-09-05',
    amountCents: -2_000,
    payee: 'Corner Grocer',
    description: 'Chips and dip for the party',
    categoryId: groceries.id,
  }).create()
  const cafe = await TransactionFactory.merge({
    ...base,
    date: '2026-10-02',
    amountCents: -900,
    payee: 'Chips Ahoy Cafe',
  }).create()
  const bottleShop = await TransactionFactory.merge({
    ...base,
    date: '2026-08-20',
    amountCents: -3_000,
    payee: 'Harbour Bottle Shop',
    categoryId: alcohol.id,
    paidByUserId: member.id,
    createdByUserId: member.id,
  }).create()
  const samsSecret = await split(
    await TransactionFactory.merge({
      ...base,
      date: '2026-10-11',
      amountCents: -5_000,
      payee: 'Secret Snacks Co',
      paidByUserId: member.id,
      createdByUserId: member.id,
    })
      .apply('private')
      .create(),
    [
      { memo: 'Salt and vinegar chips', amountCents: -2_000, categoryId: snacks.id },
      { memo: 'Gift wrap', amountCents: -3_000, categoryId: gifts.id },
    ]
  )
  const alexsSecret = await TransactionFactory.merge({
    ...base,
    date: '2026-10-12',
    amountCents: -1_200,
    payee: 'Corner Grocer',
    description: 'chips for the surprise',
  })
    .apply('private')
    .create()
  await TransactionFactory.merge({
    ...base,
    date: '2026-03-01',
    amountCents: -700,
    payee: 'Corner Grocer',
    description: 'chips',
  }).create()
  await TransferFactory.merge({
    householdId: household.id,
    fromAccountId: accounts[0].id,
    toAccountId: accounts[1].id,
    date: '2026-10-03',
    amountCents: 500,
    memo: 'chips money',
    createdByUserId: owner.id,
  }).create()

  const other = await createHousehold({ users: 1, accounts: [{ name: 'Elsewhere' }] })
  await TransactionFactory.merge({
    householdId: other.household.id,
    accountId: other.accounts[0].id,
    createdByUserId: other.owner.id,
    date: '2026-10-09',
    amountCents: -99_900,
    payee: 'Corner Grocer',
    description: 'chips',
  }).create()

  return {
    ...fixture,
    other,
    categories: { snacks, alcohol, groceries, gifts },
    receipt,
    noted,
    cafe,
    bottleShop,
    samsSecret,
    alexsSecret,
  }
}
