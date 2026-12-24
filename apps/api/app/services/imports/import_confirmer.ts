import { DateTime } from 'luxon'
import type User from '#models/user'
import Account from '#models/account'
import Transfer from '#models/transfer'
import { inject } from '@adonisjs/core'
import ImportRow from '#models/import_row'
import ImportBatch from '#models/import_batch'
import MerchantRule from '#models/merchant_rule'
import type Household from '#models/household'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import TransactionSplit from '#models/transaction_split'
import { findInHousehold } from '#repositories/scoped'
import { FieldError } from '#exceptions/field_error'
import logger from '@adonisjs/core/services/logger'
import RecurringDetector from '#services/recurring/recurring_detector'
import { privacyViewer } from '#services/ledger/privacy_viewer'
import { hasPrivateOwner, isHiddenFrom, type PrivacyViewer } from '#domain/ledger/privacy'
import RuleLearner from '#services/rules/rule_learner'
import { decodeHtmlEntities } from '#importers/html_entities'
import type { LearningDecision } from '#domain/importing/learning'
import {
  LINKED_HOLDER_KEY_PREFIX,
  knownLinkedHolderKeys,
  linkedHolderKey,
} from '#domain/importing/linked_accounts'
import LinkedHolders from '#services/imports/linked_holders'
import ParkedLegs from '#services/imports/parked_legs'
import type { LinkedHolderAccount } from '#domain/importing/types'
import ImportDecisions from '#services/imports/import_decisions'
import ImportBookkeeping from '#services/imports/import_bookkeeping'
import {
  ImportBatchClosed,
  ImportMatchUnavailable,
  ImportRowsUndecided,
  ImportTransferClaimed,
} from '#exceptions/errors'
import { addDays } from '#domain/importing/iso_days'
import { DAYS_AFTER_POSTING, DAYS_BEFORE_PURCHASE } from '#domain/importing/matcher'
import { internalTransferReference } from '#importers/nab/transfer_reference'
import {
  type EffectiveRow,
  effectiveRow,
  isGuessedTransfer,
  reviewRowOf,
} from '#services/imports/effective_row'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ConfirmHooks, ConfirmInput, ConfirmMode, ConfirmResult } from '#services/imports/dto'
import {
  type ConfirmAction,
  confirmActionFor,
  isAutoConfirmable,
  reconcile,
} from '#domain/importing/review'

interface Applied {
  row: ImportRow
  effective: EffectiveRow
  action: ConfirmAction
}

interface Tally {
  created: number
  matched: number
  ignored: number
  transfers: number
}

/**
 * What already stands for a transfer's other side in the same upload: the
 * other account's open bank row (`staged`), or a transfer in the ledger
 * whose leg in this account still waits for its bank row (`waiting`).
 */
type OtherSide = { staged: ImportRow } | { waiting: Transaction }

/** A learned rule a proven claim may move: `pattern` from account `from` to `to`. */
interface Retarget {
  pattern: string
  from: number
  to: number
}

/** A person filed a row rule `ruleId` proposed under `accountId`. */
interface RuleAnswer {
  ruleId: number
  accountId: number
  /** The full merchant key the pick taught a rule for (null: learning off). */
  learnedPattern: string | null
}

/**
 * `POST /imports/:id/confirm`: turns the reviewed rows of a staged batch
 * into ledger rows in ONE database transaction, with the batch locked
 * (`FOR UPDATE`) so two confirms never race:
 *
 * - create: a new expense/income (`source = import`, pending or cleared,
 *   bank date, raw bank text, card, payer, category or split lines);
 * - match: links the bank row to the existing transaction and stamps the
 *   bank's data on it; a pending import is upgraded and its old row
 *   `superseded`;
 * - transfer: a `transfers` row with this account's leg plus the other
 *   leg: the existing movement in the other account (turned into a leg),
 *   the other account's row of the same upload, or a new one;
 * - ignore: the row stays, so its hash never comes back.
 *
 * Then rules are learned, the opening balance is derived on the account's
 * first import, the batch closes and the ledger is reconciled with the
 * bank's balance. Any failure rolls everything back.
 *
 * Once committed, recurring payments are detected again over the new
 * ledger (best effort: a failure there is logged, never the confirm's).
 */
@inject()
export default class ImportConfirmer {
  constructor(
    protected decisions: ImportDecisions,
    protected learner: RuleLearner,
    protected bookkeeping: ImportBookkeeping,
    protected recurring: RecurringDetector,
    protected holders: LinkedHolders,
    protected parked: ParkedLegs
  ) {}

  async confirm(
    household: Household,
    actor: User,
    batchId: number,
    input: ConfirmInput,
    mode: ConfirmMode,
    hooks: ConfirmHooks = {}
  ): Promise<ConfirmResult> {
    await findInHousehold(ImportBatch, household, batchId)

    const result = await this.confirmInTransaction(household, actor, batchId, input, mode, hooks)
    await this.detectRecurring(household)
    return result
  }

  /** Recurring payments over the ledger the confirm just wrote; never fails the confirm. */
  protected async detectRecurring(household: Household) {
    try {
      await this.recurring.detect(household)
    } catch (error) {
      logger.warn(
        { err: error, householdId: household.id },
        'import confirm: recurring payment detection failed'
      )
    }
  }

