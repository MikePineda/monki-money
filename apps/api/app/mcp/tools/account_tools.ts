import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { ACCOUNT_KINDS } from '@monkimoney/shared'
import Account from '#models/account'
import { defineTool } from '#mcp/tool'
import type { ToolContext } from '#mcp/tool_context'
import { ToolError } from '#mcp/tool_errors'
import { AccountLimitReached } from '#exceptions/errors'
import { currencyArg, dateArg, idArg, validated } from '#mcp/schemas'
import { reorderValidator } from '#validators/reorder'
import AccountService from '#services/accounts/account_service'
import { lastBankDates } from '#services/accounts/last_bank_dates'
import AccountTransformer from '#transformers/account_transformer'
import { changedEntity, entityWriteOutput } from '#mcp/entity_write'
import { positionSchema } from '#mcp/position_projection'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { accountSchema, cardSchema, projectAccount, projectCard } from '#mcp/account_projection'
import {
  addCardValidator,
  createAccountValidator,
  updateAccountValidator,
} from '#validators/accounts'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** Why `update_account` left an account as it was. */
export const ACCOUNT_UNCHANGED = 'It already is like that: nothing changed.'

/** Why `reorder_accounts` left an account where it was. */
export const SAME_POSITION = 'Already in this position.'

/** The plan's account limit (the web answers 402). */
export const ACCOUNT_LIMIT_MESSAGE =
  "The household's plan allows no more accounts: nothing was added."

const accountFields = {
  institution: z.string().max(40).nullable().optional().describe('The bank, e.g. "Example Bank"'),
  ownerUserId: idArg
    .nullable()
    .optional()
    .describe('The person it belongs to (from get_overview); null = joint'),
  externalAccountNumber: z
    .string()
    .min(1)
    .max(64)
    .nullable()
    .optional()
    .describe(
      'The number bank exports carry, so imports find the account. Stored, never shown back'
    ),
  openingBalanceCents: z
    .number()
    .int()
    .optional()
    .describe('Integer cents: the balance at the end of openingBalanceDate'),
  openingBalanceDate: dateArg.nullable().optional(),
}

/** The account of the household locked for the rest of `trx`, or `not_found`. */
async function lockedAccount(ctx: ToolContext, accountId: number, trx: TransactionClientContract) {
  const account = await Account.query({ client: trx })
    .where('household_id', ctx.principal.household.id)
    .where('id', accountId)
    .forUpdate()
    .first()
  if (!account) throw ToolError.notFound()
  return account
}

/** What a person set on the account (as the app answers it, minus cards and balances). */
function setFields(account: Account) {
  const fields: Record<string, unknown> = new AccountTransformer(account).toObject()
  const derived = new Set(['cards', 'clearedBalanceCents', 'availableBalanceCents'])
  return JSON.stringify(Object.entries(fields).filter(([key]) => !derived.has(key)))
}

/** POST /accounts through its validator and `AccountService.create`. */
export const addAccount = defineTool({
  name: 'add_account',
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: false },
  title: 'Add an account',
  description:
    "Adds a bank account, card, wallet or other account to the household, as the app's account settings do. Each call adds a new account: check get_overview first, and confirm with the person before calling.",
  input: z.object({
    name: z.string().min(1).max(80),
    kind: z.enum(ACCOUNT_KINDS),
    currencyCode: currencyArg
      .optional()
      .describe("ISO 4217; default the household's currency. It cannot be changed later"),
    ...accountFields,
  }),
  output: entityWriteOutput(accountSchema),
  async run(args, ctx) {
    const payload = await validated(createAccountValidator, args)
    const { household, user } = ctx.principal
    const service = await app.container.make(AccountService)

    const { account, balances } = await db
      .transaction(async (trx) => {
        const created = await service.create(household, user, payload, { trx })
        await AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: 'add_account',
          action: 'created',
          targetType: 'account',
          targetIds: [created.account.id],
        })
        return created
      })
      .catch((error) => {
        if (error instanceof AccountLimitReached) {
          throw new ToolError('invalid_input', ACCOUNT_LIMIT_MESSAGE)
        }
        throw error
      })

    const after = projectAccount(ctx, account, balances, new Map())
    return {
      changed: [changedEntity(null, after)],
      skipped: [],
      message: `Added the account "${after.name}".`,
    }
  },
})

