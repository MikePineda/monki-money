import { inject } from '@adonisjs/core'
import Account from '#models/account'
import Category from '#models/category'
import ImportRow from '#models/import_row'
import ImportBatch from '#models/import_batch'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import { addDays } from '#domain/importing/iso_days'
import { canonicalInstitution } from '#domain/importing/institutions'
import type { PayerContext } from '#domain/importing/paid_by'
import { bankTransferSignal } from '#domain/importing/linked_accounts'
import { decodeHtmlEntities } from '#importers/html_entities'
import { internalTransferReference } from '#importers/nab/transfer_reference'
import {
  DAYS_AFTER_POSTING,
  DAYS_BEFORE_PURCHASE,
  PROVEN_LEG_SLACK_DAYS,
} from '#domain/importing/matcher'
import CandidatesRepository, { type MatchCandidate } from '#repositories/candidates_repository'
import LinkedHolders from '#services/imports/linked_holders'
import ParkedLegs from '#services/imports/parked_legs'
import { householdIdOf, type HouseholdRef } from '#models/mixins/household_scoped'
import type {
  CandidateTx,
  HouseholdAccount,
  LinkedHolderAccount,
  MerchantRule as RuleValue,
  ResolverContext,
  StagedRow,
  TransferLeg,
} from '#domain/importing/types'

/**
 * Loads, as plain values, what the pure import pipeline needs from the
 * database (app/domain/importing): rules, categories, accounts, payers,
 * stored hashes, match candidates and the other legs of possible transfers.
 */
@inject()
export default class ImportContextLoader {
  constructor(
    protected candidates: CandidatesRepository,
    protected holders: LinkedHolders,
    protected parked: ParkedLegs
  ) {}

  async rules(household: HouseholdRef): Promise<RuleValue[]> {
    const rules = await MerchantRule.query().withScopes((scopes) => scopes.forHousehold(household))
    return rules.map((rule) => rule.toRule())
  }

  /** Every account of the household, for the counterpart of internal transfers. */
  async accounts(household: HouseholdRef): Promise<HouseholdAccount[]> {
    const accounts = await Account.query()
      .withScopes((scopes) => scopes.forHousehold(household))
      .select('id', 'institution', 'kind', 'is_active', 'owner_user_id', 'opening_balance_date')
      .orderBy('id')
    return accounts.map((account) => ({
      id: account.id,
      institution: account.institution,
      kind: account.kind,
      isActive: account.isActive,
      ownerUserId: account.ownerUserId,
      openingBalanceDate: account.openingBalanceDate,
    }))
  }

  /**
   * Accounts with a confirmed import: a batch that completed, or one whose
   * rows already reached the ledger (an unattended partial confirm).
   */
  async importedAccountIds(household: HouseholdRef): Promise<Set<number>> {
    const batches = await ImportBatch.query()
      .withScopes((scopes) => scopes.forHousehold(household))
      .where((confirmed) =>
        confirmed.where('status', 'completed').orWhereExists((applied) => {
          applied
            .from('import_rows')
            .whereColumn('import_rows.import_batch_id', 'import_batches.id')
            .where('import_rows.household_id', householdIdOf(household))
            .whereNotNull('import_rows.transaction_id')
        })
      )
      .distinct('account_id')
    return new Set(batches.map((batch) => batch.accountId))
  }

  /** The accounts each linked holder's internal transfers were confirmed to. */
  linkedHolders(household: HouseholdRef): Promise<LinkedHolderAccount[]> {
    return this.holders.of(household)
  }

  async categoryIdBySlug(household: HouseholdRef): Promise<Map<string, number>> {
    const categories = await Category.query()
      .withScopes((scopes) => scopes.forHousehold(household))
      .select('id', 'slug')
    return new Map(categories.map((category) => [category.slug, category.id]))
  }

  /**
   * Who paid an imported row of `account` (cards preloaded): its owner for
   * a personal account, else the card holder; a joint account's row
   * without a card (transfers, BPAY, salary) is joint.
   */
  payers(account: Account): PayerContext {
    return {
      accountOwnerUserId: account.ownerUserId,
      cardOwners: new Map(
        account.cards
          .filter((card) => card.userId !== null)
          .map((card) => [card.cardSuffix, card.userId!])
      ),
      fallbackUserId: null,
    }
  }

  /**
   * `external_hash` values of `rows` already imported for the account (any
   * resolution but `duplicate`: a listed duplicate is a copy, never the
   * bank row itself), each with the ledger row it became (null while
   * ignored or never confirmed). A re-upload's duplicates point at it.
   */
  async existingHashes(
    household: HouseholdRef,
    accountId: number,
    rows: readonly StagedRow[]
  ): Promise<Map<string, number | null>> {
    const hashes = [...new Set(rows.map((row) => row.externalHash))]
    const stored = new Map<string, number | null>()
    for (let offset = 0; offset < hashes.length; offset += 1000) {
      const found = await ImportRow.query()
        .withScopes((scopes) => scopes.forHousehold(household))
        .where('account_id', accountId)
        .whereIn('external_hash', hashes.slice(offset, offset + 1000))
        .whereNot('resolution', 'duplicate')
        .select('external_hash', 'transaction_id')
      for (const row of found) stored.set(row.externalHash, row.transactionId)
    }
    return stored
  }