  protected async confirmInTransaction(
    household: Household,
    actor: User,
    batchId: number,
    input: ConfirmInput,
    mode: ConfirmMode,
    hooks: ConfirmHooks
  ): Promise<ConfirmResult> {
    return db.transaction(async (trx) => {
      const batch = await this.lockBatch(household, batchId, trx)
      if (!batch.isStaged) throw new ImportBatchClosed()
      await hooks.guard?.(batch, trx)
      const viewer = await privacyViewer(household, actor)

      for (const decision of input.decisions ?? []) {
        const row = await this.decisions.rowOf(batch, decision.rowId, trx)
        await this.namingTheRow(row, trx, () =>
          this.decisions.apply(household, actor, batch, row, decision, trx)
        )
      }

      const account = await Account.query({ client: trx })
        .where('id', batch.accountId)
        .preload('cards')
        .firstOrFail()
      const open = await ImportRow.query({ client: trx })
        .where('import_batch_id', batch.id)
        .whereNull('confirmed_at')
        .whereNot('resolution', 'superseded')
        .orderBy('row_index')
        .forUpdate()

      const reviewed = open.map((row) => {
        const effective = effectiveRow(row)
        const review = reviewRowOf(row, effective)
        return { row, effective, review, action: confirmActionFor(review) }
      })
      const undecided = reviewed.filter((entry) => entry.action === null)
      if (mode === 'all' && undecided.length > 0) {
        throw new ImportRowsUndecided({ rowIds: undecided.map((entry) => entry.row.id) })
      }
      const selected = reviewed.filter((entry) =>
        mode === 'all' ? entry.action !== null : isAutoConfirmable(entry.review)
      ) as Applied[]

      assertOneRowPerMatch(selected)
      const tally: Tally = { created: 0, matched: 0, ignored: 0, transfers: 0 }
      const retargets: Retarget[] = []
      for (const entry of selected) {
        await this.namingTheRow(entry.row, trx, async () => {
          if (entry.row.decidedAt !== null) {
            await this.decisions.validate(household, entry.row, trx)
          }
          await this.apply(household, actor, account, entry, tally, viewer, retargets, trx)
        })
      }
      for (const { row, action } of selected) {
        if (action === 'create') await this.assertNotCounted(household, row, viewer, trx)
      }
      const retargeted = await this.retarget(household, retargets, trx)

      await this.learn(household, actor, selected, trx)

      if (batch.openingBalanceCents !== null && account.openingBalanceDate === null) {
        const opening = await this.bookkeeping.derivedOpening(batch, trx)
        account.useTransaction(trx)
        account.merge({ openingBalanceCents: opening.cents, openingBalanceDate: opening.date })
        await account.save()
      }

      const remaining = reviewed.length - selected.length
      batch.useTransaction(trx)
      batch.computedBalanceCents = await this.bookkeeping.ledgerBalance(account, batch.dateTo!, {
        client: trx,
      })
      if (remaining === 0) batch.merge({ status: 'completed', completedAt: DateTime.now() })
      // Stored, so a reloaded result page tells the story this answer tells.
      batch.parkedLegCount = await this.parked.countIn(household, account.id, batch.dateTo!, trx)
      batch.retargetedRuleCount += retargeted
      await this.bookkeeping.refreshCounts(batch, trx)

      const result: ConfirmResult = {
        batchId: batch.id,
        status: batch.status,
        ...tally,
        remaining,
        reconciliation: reconcile({
          asOf: batch.dateTo,
          dateFrom: batch.dateFrom,
          expectedBalanceCents: batch.expectedBalanceCents,
          computedBalanceCents: batch.computedBalanceCents,
          openingBalanceCents: batch.openingBalanceCents,
          parkedLegCount: batch.parkedLegCount,
          retargetedRuleCount: batch.retargetedRuleCount,
        }),
      }
      await hooks.record?.(trx, result)
      return result
    })
  }

  /**
   * Locks the batch, and with it the other staged batches of the same
   * upload in id order: their rows link to each other's transfer legs, so
   * two confirms of one upload always queue instead of deadlocking.
   */
  protected async lockBatch(household: Household, batchId: number, trx: TransactionClientContract) {
    const target = await ImportBatch.query({ client: trx })
      .where('household_id', household.id)
      .where('id', batchId)
      .firstOrFail()
    const locked = await ImportBatch.query({ client: trx })
      .where('household_id', household.id)
      .where((query) =>
        query
          .where('id', batchId)
          .orWhere((upload) => upload.where('file_hash', target.fileHash).where('status', 'staged'))
      )
      .orderBy('id')
      .forUpdate()
    return locked.find((batch) => batch.id === batchId)!
  }

  protected async apply(
    household: Household,
    actor: User,
    account: Account,
    entry: Applied,
    tally: Tally,
    viewer: PrivacyViewer,
    retargets: Retarget[],
    trx: TransactionClientContract
  ) {
    switch (entry.action) {
      case 'create': {
        const created = await this.create(household, actor, account, entry, trx)
        await this.link(entry.row, created.id)
        tally.created++
        return
      }
      case 'match': {
        const matched = await this.match(household, account, entry, retargets, trx)
        await this.link(entry.row, matched.id)
        tally.matched++
        return
      }
      case 'transfer': {
        const leg = await this.transfer(household, actor, account, entry, viewer, trx)
        await this.link(entry.row, leg.id)
        // It may turn out to be the bank row of a transfer already in the ledger.
        if (entry.row.resolution === 'auto_matched') tally.matched++
        else tally.transfers++
        return
      }
      case 'ignore':
        entry.row.merge({ resolution: 'ignored', confirmedAt: DateTime.now() })
        await entry.row.save()
        tally.ignored++
    }
  }

  protected async create(
    household: Household,
    actor: User,
    account: Account,
    { row, effective }: Applied,
    trx: TransactionClientContract
  ) {
    const lines = this.decisions.splitLines(row.amountCents, effective)
    const categoryId = lines.length > 0 ? null : effective.categoryId
    const unsure = !effective.categoryDecided && row.suggestionNeedsReview

    const transaction = await Transaction.create(
      {
        ...this.bankFields(row),
        householdId: household.id,
        accountId: account.id,
        kind: row.amountCents < 0 ? 'expense' : 'income',
        amountCents: row.amountCents,
        currencyCode: account.currencyCode,
        payee: payeeOf(row, effective),
        description: null,
        categoryId,
        isSplit: lines.length > 0,
        paidByUserId: effective.paidByUserId,
        needsReview: row.isFutureDated || (categoryId === null && lines.length === 0) || unsure,
        createdByUserId: actor.id,
        updatedByUserId: actor.id,
      },
      { client: trx }
    )
    if (lines.length > 0) {
      await TransactionSplit.createMany(
        lines.map((line, index) => ({
          householdId: household.id,
          transactionId: transaction.id,
          categoryId: line.categoryId,
          amountCents: line.amountCents,
          memo: line.memo ?? null,
          sortOrder: index,
        })),
        { client: trx }
      )
    }
    return transaction
  }

