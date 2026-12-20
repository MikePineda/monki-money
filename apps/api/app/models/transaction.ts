import User from '#models/user'
import Account from '#models/account'
import Category from '#models/category'
import Transfer from '#models/transfer'
import Household from '#models/household'
import { compose } from '@adonisjs/core/helpers'
import { TransactionSchema } from '#database/schema'
import TransactionSplit from '#models/transaction_split'
import AssistantWrite from '#models/assistant_write'
import { belongsTo, hasMany, hasOne } from '@adonisjs/lucid/orm'
import { HouseholdScoped } from '#models/mixins/household_scoped'
import type { BelongsTo, HasMany, HasOne } from '@adonisjs/lucid/types/relations'

/**
 * A ledger row. `amountCents` is signed (negative leaves the account);
 * `paidByUserId` null means joint. A split transaction (`isSplit`) has no
 * category: its lines (`splits`) carry them. A transfer leg (`kind
 * 'transfer'`) belongs to a `Transfer` and is edited through it.
 */
export default class Transaction extends compose(TransactionSchema, HouseholdScoped) {
  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>

  @belongsTo(() => Account)
  declare account: BelongsTo<typeof Account>

  @belongsTo(() => Category)
  declare category: BelongsTo<typeof Category>

  @belongsTo(() => Transfer)
  declare transfer: BelongsTo<typeof Transfer>

  @belongsTo(() => User, { foreignKey: 'paidByUserId' })
  declare paidBy: BelongsTo<typeof User>

  @hasMany(() => TransactionSplit)
  declare splits: HasMany<typeof TransactionSplit>

  /**
   * The trace of the assistant that created this row, if one did
   * (`addedWith` on the detail). Updates never count.
   */
  @hasOne(() => AssistantWrite, {
    onQuery: (query) => query.where('action', 'created').orderBy('id'),
  })
  declare assistantCreation: HasOne<typeof AssistantWrite>

  /**
   * The trace of the assistant that last changed this row, if one did
   * (`changedWith` on the detail): only the latest, so a page of rows loads
   * one trace each, however often they were changed.
   */
  @hasOne(() => AssistantWrite, {
    onQuery: (query) =>
      query
        .where('action', 'updated')
        .distinctOn('transaction_id')
        .orderBy('transaction_id')
        .orderBy('id', 'desc'),
  })
  declare assistantChange: HasOne<typeof AssistantWrite>

  get isTransferLeg() {
    return this.kind === 'transfer'
  }
}
