import db from '@adonisjs/lucid/services/db'
import type { DescribedPosting, Posting } from '#domain/ledger/posting'
import type {
  AccountKind,
  CategoryGroupKind,
  TransactionKind,
  TransactionStatus,
} from '@monkimoney/shared'
import { householdIdOf, type HouseholdRef } from '#models/mixins/household_scoped'

type PostingRow = {
  transaction_id: number
  split_id: number | null
  transfer_id: number | null
  account_id: number
  account_kind: AccountKind
  date: string
  amount_cents: number
  kind: TransactionKind
  status: TransactionStatus
  category_id: number | null
  group_id: number | null
  group_kind: CategoryGroupKind | null
  paid_by_user_id: number | null
  created_by_user_id: number | null
  is_private: boolean
  tags: string[]
}

type DescribedPostingRow = PostingRow & {
  payee: string | null
  description: string | null
  raw_description: string | null
  memo: string | null
  bank_merchant_key: string | null
  is_split: boolean
  transaction_amount_cents: number
}

/** What a posting is made of: the line's amount and category, the parent's everything else. */
const POSTING_COLUMNS = `t.id AS transaction_id,
              s.id AS split_id,
              t.transfer_id,
              t.account_id,
              a.kind AS account_kind,
              t.date,
              COALESCE(s.amount_cents, t.amount_cents) AS amount_cents,
              t.kind,
              t.status,
              c.id AS category_id,
              c.category_group_id AS group_id,
              g.kind AS group_kind,
              t.paid_by_user_id,
              t.created_by_user_id,
              t.is_private,
              t.tags`

const POSTING_JOINS = `FROM transactions t
         JOIN accounts a
           ON a.id = t.account_id AND a.household_id = t.household_id
         LEFT JOIN transaction_splits s
           ON s.transaction_id = t.id AND s.household_id = t.household_id
         LEFT JOIN categories c
           ON c.id = COALESCE(s.category_id, t.category_id) AND c.household_id = t.household_id
         LEFT JOIN category_groups g
           ON g.id = c.category_group_id`

const POSTING_ORDER = 't.date, t.id, s.sort_order, s.id'

function postingOf(row: PostingRow): Posting {
  return {
    transactionId: row.transaction_id,
    splitId: row.split_id,
    transferId: row.transfer_id,
    accountId: row.account_id,
    accountKind: row.account_kind,
    date: row.date,
    amountCents: row.amount_cents,
    kind: row.kind,
    status: row.status,
    categoryId: row.category_id,
    groupId: row.group_id,
    groupKind: row.group_kind,
    paidByUserId: row.paid_by_user_id,
    createdByUserId: row.created_by_user_id,
    isPrivate: row.is_private,
    tags: row.tags ?? [],
    hidden: false,
  }
}

/**
 * The ONLY place that flattens the ledger into postings: a transaction
 * that is not split is one posting; a split transaction is one posting per
 * line, with the line's amount and category
 * (`COALESCE(split.category_id, tx.category_id)`) and the parent's
 * everything else (tags included). Every report is a pure function over
 * these rows (app/domain/reports), so the SQL stays this one join.
 */
export default class PostingsRepository {
  /** Postings of the household dated `from`..`to` (inclusive calendar dates). */
  async between(
    household: HouseholdRef,
    from: string,
    to: string,
    options: { accountIds?: number[] } = {}
  ): Promise<Posting[]> {
    const conditions = ['t.date BETWEEN ? AND ?']
    const bindings: unknown[] = [from, to]
    this.onlyAccounts(conditions, bindings, options.accountIds)
    return this.select(household, conditions, bindings)
  }

  /**
   * Postings of the household dated `from`..`to` (inclusive) with the words
   * written on them: payee, the person's note, the bank text, the split
   * line's memo and the bank row's merchant key (item spend and merchant
   * reports). The reader's privacy rule is applied by the caller.
   */
  async describedBetween(
    household: HouseholdRef,
    from: string,
    to: string
  ): Promise<DescribedPosting[]> {
    const result = await db.rawQuery<{ rows: DescribedPostingRow[] }>(
      `SELECT ${POSTING_COLUMNS},
              t.payee,
              t.description,
              t.raw_description,
              s.memo,
              bank.merchant_key AS bank_merchant_key,
              t.is_split,
              t.amount_cents AS transaction_amount_cents
         ${POSTING_JOINS}
         LEFT JOIN LATERAL (
           SELECT r.merchant_key
             FROM import_rows r
            WHERE r.transaction_id = t.id
              AND r.household_id = t.household_id
              AND r.merchant_key <> ''
            ORDER BY r.id DESC
            LIMIT 1
         ) bank ON true
        WHERE t.household_id = ?
          AND t.date BETWEEN ? AND ?
        ORDER BY ${POSTING_ORDER}`,
      [householdIdOf(household), from, to]
    )

    return result.rows.map((row) => ({
      ...postingOf(row),
      payee: row.payee,
      note: row.description,
      rawDescription: row.raw_description,
      memo: row.memo,
      bankMerchantKey: row.bank_merchant_key,
      isSplit: row.is_split,
      transactionAmountCents: row.transaction_amount_cents,
    }))
  }

  /**
   * Postings of the household dated up to `to` (inclusive) since the very
   * first one: what an account's balance at a date is built from.
   */
  async upTo(
    household: HouseholdRef,
    to: string,
    options: { accountIds?: number[] } = {}
  ): Promise<Posting[]> {
    const conditions = ['t.date <= ?']
    const bindings: unknown[] = [to]
    this.onlyAccounts(conditions, bindings, options.accountIds)
    return this.select(household, conditions, bindings)
  }

  /**
   * Postings of every tagged transaction of the household, or only of those
   * carrying `tag` (jsonb containment, GIN index), dated `from`..`to` when
   * given (inclusive, either end open). The reader's privacy mask is applied
   * by the caller.
   */
  async tagged(
    household: HouseholdRef,
    options: { tag?: string; from?: string; to?: string } = {}
  ): Promise<Posting[]> {
    const conditions: string[] = []
    const bindings: unknown[] = []
    if (options.tag === undefined) {
      conditions.push("t.tags <> '[]'::jsonb")
    } else {
      conditions.push('t.tags @> ?::jsonb')
      bindings.push(JSON.stringify([options.tag]))
    }
    if (options.from !== undefined) {
      conditions.push('t.date >= ?')
      bindings.push(options.from)
    }
    if (options.to !== undefined) {
      conditions.push('t.date <= ?')
      bindings.push(options.to)
    }
    return this.select(household, conditions, bindings)
  }

  /** Narrows to some accounts; none given = every account of the household. */
  protected onlyAccounts(conditions: string[], bindings: unknown[], accountIds?: number[]) {
    if (!accountIds?.length) return
    conditions.push('t.account_id = ANY(?::int[])')
    bindings.push(accountIds)
  }

  protected async select(
    household: HouseholdRef,
    conditions: string[],
    bindings: unknown[]
  ): Promise<Posting[]> {
    const result = await db.rawQuery<{ rows: PostingRow[] }>(
      `SELECT ${POSTING_COLUMNS}
         ${POSTING_JOINS}
        WHERE t.household_id = ?
          ${conditions.map((condition) => `AND ${condition}`).join('\n          ')}
        ORDER BY ${POSTING_ORDER}`,
      [householdIdOf(household), ...bindings] as any[]
    )

    return result.rows.map(postingOf)
  }
}
