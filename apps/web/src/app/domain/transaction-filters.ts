/**
 * Filters of the transactions list and their `GET /transactions` query.
 * Pure: no Angular. A month applies unless a tag spans every month (a trip
 * tagged across several); the rest narrow it down.
 */
import type { YearMonth } from './month'

export type CategoryFilter = { type: 'category'; id: number } | { type: 'uncategorized' }

/** Who paid: a member's user id, or `joint` for the rows "both of us" paid. */
export type PayerFilter = number | 'joint'

export interface TransactionFilters {
  /** The month on screen; null = every month (only ever set alongside a tag). */
  month: YearMonth | null
  accountId: number | null
  /** Who paid; null = everyone. */
  paidBy: PayerFilter | null
  category: CategoryFilter | null
  q: string
  /** Only rows carrying this exact tag. */
  tag: string | null
}

/** The API's default and the size of every "load more" step. */
export const TRANSACTIONS_PER_PAGE = 50

export interface TransactionListQuery {
  month?: YearMonth
  accountId?: number[]
  categoryId?: number[]
  uncategorized?: true
  paidByUserId?: number
  paidBy?: 'joint'
  q?: string
  tag?: string
  page: number
  perPage: number
}

export function initialFilters(month: YearMonth | null): TransactionFilters {
  return { month, accountId: null, paidBy: null, category: null, q: '', tag: null }
}

export function toListQuery(
  filters: TransactionFilters,
  page: number,
  perPage = TRANSACTIONS_PER_PAGE
): TransactionListQuery {
  const query: TransactionListQuery =
    filters.month === null ? { page, perPage } : { month: filters.month, page, perPage }
  if (filters.accountId !== null) {
    query.accountId = [filters.accountId]
  }
  if (filters.paidBy === 'joint') {
    query.paidBy = 'joint'
  } else if (filters.paidBy !== null) {
    query.paidByUserId = filters.paidBy
  }
  if (filters.category?.type === 'category') {
    query.categoryId = [filters.category.id]
  } else if (filters.category?.type === 'uncategorized') {
    query.uncategorized = true
  }
  const q = filters.q.trim()
  if (q) {
    query.q = q
  }
  if (filters.tag !== null) {
    query.tag = filters.tag
  }
  return query
}

/** `GET /transactions/ids` ("select all matching"): the list's filters, no page. */
export type TransactionIdsQuery = Omit<TransactionListQuery, 'page' | 'perPage'>

export function toIdsQuery(filters: TransactionFilters): TransactionIdsQuery {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- dropped on purpose.
  const { page, perPage, ...query } = toListQuery(filters, 1)
  return query
}

/** True when anything besides the month narrows the list. */
export function hasNarrowingFilters(filters: TransactionFilters): boolean {
  return (
    filters.accountId !== null ||
    filters.paidBy !== null ||
    filters.category !== null ||
    filters.q.trim() !== '' ||
    filters.tag !== null
  )
}

/** Drops every filter but the month. */
export function clearFilters(filters: TransactionFilters): TransactionFilters {
  return initialFilters(filters.month)
}
