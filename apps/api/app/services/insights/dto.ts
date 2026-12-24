import type MonthlyInsight from '#models/monthly_insight'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

export interface GenerateInsightOptions {
  /** Ask the model again even when the month already has a summary. */
  force?: boolean
  /**
   * After a freshly written summary is stored, inside the same DB
   * transaction (the MCP trace; the web and the scheduler never pass it).
   */
  written?: (trx: TransactionClientContract, insightId: number) => Promise<void>
}

export interface GeneratedInsight {
  insight: MonthlyInsight
  /** True when the model wrote it now, false when the stored one came back. */
  fresh: boolean
}