  /**
   * Stamps the bank's data on the existing transaction, whose status now
   * mirrors the bank (pending while the bank row is). When the transaction
   * was matched before to a row that was still pending (an import, or a
   * hand entry), this posted copy upgrades it and that row is `superseded`.
   * A transfer leg filed under another account of the same bank moves to
   * this account first (`moveLeg`). A matched leg of a transfer whose other
   * account was the importer's guess is no longer a guess: this bank shows
   * where the money went, so the legs that guess flagged leave review. A
   * flag set for another cause (a hold the bank dropped) stays.
   */
  protected async match(
    household: Household,
    account: Account,
    { row, effective }: Applied,
    retargets: Retarget[],
    trx: TransactionClientContract
  ) {
    const target = await this.decisions.matchTarget(row, effective.matchTransactionId!, trx)
    if (target.accountId !== row.accountId) {
      await this.moveLeg(household, account, row, target, retargets, trx)
    }
    const guessed = target.transferId !== null && (await this.guessedTransfer(target, trx))
    const pendingRows = await ImportRow.query({ client: trx })
      .where('transaction_id', target.id)
      .where('account_id', row.accountId)
      .whereNot('id', row.id)
      .whereNot('resolution', 'superseded')
      .where('is_pending', true)
    const upgrade = pendingRows.length > 0 || target.source === 'import'

    target.useTransaction(trx)
    target.merge({
      bankDate: row.bankDate,
      rawDescription: decodeHtmlEntities(row.descriptionRaw),
      cardSuffix: upgrade
        ? (row.cardSuffix ?? target.cardSuffix)
        : (target.cardSuffix ?? row.cardSuffix),
      status: row.isPending ? 'pending' : 'cleared',
      ...(upgrade && target.paidByUserId === null ? { paidByUserId: effective.paidByUserId } : {}),
      ...(guessed ? { needsReview: false } : {}),
    })
    await target.save()
    if (guessed) {
      // A pending leg may be flagged because the bank dropped its hold: that flag stays.
      await Transaction.query({ client: trx })
        .where('household_id', household.id)
        .where('transfer_id', target.transferId!)
        .whereNot('id', target.id)
        .whereNot('status', 'pending')
        .update({ needs_review: false, updated_at: new Date() })
    }

    if (pendingRows.length > 0) {
      await ImportRow.query({ client: trx })
        .whereIn(
          'id',
          pendingRows.map((pending) => pending.id)
        )
        .update({ resolution: 'superseded', updated_at: new Date() })
    }
    return target
  }

  /**
   * Moves a transfer leg the importer filed under another account of the
   * same bank (`ParkedLegs`, checked by `matchTarget`) to `account`, whose
   * bank row just claimed it: the leg (saved by the caller) and its side of
   * the transfer change account, never a second transfer. When the bank
   * proves the claim (the claiming row and the other side's bank row carry
   * the same reference), what sent it to the old account learns the new
   * one: a rule learned on the memo of the other side's bank row may name
   * this account (`retargets`, decided once the batch is applied, see
   * `retarget`), and that memo's linked holder, if any, counts this
   * account among its own. A claim a person picked without that proof
   * moves the leg and teaches nothing.
   */
  protected async moveLeg(
    household: Household,
    account: Account,
    row: ImportRow,
    leg: Transaction,
    retargets: Retarget[],
    trx: TransactionClientContract
  ) {
    const from = leg.accountId
    const transfer = await Transfer.query({ client: trx })
      .where('household_id', household.id)
      .where('id', leg.transferId!)
      .forUpdate()
      .firstOrFail()
    transfer.useTransaction(trx)
    transfer.merge(
      transfer.fromAccountId === from ? { fromAccountId: account.id } : { toAccountId: account.id }
    )
    await transfer.save()
    leg.merge({ accountId: account.id, currencyCode: account.currencyCode })

    const proven = await ImportRow.query({ client: trx })
      .join('transactions', (join) =>
        join
          .on('transactions.id', '=', 'import_rows.transaction_id')
          .andOn('transactions.account_id', '=', 'import_rows.account_id')
      )
      .where('transactions.transfer_id', transfer.id)
      .whereNot('transactions.id', leg.id)
      .whereNot('import_rows.resolution', 'superseded')
      .where('import_rows.household_id', household.id)
      .select('import_rows.*')
      .first()
    if (!proven) return
    const reference = internalTransferReference(decodeHtmlEntities(row.descriptionRaw))
    const provenReference = internalTransferReference(decodeHtmlEntities(proven.descriptionRaw))
    if (reference === null || reference !== provenReference) return

    retargets.push({ pattern: proven.merchantFullKey, from, to: account.id })
    const details = {
      details: decodeHtmlEntities(proven.descriptionRaw),
      nabCategory: proven.nabCategory,
    }
    const holderKey = linkedHolderKey(
      details,
      await this.knownHolderKeys(household, [details], trx)
    )
    if (holderKey !== null) {
      await this.holders.remember(household, [{ holderKey, accountId: account.id }], trx)
    }
  }

  /**
   * Moves each learned transfer rule a proven claim of the batch points at
   * (`pattern`, naming `from`) to the claiming account, only when it is
   * unambiguous: once the batch is applied, no transfer leg left in `from`
   * has another side whose bank row carries the same merchant key. When
   * one does, the memo names more than one account (both members type
   * `Emergency`, say) and the rule stays. A moved rule remembers `from`
   * (`retargeted_from_account_id`): until a person confirms a row it
   * proposes, it never files a row by itself (`TransferProofStep`).
   * Answers how many rules moved.
   */
  protected async retarget(
    household: Household,
    retargets: readonly Retarget[],
    trx: TransactionClientContract
  ): Promise<number> {
    const unique = new Map(retargets.map((entry) => [`${entry.from}|${entry.pattern}`, entry]))
    let moved = 0
    for (const { pattern, from, to } of unique.values()) {
      const shared = await Transaction.query({ client: trx })
        .where('transactions.household_id', household.id)
        .where('transactions.account_id', from)
        .where('transactions.kind', 'transfer')
        .whereExists((otherSide) => {
          otherSide
            .from('transactions as other_leg')
            .join('import_rows as other_row', (join) =>
              join
                .on('other_row.transaction_id', '=', 'other_leg.id')
                .andOn('other_row.account_id', '=', 'other_leg.account_id')
            )
            .where('other_leg.household_id', household.id)
            .whereColumn('other_leg.transfer_id', 'transactions.transfer_id')
            .whereColumn('other_leg.id', '<>', 'transactions.id')
            .whereNot('other_row.resolution', 'superseded')
            .where('other_row.merchant_full_key', pattern)
        })
        .select('transactions.id')
        .first()
      if (shared) continue
      const rules = await MerchantRule.query({ client: trx })
        .where('household_id', household.id)
        .where('match_type', 'merchant')
        .where('origin', 'learned')
        .where('pattern', pattern)
        .where('transfer_account_id', from)
        .select('id')
      if (rules.length === 0) continue
      await MerchantRule.query({ client: trx })
        .whereIn(
          'id',
          rules.map((rule) => rule.id)
        )
        // It only proposes `to` (with `from` as the alternative) until a person confirms a row.
        .update({
          transfer_account_id: to,
          retargeted_from_account_id: from,
          updated_at: new Date(),
        })
      moved += rules.length
    }
    return moved
  }

