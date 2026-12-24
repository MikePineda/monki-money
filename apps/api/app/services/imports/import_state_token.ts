import { createHash } from 'node:crypto'
import ImportRow from '#models/import_row'
import type ImportBatch from '#models/import_batch'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * A fingerprint of what confirming a batch would do right now: the batch's
 * status and, for every row still open (as confirm reads them: not
 * confirmed, not superseded), its id and every column a decision, a
 * classify run or a new proposal changes. The assistant's preview answers
 * it and its confirm sends it back: the confirm recomputes it under the
 * batch lock and refuses when anything moved in between (someone answered
 * a row in the app, a classify run landed, a row was confirmed), so what
 * the person said yes to is exactly what is written.
 */
export function importStateToken(
  batch: Pick<ImportBatch, 'id' | 'status'>,
  openRows: readonly ImportRow[]
): string {
  const rows = [...openRows]
    .sort((left, right) => left.id - right.id)
    .map((row) => [
      row.id,
      row.resolution,
      row.decision,
      row.decidedAt?.toMillis() ?? null,
      row.matchTransactionId,
      row.matchAlternativeIds,
      row.suggestedCategoryId,
      row.suggestionNeedsReview,
      row.suggestedTransferAccountId,
      row.transferCandidateAccountIds,
      row.transferLegTransactionId,
      row.suggestedPaidByUserId,
      row.suggestedPayee,
      row.updatedAt?.toMillis() ?? null,
    ])
  return createHash('sha256')
    .update(JSON.stringify({ batch: batch.id, status: batch.status, rows }))
    .digest('hex')
}

/** The rows confirm would read (`ImportConfirmer`'s open rows), in file order. */
export function openRowsOf(batch: Pick<ImportBatch, 'id'>, client?: QueryClientContract) {
  return ImportRow.query(client ? { client } : {})
    .where('import_batch_id', batch.id)
    .whereNull('confirmed_at')
    .whereNot('resolution', 'superseded')
    .orderBy('row_index')
}

/** The token of `batch` as `client` sees it now. */
export async function currentImportStateToken(
  batch: Pick<ImportBatch, 'id' | 'status'>,
  client?: QueryClientContract
): Promise<string> {
  return importStateToken(batch, await openRowsOf(batch, client))
}
