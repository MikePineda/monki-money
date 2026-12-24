import type { CategoryGroupKind } from '@monkimoney/shared'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

export interface CreateCategoryGroupInput {
  name: string
  kind?: CategoryGroupKind
}

export interface UpdateCategoryGroupInput {
  name?: string
  isHidden?: boolean
}

export interface CreateCategoryInput {
  categoryGroupId: number
  name: string
  icon?: string | null
  isHidden?: boolean
}

export interface UpdateCategoryInput {
  categoryGroupId?: number
  name?: string
  icon?: string | null
  isHidden?: boolean
}

/**
 * What a caller other than the web (an MCP tool) may hook onto a write:
 * `written` runs inside the write's database transaction, with the ids of
 * the rows it actually changed (none for an edit that changes nothing), so
 * the caller's own record of the change commits or rolls back with it.
 */
export interface CategoryWriteOptions {
  written?: (trx: TransactionClientContract, ids: number[]) => Promise<void>
}
