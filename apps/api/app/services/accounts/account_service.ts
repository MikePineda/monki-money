import type User from '#models/user'
import Account from '#models/account'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import AccountCard from '#models/account_card'
import ImportBatch from '#models/import_batch'
import type Household from '#models/household'
import { entitlementsFor } from '#config/plans'
import { AccountInUse, AccountLimitReached } from '#exceptions/errors'
import { FieldError } from '#exceptions/field_error'
import { findInHousehold } from '#repositories/scoped'
import AccountUsage from '#services/accounts/account_usage'
import { nextSortOrder, reorder } from '#services/sort_order'
import AccountBalances from '#services/accounts/account_balances'
import ImportArchive from '#services/imports/import_archive'
import { assertMemberOf } from '#services/households/membership_lookup'
import type { AddCardInput, CreateAccountInput, UpdateAccountInput } from '#services/accounts/dto'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Optional for every write: `trx` runs it (and the read of what it
 * answers) inside the caller's transaction (the MCP tools write their
 * trace in it); without one it commits alone.
 */
export interface AccountWriteOptions {
  trx?: TransactionClientContract
}

/**
 * Accounts of the current household. Every lookup is household-scoped
 * (another household's id = 404) and every user id in the input must be a
 * member (422).
 */
@inject()
export default class AccountService {
  constructor(
    protected usage: AccountUsage,
    protected balances: AccountBalances,
    protected archive: ImportArchive
  ) {}

  async list(household: Household) {
    const accounts = await Account.query()
      .withScopes((scopes) => scopes.forHousehold(household))
      .preload('cards', (cards) => cards.orderBy('id'))
      .orderBy('sort_order')
      .orderBy('id')
    return { accounts, balances: await this.balances.forAccounts(accounts) }
  }

  /** The account with its cards and balances; read inside `trx` when one is given. */
  async find(household: Household, accountId: number, trx?: TransactionClientContract) {
    const account = await findInHousehold(Account, household, accountId, trx)
    await account.load('cards', (cards) => cards.orderBy('id'))
    return { account, balances: await this.balances.forAccounts([account], trx) }
  }

  async create(
    household: Household,
    creator: User,
    input: CreateAccountInput,
    { trx }: AccountWriteOptions = {}
  ) {
    await this.assertValid(household, input)
    await this.assertRoomForAnotherAccount(household)

    const account = await Account.create(
      {
        householdId: household.id,
        name: input.name,
        kind: input.kind,
        institution: input.institution ?? null,
        ownerUserId: input.ownerUserId ?? null,
        currencyCode: input.currencyCode ?? household.currencyCode,
        externalAccountNumber: input.externalAccountNumber ?? null,
        openingBalanceCents: input.openingBalanceCents ?? 0,
        openingBalanceDate: input.openingBalanceDate ?? null,
        isActive: input.isActive ?? true,
        sortOrder: await nextSortOrder('accounts', { household_id: household.id }, trx),
        createdByUserId: creator.id,
      },
      { client: trx }
    )
    return this.find(household, account.id, trx)
  }

  async update(
    household: Household,
    accountId: number,
    input: UpdateAccountInput,
    { trx }: AccountWriteOptions = {}
  ) {
    const account = await findInHousehold(Account, household, accountId, trx)
    await this.assertValid(household, input, account.id)

    account.merge(
      Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))
    )
    await account.save()
    return this.find(household, account.id, trx)
  }

  /**
   * Locks the account, counts what references it and deletes it in one DB
   * transaction: a ledger row being saved at the same time either commits
   * first (and is counted: 409) or waits and then fails its own FK check.
   * Its import batches go with it (FK cascade); once that commits, so do
   * their archived CSVs (best effort: one the bucket keeps is left for
   * `node ace storage:sweep-imports`).
   */
  async delete(household: Household, accountId: number) {
    const archived = await db.transaction(async (trx) => {
      const account = await Account.query({ client: trx })
        .where('household_id', household.id)
        .where('id', accountId)
        .forUpdate()
        .firstOrFail()
      if ((await this.usage.referenceCount(account, trx)) > 0) throw new AccountInUse()
      const batches = await ImportBatch.query({ client: trx })
        .where('account_id', account.id)
        .whereNotNull('file_path')
        .select('file_path')
      await account.delete()
      return batches.map((batch) => batch.filePath!)
    })
    await this.archive.discard(archived)
  }

  /** `options.written(trx, movedIds)` runs inside the reorder's transaction (the shared `reorder`). */
  async reorder(household: Household, ids: number[], options: Parameters<typeof reorder>[3] = {}) {
    await reorder(Account, household, ids, options)
  }

  async addCard(
    household: Household,
    accountId: number,
    input: AddCardInput,
    { trx }: AccountWriteOptions = {}
  ) {
    const account = await findInHousehold(Account, household, accountId, trx)
    if (input.userId) await assertMemberOf(household, input.userId, 'userId')

    const taken = await AccountCard.query({ client: trx })
      .where('account_id', account.id)
      .where('card_suffix', input.cardSuffix)
      .first()
    if (taken) throw new FieldError('cardSuffix', 'taken')

    return AccountCard.create(
      {
        accountId: account.id,
        cardSuffix: input.cardSuffix,
        userId: input.userId ?? null,
        label: input.label ?? null,
      },
      { client: trx }
    )
  }

  async removeCard(household: Household, accountId: number, cardId: number) {
    const account = await findInHousehold(Account, household, accountId)
    const card = await AccountCard.query()
      .where('account_id', account.id)
      .where('id', cardId)
      .firstOrFail()
    await card.delete()
  }

  /** Plan limit (`config/plans.ts`): 402 when the household has no room left. */
  protected async assertRoomForAnotherAccount(household: Household) {
    const accounts = await Account.query()
      .withScopes((scopes) => scopes.forHousehold(household))
      .count('* as total')
      .firstOrFail()
    if (Number(accounts.$extras['total']) >= entitlementsFor(household.plan).maxAccounts) {
      throw new AccountLimitReached()
    }
  }

  protected async assertValid(household: Household, input: UpdateAccountInput, accountId?: number) {
    if (input.ownerUserId) await assertMemberOf(household, input.ownerUserId, 'ownerUserId')

    if (input.externalAccountNumber) {
      const query = Account.query()
        .withScopes((scopes) => scopes.forHousehold(household))
        .where('external_account_number', input.externalAccountNumber)
      if (accountId) query.whereNot('id', accountId)
      if (await query.first()) throw new FieldError('externalAccountNumber', 'taken')
    }
  }
}
