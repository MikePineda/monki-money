import type User from '#models/user'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import { TagNotFound } from '#exceptions/errors'
import { FieldError } from '#exceptions/field_error'
import { idsInHousehold } from '#repositories/scoped'
import type { BulkEditOptions, BulkEditResult, BulkTagsInput } from '#services/ledger/dto'
import { privacyViewer } from '#services/ledger/privacy_viewer'
import { editTags, renameTag } from '#domain/ledger/tag_edits'
import { isHiddenFrom, type PrivacyViewer } from '#domain/ledger/privacy'
import { householdIdOf, type HouseholdRef } from '#models/mixins/household_scoped'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Changes to tags across many rows: renaming (or merging) a tag on every
 * transaction of the household, and adding or removing tags on a
 * selection. Both follow bulk categorize's privacy rule: the partner's
 * private rows are never touched (a transfer with such a leg neither, so
 * both legs keep the same tags), and every row is changed under its lock.
 */
export default class TagEditor {
  /**
   * Renames `from` to `to` on every row the reader can see that carries it
   * (both legs of a transfer, split rows: their lines follow the parent).
   * When `to` is already in use the two tags merge, never twice on a row;
   * the same name again changes nothing. 404 when the reader can see no
   * row with `from`, like `GET /tags/:tag`. `options.locked` and
   * `options.written` get the ids of the rows it renames on, before and
   * after the change, inside its DB transaction (the MCP tool's trace).
   */
  async rename(
    household: HouseholdRef,
    actor: User,
    from: string,
    to: string,
    options: Pick<BulkEditOptions, 'locked' | 'written'> = {}
  ): Promise<{ tag: string; updated: number }> {
    const viewer = await privacyViewer(household, actor)

    return db.transaction(async (trx) => {
      const rows = await Transaction.query({ client: trx })
        .withScopes((scopes) => scopes.forHousehold(household))
        .whereRaw('transactions.tags @> ?::jsonb', [JSON.stringify([from])])
        .orderBy('id')
        .forUpdate()
      if (!rows.some((row) => !isHiddenFrom(row, viewer))) throw new TagNotFound()
      if (from === to) return { tag: to, updated: 0 }

      const writable = this.writable(rows, rows, viewer)
      const ids = writable.map((row) => row.id)
      if (ids.length > 0) await options.locked?.(trx, ids)
      for (const row of writable) {
        row.merge({ tags: renameTag(row.tags, from, to), updatedByUserId: actor.id })
        await row.save()
      }
      if (ids.length > 0) await options.written?.(trx, ids)
      return { tag: to, updated: writable.length }
    })
  }