  /**
   * The resolver context of one account's rows. `otherStaged` are the new
   * rows of the household's other accounts in the same upload: they may be
   * the other leg of a transfer before reaching the ledger.
   */
  async context(
    household: HouseholdRef,
    accountId: number,
    rows: readonly StagedRow[],
    options: {
      existingHashes: ReadonlySet<string>
      rules: readonly RuleValue[]
      accounts: readonly HouseholdAccount[]
      linkedHolders: readonly LinkedHolderAccount[]
      importedAccountIds: ReadonlySet<number>
      /** The file's bank (its importer): a leg parked at another bank needs the reference's proof. */
      bank: string
      otherStaged: readonly StagedRow[]
      /** The person uploading: only their own private rows may be a transfer leg. */
      actorId: number
    }
  ): Promise<ResolverContext> {
    if (rows.length === 0) {
      return {
        existingHashes: options.existingHashes,
        candidates: [],
        transferLegs: [],
        rules: options.rules,
        accounts: options.accounts,
        linkedHolders: options.linkedHolders,
        importedAccountIds: options.importedAccountIds,
      }
    }
    const dates = rows.map((row) => row.date).sort()
    const bankDates = rows.map((row) => row.bankDate).sort()
    const from = dates[0] < bankDates[0] ? dates[0] : bankDates[0]
    const to = bankDates.at(-1)! > dates.at(-1)! ? bankDates.at(-1)! : dates.at(-1)!

    const candidateWindow = {
      from: addDays(from, -DAYS_BEFORE_PURCHASE),
      to: addDays(to, DAYS_AFTER_POSTING),
    }
    // Transfer legs (this account's, parked or in the other accounts) load a
    // week wider: the bank may date one side of its transfer days later, and
    // the reference, not the date, proves it.
    const slackWindow = {
      from: addDays(candidateWindow.from, -PROVEN_LEG_SLACK_DAYS),
      to: addDays(candidateWindow.to, PROVEN_LEG_SLACK_DAYS),
    }
    const [loadedCandidates, parkedLegs, ledgerLegs] = await Promise.all([
      this.candidates.forImport(household, { accountId, ...slackWindow }),
      // Wider than the match window: a leg the bank reference proves matches on any nearby date.
      this.parked
        .query(household, accountId)
        .whereBetween('transactions.date', [slackWindow.from, slackWindow.to])
        .select('transactions.*')
        .orderBy('transactions.date')
        .orderBy('transactions.id'),
      this.ledgerLegs(household, accountId, options.actorId, {
        from: addDays(from, -PROVEN_LEG_SLACK_DAYS),
        to: addDays(to, PROVEN_LEG_SLACK_DAYS),
      }),
    ])
    const candidates = loadedCandidates.filter(
      (candidate) =>
        candidate.kind === 'transfer' ||
        (candidate.date >= candidateWindow.from && candidate.date <= candidateWindow.to)
    )

    // Bank rows too: their reference and signal are the proof `TransferProofStep` reads.
    const stagedLegs: TransferLeg[] = options.otherStaged.map((row) => ({
      accountId: row.accountId,
      amountCents: row.amountCents,
      date: row.date,
      transactionId: null,
      externalHash: row.externalHash,
      bankRow: {
        reference: row.transferReference ?? null,
        internalTransfer: bankTransferSignal(row) !== null,
      },
    }))

    const proven = await this.parked.provenSides(household, [
      ...candidates.filter((candidate) => candidate.kind === 'transfer').map(({ id }) => id),
      ...parkedLegs.map((leg) => leg.id),
    ])
    const withProof = (candidate: CandidateTx): CandidateTx =>
      candidate.transferLeg
        ? { ...candidate, provenReference: proven.get(candidate.id)?.reference ?? null }
        : candidate
    // A parked leg the bank reference proves is offered wherever it sits; one
    // nothing proves is offered to a person only at the file's own bank.
    const references = new Set(rows.flatMap((row) => row.transferReference ?? []))
    const bank = canonicalInstitution(options.bank)
    const offered = parkedLegs.filter((leg) => {
      const reference = proven.get(leg.id)?.reference ?? null
      if (reference !== null && references.has(reference)) return true
      const parkedIn = options.accounts.find((account) => account.id === leg.accountId)
      return canonicalInstitution(parkedIn?.institution) === bank
    })

    return {
      existingHashes: options.existingHashes,
      candidates: [
        ...candidates.map(toCandidateTx),
        ...offered.map((leg) => parkedCandidate(leg, accountId)),
      ].map(withProof),
      transferLegs: [...ledgerLegs, ...stagedLegs],
      rules: options.rules,
      accounts: options.accounts,
      linkedHolders: options.linkedHolders,
      importedAccountIds: options.importedAccountIds,
    }
  }