/** PATCH /accounts/:id through its validator and `AccountService.update`. */
export const updateAccount = defineTool({
  name: 'update_account',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update an account',
  description:
    "Changes an account, as the app's account editor does: only the fields given change. isActive false archives it (its history stays), true restores it. Confirm with the person before calling.",
  input: z.object({
    accountId: idArg.describe('From get_overview'),
    name: z.string().min(1).max(80).optional(),
    kind: z.enum(ACCOUNT_KINDS).optional(),
    ...accountFields,
    isActive: z.boolean().optional(),
  }),
  output: entityWriteOutput(accountSchema),
  async run({ accountId, ...fields }, ctx) {
    const { params, ...payload } = await validated(updateAccountValidator, {
      params: { id: accountId },
      ...fields,
    })
    const { household } = ctx.principal
    const service = await app.container.make(AccountService)

    const { locked, before, after } = await db.transaction(async (trx) => {
      const row = await lockedAccount(ctx, params.id, trx)
      const seen = await service.find(household, row.id, trx)
      const updated = await service.update(household, row.id, payload, { trx })
      if (setFields(row) !== setFields(updated.account)) {
        await AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: 'update_account',
          action: 'updated',
          targetType: 'account',
          targetIds: [row.id],
        })
      }
      return { locked: row, before: seen, after: updated }
    })

    const bankDates = await lastBankDates(household)
    const shown = projectAccount(ctx, after.account, after.balances, bankDates)
    if (setFields(locked) === setFields(after.account)) {
      return {
        changed: [],
        skipped: [{ id: shown.id, reason: ACCOUNT_UNCHANGED }],
        message: `The account "${shown.name}" already was like that.`,
      }
    }
    return {
      changed: [
        changedEntity(projectAccount(ctx, before.account, before.balances, bankDates), shown),
      ],
      skipped: [],
      message: `Updated the account "${shown.name}".`,
    }
  },
})

/** PUT /accounts/reorder through its validator and `AccountService.reorder`. */
export const reorderAccounts = defineTool({
  name: 'reorder_accounts',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Reorder accounts',
  description:
    'Sets the order the accounts are shown in, as dragging them in the app does: accountIds is the new order, first = top; accounts left out keep their place. Confirm the order with the person before calling.',
  input: z.object({
    accountIds: z
      .array(idArg)
      .min(1)
      .max(500)
      .describe('Every account id in the new order, first = top (from get_overview)'),
  }),
  output: entityWriteOutput(positionSchema),
  async run(args, ctx) {
    const { ids } = await validated(reorderValidator, { ids: args.accountIds })
    const { household } = ctx.principal
    const service = await app.container.make(AccountService)

    // Where each one was: the shared reorder moves only those whose place changes.
    const accounts = await Account.query()
      .where('household_id', household.id)
      .whereIn('id', ids)
      .orderBy('id')
    if (accounts.length !== ids.length) throw ToolError.notFound()
    const byId = new Map(accounts.map((account) => [account.id, account]))

    let moved: number[] = []
    await service.reorder(household, ids, {
      written: async (trx, movedIds) => {
        moved = movedIds
        await AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: 'reorder_accounts',
          action: 'updated',
          targetType: 'account',
          targetIds: movedIds,
        })
      },
    })

    const at = (id: number, position: number) => ({ id, name: byId.get(id)!.name, position })
    return {
      changed: moved.map((id) =>
        changedEntity(at(id, byId.get(id)!.sortOrder), at(id, ids.indexOf(id)))
      ),
      skipped: ids.filter((id) => !moved.includes(id)).map((id) => ({ id, reason: SAME_POSITION })),
      message:
        moved.length === 0
          ? 'The accounts already were in this order.'
          : `Moved ${moved.length} ${moved.length === 1 ? 'account' : 'accounts'}.`,
    }
  },
})

/** POST /accounts/:id/cards through its validator and `AccountService.addCard`. */
export const addAccountCard = defineTool({
  name: 'add_account_card',
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: true },
  title: 'Add a card to an account',
  description:
    "Adds a card to an account by the last characters printed on it, as the app's account settings do, so imported rows that carry them are put down to the card's person. A suffix the account already has is refused. The answer never repeats the suffix. Confirm with the person before calling.",
  input: z.object({
    accountId: idArg.describe('From get_overview'),
    cardSuffix: z
      .string()
      .regex(/^[A-Za-z0-9]{2,8}$/)
      .describe('The last 2 to 8 letters or digits printed on the card, never the full number'),
    userId: idArg
      .nullable()
      .optional()
      .describe('Who uses the card (from get_overview); null = unassigned'),
    label: z.string().max(60).nullable().optional(),
  }),
  output: entityWriteOutput(cardSchema),
  async run({ accountId, ...fields }, ctx) {
    const { params, ...payload } = await validated(addCardValidator, {
      params: { id: accountId },
      ...fields,
    })
    const { household } = ctx.principal
    const service = await app.container.make(AccountService)

    const card = await db.transaction(async (trx) => {
      await lockedAccount(ctx, params.id, trx)
      const created = await service.addCard(household, params.id, payload, { trx })
      await AssistantWriteLog.recordTargets(trx, {
        principal: ctx.principal,
        tool: 'add_account_card',
        action: 'created',
        targetType: 'account_card',
        targetIds: [created.id],
      })
      return created
    })

    return {
      changed: [changedEntity(null, projectCard(card))],
      skipped: [],
      message: card.label ? `Added the card "${card.label}".` : 'Added the card.',
    }
  },
})