  /**
   * The transfer of `leg` was filed by the importer's guess of the other
   * account that nobody checked: the bank row that created it carries
   * `transfer_destination_guessed` and was confirmed undecided.
   */
  protected async guessedTransfer(leg: Transaction, trx: TransactionClientContract) {
    const creator = await ImportRow.query({ client: trx })
      .where('household_id', leg.householdId)
      .where('resolution', 'transfer_leg')
      .whereNull('decided_at')
      .whereRaw('reasons @> ?::jsonb', [JSON.stringify(['transfer_destination_guessed'])])
      .whereIn(
        'transaction_id',
        Transaction.query({ client: trx })
          .where('household_id', leg.householdId)
          .where('transfer_id', leg.transferId!)
          .select('id')
      )
      .select('id')
      .first()
    return creator !== null
  }

  /**
   * Both legs of a transfer: this account's from the row, the other one
   * reused (a standalone movement there, or the other account's row of the
   * same upload) or created. When the other account's bank row already
   * stands for a transfer whose leg here waits for its own, this row is
   * that leg's copy: linked to it, no second transfer. Returns this
   * account's leg. Legs to an
   * account the importer guessed and nobody checked stay in review.
   */
  protected async transfer(
    household: Household,
    actor: User,
    account: Account,
    { row, effective }: Applied,
    viewer: PrivacyViewer,
    trx: TransactionClientContract
  ) {
    const other = await this.decisions.transferAccount(household, row, effective.transferAccountId!)
    const unsure = isGuessedTransfer(row, effective)
    // Another member's private row is never turned into a leg (it would be rewritten).
    const found = await this.existingLeg(row, other.id, trx)
    const existing = found && !isHiddenFrom(found, viewer) ? found : null
    // Nor does a leg go beside it when staging proved it is this transfer's other side.
    if (found && !existing && row.proposedResolution === 'transfer_leg') {
      throw transferClaimed(row, other, null)
    }
    const turnedDown = existing ? null : await this.turnedDownLeg(row, other, viewer, trx)
    const side = turnedDown
      ? { waiting: turnedDown }
      : existing
        ? null
        : await this.otherSide(row, other, viewer, trx)
    if (side && 'waiting' in side) {
      if (isHiddenFrom(side.waiting, viewer)) throw transferClaimed(row, other, null)
      row.merge({ resolution: 'auto_matched', matchTransactionId: side.waiting.id })
      const matched = { ...effective, matchTransactionId: side.waiting.id }
      return this.match(household, account, { row, effective: matched, action: 'match' }, [], trx)
    }

    const outgoing = row.amountCents < 0
    const transfer = await Transfer.create(
      {
        householdId: household.id,
        date: row.date,
        amountCents: Math.abs(row.amountCents),
        fromAccountId: outgoing ? account.id : other.id,
        toAccountId: outgoing ? other.id : account.id,
        memo: null,
        createdByUserId: actor.id,
        updatedByUserId: actor.id,
      },
      { client: trx }
    )

    const leg = await Transaction.create(
      {
        ...this.bankFields(row),
        ...transferLeg(household, transfer, actor, unsure),
        accountId: account.id,
        amountCents: row.amountCents,
        currencyCode: account.currencyCode,
        paidByUserId: effective.paidByUserId,
        // A reused movement keeps its tags and both legs carry the same ones,
        // unless it is private: its tags must not show on this visible leg.
        tags: existing && !hasPrivateOwner(existing, viewer.memberIds) ? [...existing.tags] : [],
      },
      { client: trx }
    )

    if (existing) {
      await TransactionSplit.query({ client: trx }).where('transaction_id', existing.id).delete()
      existing.useTransaction(trx)
      existing.merge({
        kind: 'transfer',
        transferId: transfer.id,
        categoryId: null,
        isSplit: false,
        needsReview: unsure,
        updatedByUserId: actor.id,
      })
      await existing.save()
      return leg
    }

    const staged = side?.staged ?? null
    const otherLeg = await Transaction.create(
      {
        ...(staged
          ? this.bankFields(staged)
          : { date: row.date, bankDate: null, rawDescription: null, cardSuffix: null }),
        ...(staged ? {} : { status: 'cleared' as const }),
        ...transferLeg(household, transfer, actor, unsure),
        accountId: other.id,
        amountCents: -row.amountCents,
        currencyCode: other.currencyCode,
        paidByUserId: other.ownerUserId,
      },
      { client: trx }
    )
    if (staged) await this.link(staged, otherLeg.id, trx)
    return leg
  }

  /**
   * Refuses (422 `E_IMPORT_TRANSFER_CLAIMED`) `row`, filed as an expense or
   * an income, when the bank row of another account tied to it was filed as
   * a transfer with this one: that transfer already put a leg here, and
   * while no bank row holds it the same money may be counted twice. Checked
   * once the whole batch is applied, since another of its rows may be the
   * one that takes the leg.
   */
  protected async assertNotCounted(
    household: Household,
    row: ImportRow,
    viewer: PrivacyViewer,
    trx: TransactionClientContract
  ) {
    const partners = await ImportRow.query({ client: trx })
      .where('household_id', household.id)
      .whereNot('account_id', row.accountId)
      .where((pair) => {
        pair.where('transfer_leg_hash', row.externalHash)
        if (row.transferLegHash !== null) pair.orWhere('external_hash', row.transferLegHash)
      })
      .whereNotNull('transaction_id')
      .whereNotIn('resolution', ['duplicate', 'superseded'])
      .orderBy('id')
    for (const partner of partners) {
      if (!isTied(partner, row)) continue
      const here = await this.legHereOf(partner, row, trx)
      if (here === null || here === 'third_account') continue
      if ((await this.holderOf(here, row, trx)) !== null) continue
      const other = await Account.query({ client: trx })
        .where('household_id', household.id)
        .where('id', partner.accountId)
        .firstOrFail()
      const blocking = isHiddenFrom(here, viewer)
        ? null
        : await this.unlessHidden(partner, viewer, trx)
      throw transferClaimed(row, other, blocking)
    }
  }

