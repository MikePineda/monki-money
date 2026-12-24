import { createHash } from 'node:crypto'
import ImportRow from '#models/import_row'
import type ImportBatch from '#models/import_batch'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'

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

/**
 * The rows confirm would read (`ImportConfirmer`'s open rows), in file
 * order; `forUpdate` locks them as the confirmer does.
 */
export function openRowsOf(
  batch: Pick<ImportBatch, 'id'>,
  client?: QueryClientContract,
  options: { forUpdate?: boolean } = {}
) {
  const query = ImportRow.query(client ? { client } : {})
    .where('import_batch_id', batch.id)
    .whereNull('confirmed_at')
    .whereNot('resolution', 'superseded')
    .orderBy('row_index')
  return options.forUpdate ? query.forUpdate() : query
}

/**
 * The token of `batch` inside the confirm transaction, over its open rows
 * locked `FOR UPDATE`. A classify run writes suggestions row by row without
 * the batch lock, so an unlocked read could be overtaken by a classify
 * commit before the confirmer locks the rows itself; locked, that commit
 * either landed before this read (the token differs) or waits until the
 * confirm commits.
 */
export async function currentImportStateToken(
  batch: Pick<ImportBatch, 'id' | 'status'>,
  trx: TransactionClientContract
): Promise<string> {
  return importStateToken(batch, await openRowsOf(batch, trx, { forUpdate: true }))
}