  /**
   * Movements in the household's other accounts that may be the other side
   * of a transfer: standalone expenses/income (a row already linked to a
   * transfer has its other leg). Another member's private row is never
   * offered: turning it into a leg would expose and rewrite it. Neither is a
   * payslip's row: its amount belongs to the payslip. Each carries what its
   * own account's bank row says (`bankRow`), the proof `TransferProofStep`
   * reads before a row pairs with it.
   */
  protected async ledgerLegs(
    household: HouseholdRef,
    accountId: number,
    actorId: number,
    window: { from: string; to: string }
  ): Promise<TransferLeg[]> {
    const rows = await Transaction.query()
      .where('household_id', householdIdOf(household))
      .whereNot('account_id', accountId)
      .whereNot('kind', 'transfer')
      .whereNull('payslip_id')
      .where((visible) =>
        visible
          .where('is_private', false)
          .orWhereRaw('COALESCE(paid_by_user_id, created_by_user_id) = ?', [actorId])
      )
      .whereBetween('date', [window.from, window.to])
      .select('id', 'account_id', 'amount_cents', 'date')
      .orderBy('date')
      .orderBy('id')
    const bankRows = await this.ownBankRows(
      household,
      rows.map((row) => row.id)
    )
    return rows.map((row) => ({
      accountId: row.accountId,
      amountCents: row.amountCents,
      date: row.date,
      transactionId: row.id,
      externalHash: null,
      bankRow: bankRows.get(row.id) ?? null,
    }))
  }

  /**
   * The bank row each ledger row came from in its own account (a row the
   * bank still shows as pending loses to its posted copy): its reference
   * and whether the bank called it an internal transfer.
   */
  protected async ownBankRows(
    household: HouseholdRef,
    transactionIds: readonly number[]
  ): Promise<Map<number, { reference: string | null; internalTransfer: boolean }>> {
    const found = new Map<number, { reference: string | null; internalTransfer: boolean }>()
    for (let offset = 0; offset < transactionIds.length; offset += 1000) {
      const rows = await ImportRow.query()
        .withScopes((scopes) => scopes.forHousehold(household))
        .join('transactions', (join) =>
          join
            .on('transactions.id', '=', 'import_rows.transaction_id')
            .andOn('transactions.account_id', '=', 'import_rows.account_id')
        )
        .whereIn('import_rows.transaction_id', transactionIds.slice(offset, offset + 1000))
        .whereNot('import_rows.resolution', 'superseded')
        .orderBy('import_rows.is_pending', 'desc')
        .orderBy('import_rows.id')
        .select('import_rows.*')
      for (const row of rows) {
        const details = decodeHtmlEntities(row.descriptionRaw)
        found.set(row.transactionId!, {
          reference: internalTransferReference(details),
          internalTransfer: bankTransferSignal({ details, nabCategory: row.nabCategory }) !== null,
        })
      }
    }
    return found
  }
}

/**
 * A ledger row as the matcher sees it. Rows linked to a bank row still
 * pending (an import, or a hand entry matched while pending) are pending
 * imports for the matcher, so their posted copy upgrades them. A row this
 * account's bank never showed is a hand entry: that includes the other leg
 * of a transfer created while importing another account (`source = import`,
 * unlinked here).
 */
function toCandidateTx(candidate: MatchCandidate): CandidateTx {
  const base = {
    id: candidate.id,
    accountId: candidate.accountId,
    amountCents: candidate.amountCents,
    date: candidate.date,
    payee: candidate.payee,
    description: candidate.description ?? candidate.rawDescription,
    cardSuffix: candidate.cardSuffix,
    paidByUserId: candidate.paidByUserId,
    transferLeg: candidate.kind === 'transfer',
  }
  if (candidate.linkedToPendingRow) return { ...base, source: 'import', status: 'pending' }
  return {
    ...base,
    source: candidate.source === 'import' ? 'manual' : candidate.source,
    status: candidate.status,
  }
}

/**
 * A leg filed under another account of the same bank (`ParkedLegs`), as the
 * matcher sees it: a transfer leg of the importing account, which the
 * confirm moves here when the bank row claims it.
 */
function parkedCandidate(leg: Transaction, accountId: number): CandidateTx {
  return {
    id: leg.id,
    accountId,
    amountCents: leg.amountCents,
    date: leg.date,
    payee: null,
    description: null,
    cardSuffix: null,
    paidByUserId: leg.paidByUserId,
    source: 'manual',
    status: leg.status,
    transferLeg: true,
    parkedInAccountId: leg.accountId,
  }
}