  /** The standalone movement in the other account the staging step paired with the row. */
  protected async existingLeg(
    row: ImportRow,
    otherAccountId: number,
    trx: TransactionClientContract
  ) {
    if (row.transferLegTransactionId === null) return null
    const leg = await Transaction.query({ client: trx })
      .where('household_id', row.householdId)
      .where('id', row.transferLegTransactionId)
      .where('account_id', otherAccountId)
      .where('amount_cents', -row.amountCents)
      .whereNot('kind', 'transfer')
      // A payslip's row is never a transfer leg (staging never offers one).
      .whereNull('payslip_id')
      .forUpdate()
      .first()
    return leg
  }

  /**
   * A typed transfer with the same account and amount that staging proposed
   * to another row of this batch and a person turned down there. `row`,
   * which was offered no match, lost that leg to the other row at staging
   * (a leg is proposed once): it is this row's copy when its date fits the
   * match window, or the typed transfer would stay beside the bank's as one
   * too many. It is still a transfer with the account the row names. A row
   * offered a match of its own has had its answer and is never redirected.
   */
  protected async turnedDownLeg(
    row: ImportRow,
    other: Account,
    viewer: PrivacyViewer,
    trx: TransactionClientContract
  ): Promise<Transaction | null> {
    if (row.matchTransactionId !== null) return null
    const decided = await ImportRow.query({ client: trx })
      .where('import_batch_id', row.importBatchId)
      .whereNot('id', row.id)
      .whereNotNull('decided_at')
      .whereNotNull('match_transaction_id')
      .where('amount_cents', row.amountCents)
    const ids = decided
      .filter(
        (entry) =>
          entry.resolution !== 'auto_matched' ||
          effectiveRow(entry).matchTransactionId !== entry.matchTransactionId
      )
      .map((entry) => entry.matchTransactionId!)
    if (ids.length === 0) return null
    const legs = await Transaction.query({ client: trx })
      .where('household_id', row.householdId)
      .whereIn('id', ids)
      .where('account_id', row.accountId)
      .where('amount_cents', row.amountCents)
      .whereBetween('date', [
        addDays(row.date, -DAYS_BEFORE_PURCHASE),
        addDays(row.bankDate, DAYS_AFTER_POSTING),
      ])
      .whereIn(
        'transfer_id',
        Transaction.query({ client: trx })
          .where('household_id', row.householdId)
          .where('account_id', other.id)
          .whereNotNull('transfer_id')
          .select('transfer_id')
      )
      .orderBy('date')
      .orderBy('id')
      .forUpdate()
    for (const leg of legs) {
      if (!isHiddenFrom(leg, viewer) && (await this.holderOf(leg, row, trx)) === null) return leg
    }
    return null
  }

  /**
   * What already stands for this transfer's other side in the other
   * account: the bank row staging paired with this one, or one staging
   * paired with this one from the other side. A person may have changed or
   * confirmed either row since staging, so it is checked again:
   *
   * - one is open (`isOpenLegOf`): it becomes the other leg (never a second
   *   transfer when its own batch is confirmed later, whichever is confirmed
   *   first). Of several, the one the bank reference proves, else one a
   *   person decided, else the one this row names;
   * - one stands for a transfer already in the ledger: `followMatches` says
   *   what that leaves for this row;
   * - one that points back at this row (or the reference proves the pair) is
   *   something else, so this movement is already counted: 422
   *   `E_IMPORT_TRANSFER_CLAIMED`, naming it;
   * - else: no bank row of the upload is this leg (null), or one may be but
   *   only its own batch can say so (`stillAsks`).
   */
  protected async otherSide(
    row: ImportRow,
    other: Account,
    viewer: PrivacyViewer,
    trx: TransactionClientContract
  ): Promise<OtherSide | null> {
    const paired = await this.pairedRows(row, other.id, trx)
    const open = paired.find((candidate) => isOpenLegOf(candidate, row))
    if (open) return this.takeStaged(open, trx)
    for (const candidate of paired) {
      const found = await this.followMatches(candidate, row, other, viewer, trx)
      if (found !== null) return found
    }
    return null
  }

  /**
   * `partner`, the other account's bank row of `row`, is not open. Where it
   * is matched to a transfer with this account already in the ledger, that
   * transfer's leg here tells what is left for `row`:
   *
   * - no bank row holds it: `row` is its copy;
   * - another bank row of this account holds it: the two pairs are crossed
   *   (equal amounts, a typed transfer matched by one side of each). Both
   *   bank rows of that transfer are counted once, and what is left over is
   *   `row` and the holder's own partner: the same question again for that
   *   one. A holder with no partner in sight leaves nothing over, and `row`
   *   files with a leg of its own.
   *
   * So the ledger never holds more transfers than the bank's rows support.
   * A partner that is anything else (an expense, an income, a transfer with
   * a third account) refuses the transfer, when it is tied to its row. Only
   * the dates tie rows with no equal reference: a transfer with a third
   * account then says where that money came from, so it is another movement
   * and leaves nothing for `row`. One that still asks (`stillAsks`) leaves
   * nothing either: it keeps its question, and answered as this transfer
   * it takes the leg `row` files in its account.
   */
  protected async followMatches(
    partner: ImportRow,
    row: ImportRow,
    other: Account,
    viewer: PrivacyViewer,
    trx: TransactionClientContract
  ): Promise<OtherSide | null> {
    const seen = new Set<number>()
    let own = row
    let theirs: ImportRow | undefined = partner
    while (theirs !== undefined && !seen.has(theirs.id)) {
      seen.add(theirs.id)
      if (stillAsks(theirs, row) && !sameBankReference(theirs, own)) return null
      const here = await this.legHereOf(theirs, row, trx)
      if (here === 'third_account' && !sameBankReference(theirs, own)) return null
      if (here === null || here === 'third_account') {
        if (!isTied(theirs, own)) return null
        throw transferClaimed(row, other, await this.unlessHidden(theirs, viewer, trx))
      }
      const holder = await this.holderOf(here, row, trx)
      if (holder === null) return { waiting: here }
      own = holder
      const next: ImportRow[] = await this.pairedRows(holder, other.id, trx)
      const open = next.find((candidate) => isOpenLegOf(candidate, holder))
      if (open) return this.takeStaged(open, trx)
      theirs = next.find((candidate) => isTied(candidate, holder))
    }
    return null
  }