  /**
   * Adds and removes tags on the selected rows. A transfer leg changes
   * both legs (a transfer's tags sit on both). Skipped, never touched: the
   * partner's private rows (a transfer with such a leg too) and a row that
   * would pass 20 tags. A foreign or missing id answers 422 `ids`, like
   * bulk categorize, whose `options` this takes too.
   */
  async bulk(
    household: HouseholdRef,
    actor: User,
    input: BulkTagsInput,
    options: BulkEditOptions = {}
  ): Promise<BulkEditResult> {
    const changes = { add: input.add ?? [], remove: input.remove ?? [] }
    if (changes.add.length === 0 && changes.remove.length === 0) {
      throw new FieldError('add', 'required')
    }
    const ids = [...new Set(input.ids)]
    const owned = await idsInHousehold(Transaction, household, ids)
    if (ids.some((id) => !owned.has(id))) throw new FieldError('ids', 'database.exists')
    const viewer = await privacyViewer(household, actor)

    return db.transaction(async (trx) => {
      const all = await this.lockWithLegs(household, ids, trx)
      const selected = all.filter((row) => ids.includes(row.id))
      if (options.hiddenAsMissing && selected.some((row) => isHiddenFrom(row, viewer))) {
        throw new FieldError('ids', 'database.exists')
      }
      if (selected.length !== ids.length) throw new FieldError('ids', 'database.exists')
      await options.locked?.(
        trx,
        all.map((row) => row.id)
      )

      const outcomes: BulkEditResult['outcomes'] = []
      const written = new Set<number>()
      for (const row of selected) {
        // Both legs of a transfer may be selected: the first one changed them.
        if (written.has(row.id)) {
          outcomes.push({ id: row.id, skipped: null })
          continue
        }
        const group =
          row.transferId === null ? [row] : all.filter((leg) => leg.transferId === row.transferId)
        if (this.writable(group, all, viewer).length !== group.length) {
          outcomes.push({ id: row.id, skipped: 'private' })
          continue
        }
        const edits = group.map((leg) => ({ leg, ...editTags(leg.tags, changes) }))
        if (edits.some((edit) => !edit.fits)) {
          outcomes.push({ id: row.id, skipped: 'tooManyTags' })
          continue
        }
        const same = edits.every(({ leg, tags }) => sameTags(leg.tags, tags))
        if (options.skipUnchanged && same) {
          outcomes.push({ id: row.id, skipped: 'unchanged' })
          continue
        }
        for (const { leg, tags } of edits) {
          leg.merge({ tags, updatedByUserId: actor.id })
          await leg.save()
          written.add(leg.id)
        }
        outcomes.push({ id: row.id, skipped: null })
      }
      if (written.size > 0) await options.written?.(trx, [...written])

      const updated = outcomes.filter((outcome) => outcome.skipped === null).length
      return { updated, skipped: ids.length - updated, outcomes }
    })
  }

  /**
   * Locks the rows `ids` and the other legs of their transfers in ONE
   * query ordered by id, the order bulk categorize locks in too: locking
   * the selection first and the legs after could deadlock against a
   * categorize of both legs. A leg linked after the query's snapshot is
   * locked afterwards (rare), so every transfer's legs are always held.
   */
  protected async lockWithLegs(
    household: HouseholdRef,
    ids: number[],
    trx: TransactionClientContract
  ): Promise<Transaction[]> {
    const locked = await Transaction.query({ client: trx })
      .withScopes((scopes) => scopes.forHousehold(household))
      .where((rows) =>
        rows
          .whereIn('id', ids)
          .orWhereIn('transfer_id', (legs) =>
            legs
              .from('transactions')
              .where('household_id', householdIdOf(household))
              .whereIn('id', ids)
              .whereNotNull('transfer_id')
              .select('transfer_id')
          )
      )
      .orderBy('id')
      .forUpdate()

    const held = new Set(locked.map((row) => row.id))
    const transferIds = [
      ...new Set(locked.filter((row) => ids.includes(row.id)).map((row) => row.transferId)),
    ].filter((id): id is number => id !== null)
    if (transferIds.length === 0) return locked
    const late = await Transaction.query({ client: trx })
      .withScopes((scopes) => scopes.forHousehold(household))
      .whereIn('transfer_id', transferIds)
      .whereNotIn('id', [...held])
      .orderBy('id')
      .forUpdate()
    return late.length === 0 ? locked : [...locked, ...late].sort((a, b) => a.id - b.id)
  }

  /**
   * The rows of `rows` the reader may change: not the partner's private
   * ones, nor a leg of a transfer whose other leg (in `context`) is.
   */
  protected writable(rows: Transaction[], context: Transaction[], viewer: PrivacyViewer) {
    const lockedTransfers = new Set(
      context.filter((row) => isHiddenFrom(row, viewer)).map((row) => row.transferId)
    )
    return rows.filter(
      (row) =>
        !isHiddenFrom(row, viewer) &&
        (row.transferId === null || !lockedTransfers.has(row.transferId))
    )
  }
}

/** The same labels in the same order. */
function sameTags(before: readonly string[], after: readonly string[]) {
  return before.length === after.length && before.every((tag, index) => tag === after[index])
}