  /**
   * The bank rows of account `otherAccountId` tied to `row`, best first
   * (`pairingRank`): paired with it at staging, from either side (staging
   * pairs the two rows of an upload that carry one reference).
   */
  protected async pairedRows(
    row: ImportRow,
    otherAccountId: number,
    trx: TransactionClientContract
  ): Promise<ImportRow[]> {
    const rows = await ImportRow.query({ client: trx })
      .where('household_id', row.householdId)
      .where('account_id', otherAccountId)
      .whereNotIn('resolution', ['duplicate', 'superseded'])
      // Confirmed without a ledger row (ignored): it counts nowhere.
      .where((live) => live.whereNull('confirmed_at').orWhereNotNull('transaction_id'))
      .where((pair) => {
        pair.where('transfer_leg_hash', row.externalHash)
        if (row.transferLegHash !== null) pair.orWhere('external_hash', row.transferLegHash)
      })
      .orderBy('id')
      .forUpdate()
    return rows.sort((a, b) => pairingRank(a, row) - pairingRank(b, row))
  }

  /** An open bank row of the other account, settled as this transfer's other leg. */
  protected async takeStaged(leg: ImportRow, trx: TransactionClientContract): Promise<OtherSide> {
    if (leg.resolution !== 'transfer_leg') await this.settleAsLeg(leg, trx)
    return { staged: leg }
  }

  /**
   * The leg in `row`'s account of the transfer `theirs` stands for: the one
   * it was confirmed as, or the one its open match points at.
   * `third_account` when that transfer (or the one a person chose for it) is
   * with another account. Null when it stands for anything else.
   */
  protected async legHereOf(
    theirs: ImportRow,
    row: ImportRow,
    trx: TransactionClientContract
  ): Promise<Transaction | 'third_account' | null> {
    const effective = effectiveRow(theirs)
    if (theirs.transactionId === null && theirs.resolution === 'transfer_leg') {
      const chosen = effective.transferAccountId
      return chosen !== null && chosen !== row.accountId ? 'third_account' : null
    }
    const matched = theirs.resolution === 'auto_matched' ? effective.matchTransactionId : null
    const standsFor = theirs.transactionId ?? matched
    if (standsFor === null) return null
    const filed = await Transaction.query({ client: trx })
      .where('household_id', row.householdId)
      .where('id', standsFor)
      .first()
    if (!filed || filed.transferId === null) return null
    const here = await Transaction.query({ client: trx })
      .where('household_id', row.householdId)
      .where('transfer_id', filed.transferId)
      .where('account_id', row.accountId)
      .where('amount_cents', row.amountCents)
      .forUpdate()
      .first()
    return here ?? 'third_account'
  }

  /** The other bank row of `row`'s account that `leg` belongs to: confirmed, or matched in this batch. */
  protected async holderOf(
    leg: Transaction,
    row: ImportRow,
    trx: TransactionClientContract
  ): Promise<ImportRow | null> {
    const rows = await ImportRow.query({ client: trx })
      .where('household_id', row.householdId)
      .where('account_id', row.accountId)
      .whereNot('id', row.id)
      .where((holds) => {
        holds
          .where((confirmed) =>
            confirmed.where('transaction_id', leg.id).whereNot('resolution', 'superseded')
          )
          .orWhere((open) =>
            open
              .where('import_batch_id', row.importBatchId)
              .whereNull('confirmed_at')
              .where('resolution', 'auto_matched')
          )
      })
      .orderBy('id')
    return (
      rows.find(
        (entry) =>
          entry.transactionId === leg.id ||
          (entry.confirmedAt === null && effectiveRow(entry).matchTransactionId === leg.id)
      ) ?? null
    )
  }

  /** `row`, or null when the ledger row it is linked to is another member's private one. */
  protected async unlessHidden(
    row: ImportRow,
    viewer: PrivacyViewer,
    trx: TransactionClientContract
  ) {
    const linkedId = row.transactionId ?? effectiveRow(row).matchTransactionId
    if (linkedId === null) return row
    const linked = await Transaction.query({ client: trx })
      .where('household_id', row.householdId)
      .where('id', linkedId)
      .first()
    return linked && isHiddenFrom(linked, viewer) ? null : row
  }

  /** An undecided bank row of the upload taken as a confirmed transfer's other leg. */
  protected async settleAsLeg(row: ImportRow, trx: TransactionClientContract) {
    row.useTransaction(trx)
    row.merge({ resolution: 'transfer_leg' })
    await row.save()
    const batch = await ImportBatch.query({ client: trx })
      .where('household_id', row.householdId)
      .where('id', row.importBatchId)
      .firstOrFail()
    await this.bookkeeping.refreshCounts(batch, trx)
  }

  /** What the bank says about a movement, for the ledger row it becomes. */
  protected bankFields(row: ImportRow) {
    return {
      date: row.date,
      bankDate: row.bankDate,
      rawDescription: decodeHtmlEntities(row.descriptionRaw),
      cardSuffix: row.cardSuffix,
      status: row.isPending ? ('pending' as const) : ('cleared' as const),
      source: 'import' as const,
    }
  }

  protected async link(row: ImportRow, transactionId: number, trx?: TransactionClientContract) {
    if (trx) row.useTransaction(trx)
    row.merge({ transactionId, confirmedAt: DateTime.now() })
    await row.save()
  }

  /**
   * Rules from what was confirmed. A guess nobody looked at (a suggestion
   * under review, or a guessed transfer account, the person did not
   * change) teaches nothing; a person's explicit decisions come last so
   * they win over the guesses for the same merchant.
   *
   * An internal transfer that names its linked holder teaches no merchant
   * rule: it adds its account to the accounts that holder's transfers go
   * to (`linked_holder_accounts`, keyed by `linkedHolderKey`: the memo NAB
   * shows changes from one transfer to the next, the holder does not). It
   * teaches even when a rule proposed the account, since the bank's
   * generic `Linked Acc Trns` rule says nothing about the holder. The
   * holders the household knows, and the ones NAB's own memo names in this
   * batch, tell where a memo typed in capitals ends.
   */
  protected async learn(
    household: Household,
    actor: User,
    applied: Applied[],
    trx: TransactionClientContract
  ) {
    const decisions: Array<LearningDecision & { explicit: boolean }> = []
    const holders: LinkedHolderAccount[] = []
    const hits: number[] = []
    const answers: RuleAnswer[] = []
    const detailsOf = (row: ImportRow) => ({
      details: decodeHtmlEntities(row.descriptionRaw),
      nabCategory: row.nabCategory,
    })
    const holderKeys = await this.knownHolderKeys(
      household,
      applied.map(({ row }) => detailsOf(row)),
      trx
    )

    for (const { row, effective, action } of applied) {
      const ruleId = action === 'transfer' ? row.transferRuleId : row.suggestionRuleId
      if (ruleId !== null) hits.push(ruleId)
      // A person filed a row the rule proposed under an account: the answer to a claim's move.
      if (row.transferRuleId !== null && effective.decided && action === 'transfer') {
        answers.push({
          ruleId: row.transferRuleId,
          accountId: effective.transferAccountId!,
          learnedPattern: effective.learnRule ? row.merchantFullKey : null,
        })
      }
      if (action !== 'create' && action !== 'transfer') continue
      if (!effective.decided && row.suggestionNeedsReview && action === 'create') continue
      if (action === 'transfer' && isGuessedTransfer(row, effective)) continue

      const holderKey = action === 'transfer' ? linkedHolderKey(detailsOf(row), holderKeys) : null
      if (holderKey !== null) {
        if (effective.learnRule) {
          holders.push({ holderKey, accountId: effective.transferAccountId! })
        }
        continue
      }
      decisions.push({
        action,
        merchantFullKey: row.merchantFullKey,
        suggested: {
          categoryId: row.suggestedCategoryId,
          transferAccountId: row.suggestedTransferAccountId,
          paidByUserId: row.suggestedPaidByUserId,
          fromRule:
            action === 'transfer' ? row.transferSignal === 'rule' : row.suggestionSource === 'rule',
        },
        final: {
          categoryId:
            action === 'create' && effective.splits.length === 0 ? effective.categoryId : null,
          transferAccountId: action === 'transfer' ? effective.transferAccountId : null,
          paidByUserId: effective.paidByUserId,
        },
        learnRule: effective.learnRule,
        explicit: effective.decided,
      })
    }

    decisions.sort((a, b) => Number(a.explicit) - Number(b.explicit))
    const moved = await this.movedRules(household, answers, trx)
    await this.learner.learnFromImport(household, actor, decisions, trx)
    await this.holders.remember(household, holders, trx)
    await this.learner.recordHits(hits, trx)
    await this.settleMovedRules(moved, answers, trx)
  }

  /** The rules a claim moved (`retargeted_from_account_id`) among those `answers` name, as they were. */
  protected async movedRules(
    household: Household,
    answers: ReadonlyArray<{ ruleId: number }>,
    trx: TransactionClientContract
  ) {
    if (answers.length === 0) return []
    return MerchantRule.query({ client: trx })
      .where('household_id', household.id)
      .whereIn(
        'id',
        answers.map((answer) => answer.ruleId)
      )
      .whereNotNull('retargeted_from_account_id')
      .whereNotNull('transfer_account_id')
  }

  /**
   * A rule a claim moved stops asking only when a person files one of its
   * rows as a transfer: under one of the two accounts it offered (the new
   * one keeps the move, the old one undoes it), or under a third account
   * when that taught this very rule (learning on, and the row's full
   * merchant key is the rule's pattern: the rule now names that account, as
   * `learn` wrote it). A third account picked with `learnRule: false` is a
   * one-off, and one picked for a longer memo the rule only reached by its
   * base key (`Emergency (car)`) taught that memo its own rule: both leave
   * this one untouched. Ignoring the row, filing it as spending, a bulk
   * accept (it never sets an account on these rows) or a duplicate answer
   * nothing, and the rule keeps asking. The last answer of the batch wins.
   */
  protected async settleMovedRules(
    moved: readonly MerchantRule[],
    answers: readonly RuleAnswer[],
    trx: TransactionClientContract
  ) {
    for (const rule of moved) {
      const answer = [...answers]
        .reverse()
        .find(
          ({ ruleId, accountId, learnedPattern }) =>
            ruleId === rule.id &&
            (learnedPattern === rule.pattern ||
              accountId === rule.transferAccountId ||
              accountId === rule.retargetedFromAccountId)
        )
      if (!answer) continue
      await MerchantRule.query({ client: trx })
        .where('household_id', rule.householdId)
        .where('id', rule.id)
        .update({
          transfer_account_id: answer.accountId,
          retargeted_from_account_id: null,
          updated_at: new Date(),
        })
    }
  }

  /**
   * Runs a step of the confirm for `row`. A match that is no longer there
   * to take answers `E_IMPORT_MATCH_UNAVAILABLE` naming the row, instead of
   * a bare field error for the whole batch: a deleted transaction
   * (`database.exists`), or a leg another import already took (now in
   * another account, linked to that account's bank row). A person's pick
   * of the wrong account or amount keeps its own field error. The
   * transaction rolls everything back.
   */
  protected async namingTheRow<Result>(
    row: ImportRow,
    trx: TransactionClientContract,
    step: () => Promise<Result>
  ) {
    try {
      return await step()
    } catch (error) {
      if (
        error instanceof FieldError &&
        error.field === 'matchTransactionId' &&
        (error.rule === 'database.exists' ||
          (TAKEN_MATCH_RULES.has(error.rule) && (await this.takenByAnotherImport(row, trx))))
      ) {
        throw new ImportMatchUnavailable({
          rowId: row.id,
          row: row.rowIndex + 1,
          date: row.date,
          amountCents: row.amountCents,
        })
      }
      throw error
    }
  }

  /**
   * The row's match is the leg staging proposed (or a person picked before
   * this confirm), and that leg now sits in another account linked to that
   * account's bank row (another import): claimed there, no longer here. A
   * new pick at confirm is the person's own, never "taken".
   */
  protected async takenByAnotherImport(row: ImportRow, trx: TransactionClientContract) {
    const matchId = effectiveRow(row).matchTransactionId
    const saved = (row.$original['decision'] as ImportRow['decision'])?.matchTransactionId
    if (matchId === null || (matchId !== row.matchTransactionId && matchId !== saved)) return false
    const taken = await Transaction.query({ client: trx })
      .where('transactions.household_id', row.householdId)
      .where('transactions.id', matchId)
      .where('transactions.kind', 'transfer')
      .whereNot('transactions.account_id', row.accountId)
      .whereExists((bankRow) => {
        bankRow
          .from('import_rows')
          .where('import_rows.household_id', row.householdId)
          .whereColumn('import_rows.transaction_id', 'transactions.id')
          .whereColumn('import_rows.account_id', 'transactions.account_id')
          .whereNot('import_rows.import_batch_id', row.importBatchId)
          .whereNot('import_rows.resolution', 'superseded')
      })
      .select('transactions.id')
      .first()
    return taken !== null
  }

  /** Linked holder keys the household knows, plus those NAB's own memo names in `rows`. */
  protected async knownHolderKeys(
    household: Household,
    rows: readonly { details: string; nabCategory: string | null }[],
    trx: TransactionClientContract
  ) {
    const rules = await MerchantRule.query({ client: trx })
      .withScopes((scopes) => scopes.forHousehold(household))
      .where('match_type', 'merchant')
      .whereLike('pattern', `${LINKED_HOLDER_KEY_PREFIX}%`)
    return knownLinkedHolderKeys(
      rules.map((rule) => rule.toRule()),
      await this.holders.of(household, trx),
      rows
    )
  }
}

/** The bank wrote one reference on both rows: it proves they are one transfer. */
function sameBankReference(a: ImportRow, b: ImportRow): boolean {
  const [first, second] = [a, b].map((row) =>
    internalTransferReference(decodeHtmlEntities(row.descriptionRaw))
  )
  return first !== null && first === second
}

/** `paired` is `row`'s other side: it points back at it, or the bank reference proves it. */
function isTied(paired: ImportRow, row: ImportRow): boolean {
  return sameBankReference(paired, row) || paired.transferLegHash === row.externalHash
}

/**
 * `paired` (tied to `row` at staging) is still open and is a transfer with
 * `row`'s account: filed as such, or undecided with that transfer proposed
 * and the bank reference proving it is `row`'s other side. Without that
 * proof an undecided one waits for its own answer (`stillAsks`).
 */
function isOpenLegOf(paired: ImportRow, row: ImportRow): boolean {
  if (paired.confirmedAt !== null) return false
  const effective = effectiveRow(paired)
  if (paired.resolution === 'transfer_leg') return effective.transferAccountId === row.accountId
  return (
    paired.resolution === 'needs_confirmation' &&
    !effective.decided &&
    paired.suggestedTransferAccountId === row.accountId &&
    sameBankReference(paired, row)
  )
}

/**
 * `paired` still asks its own question: undecided, with `row`'s transfer
 * proposed and no match of its own. Confirming `row` never answers it.
 */
function stillAsks(paired: ImportRow, row: ImportRow): boolean {
  const effective = effectiveRow(paired)
  return (
    paired.confirmedAt === null &&
    paired.resolution === 'needs_confirmation' &&
    !effective.decided &&
    effective.matchTransactionId === null &&
    paired.suggestedTransferAccountId === row.accountId
  )
}

/** Which open leg goes first (lowest): proven, then decided by a person, then the one `row` names. */
function pairingRank(paired: ImportRow, row: ImportRow): number {
  return (
    (sameBankReference(paired, row) ? 0 : 4) +
    (paired.decidedAt !== null ? 0 : 2) +
    (paired.externalHash === row.transferLegHash ? 0 : 1)
  )
}

/** `row` refused because of `blocking` in `other` (null: private to the partner). */
function transferClaimed(row: ImportRow, other: Account, blocking: ImportRow | null) {
  return new ImportTransferClaimed({
    rowId: row.id,
    row: row.rowIndex + 1,
    date: row.date,
    amountCents: row.amountCents,
    otherAccountId: other.id,
    otherAccount: other.name,
    otherRow: blocking === null ? null : blocking.rowIndex + 1,
    otherDate: blocking === null ? null : blocking.date,
    isPrivate: blocking === null,
  })
}

/** Two rows linked to one transaction would count the bank twice (422 `claimed`). */
function assertOneRowPerMatch(selected: Applied[]) {
  const targets = selected
    .filter((entry) => entry.action === 'match')
    .map((entry) => entry.effective.matchTransactionId)
  if (new Set(targets).size !== targets.length) {
    throw new FieldError('matchTransactionId', 'claimed')
  }
}

/**
 * Kind, link and authorship of a transfer leg. `needsReview` when the other
 * account was the importer's guess and nobody checked it.
 */
function transferLeg(household: Household, transfer: Transfer, actor: User, needsReview: boolean) {
  return {
    householdId: household.id,
    kind: 'transfer' as const,
    transferId: transfer.id,
    source: 'import' as const,
    payee: null,
    description: null,
    categoryId: null,
    isSplit: false,
    needsReview,
    createdByUserId: actor.id,
    updatedByUserId: actor.id,
  }
}

/** The person's payee, else the rule's or model's, else the bank's merchant or text. */
function payeeOf(row: ImportRow, effective: EffectiveRow) {
  const payee = effective.payee ?? row.nabMerchant ?? row.descriptionNormalized
  return payee.trim().slice(0, 120) || null
}

/** Refusals of a pick that may mean another import took the leg (`takenByAnotherImport`). */
const TAKEN_MATCH_RULES = new Set(['sameAccount', 'amountMismatch'])
