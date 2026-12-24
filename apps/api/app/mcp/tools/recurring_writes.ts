import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { RECURRING_CADENCES, RECURRING_STATUSES } from '@monkimoney/shared'
import { defineTool } from '#mcp/tool'
import { NothingChanged } from '#mcp/ledger_edit'
import RecurringItem from '#models/recurring_item'
import { findInHousehold } from '#repositories/scoped'
import { dateArg, idArg, validated } from '#mcp/schemas'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import RecurringService from '#services/recurring/recurring_service'
import { changedEntity, entityWriteOutput } from '#mcp/entity_write'
import { createRecurringValidator, updateRecurringValidator } from '#validators/recurring'
import {
  recurringItemSchema,
  recurringProjector,
  type RecurringItemProjection,
} from '#mcp/tools/list_recurring'

/**
 * Recurring payments: what the web's form and its detect button do
 * (`POST /recurring`, `PATCH /recurring/:id`, `POST /recurring/detect`),
 * with the same validators and `RecurringService`. Items answer in the
 * `list_recurring` shape (never the merchant key); the merchant key of a
 * suggestion is not an input either (the suggestions are a web-only list).
 */

const recurringWriteOutput = entityWriteOutput(recurringItemSchema)

const fields = {
  payee: z.string().min(1).max(120).describe('Name shown for it'),
  cadence: z.enum(RECURRING_CADENCES),
  amountCents: z
    .number()
    .int()
    .positive()
    .describe('Typical amount of one payment, positive cents'),
  nextExpectedDate: dateArg.describe("Next payment, 'YYYY-MM-DD'"),
  categoryId: idArg.nullable().optional().describe('From list_categories'),
  accountId: idArg.nullable().optional().describe('From get_overview'),
  paidByUserId: idArg.nullable().optional().describe('A person from get_overview; null = joint'),
}

function same(a: RecurringItemProjection, b: RecurringItemProjection) {
  return JSON.stringify(a) === JSON.stringify(b)
}

const ADD_RECURRING = 'add_recurring'

export const addRecurring = defineTool({
  name: ADD_RECURRING,
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: true },
  title: 'Add a recurring payment',
  description:
    'Adds a recurring payment (a bill, a subscription, rent) to track, like the form in the app. A payment of about the same amount already tracked under the same name is refused as taken.',
  input: z.object(fields),
  output: recurringWriteOutput,
  async run(args, ctx) {
    const payload = await validated(createRecurringValidator, {
      payee: args.payee,
      cadence: args.cadence,
      amountCents: args.amountCents,
      nextExpectedDate: args.nextExpectedDate,
      categoryId: args.categoryId,
      accountId: args.accountId,
      paidByUserId: args.paidByUserId,
    })
    const [service, project] = await Promise.all([
      app.container.make(RecurringService),
      recurringProjector(ctx),
    ])
    const item = await service.create(ctx.principal.household, payload, {
      written: (trx, created) =>
        AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: ADD_RECURRING,
          action: 'created',
          targetType: 'recurring',
          targetIds: [created.id],
        }),
    })
    return {
      changed: [changedEntity(null, project(item))],
      skipped: [],
      message: 'Recurring payment added.',
    }
  },
})

const UPDATE_RECURRING = 'update_recurring'

export const updateRecurring = defineTool({
  name: UPDATE_RECURRING,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update a recurring payment',
  description:
    'Changes the fields given on one recurring payment (from list_recurring); the rest stay. status pauses (`paused`), resumes (`active`) or dismisses it. Detection keeps what is changed here.',
  input: z.object({
    recurringId: idArg.describe('From list_recurring'),
    payee: fields.payee.optional(),
    cadence: fields.cadence.optional(),
    amountCents: fields.amountCents.optional(),
    nextExpectedDate: fields.nextExpectedDate.optional(),
    categoryId: fields.categoryId,
    accountId: fields.accountId,
    paidByUserId: fields.paidByUserId,
    status: z.enum(RECURRING_STATUSES).optional(),
  }),
  output: recurringWriteOutput,
  async run(args, ctx) {
    const { params, ...payload } = await validated(updateRecurringValidator, {
      params: { id: args.recurringId },
      payee: args.payee,
      cadence: args.cadence,
      amountCents: args.amountCents,
      nextExpectedDate: args.nextExpectedDate,
      categoryId: args.categoryId,
      accountId: args.accountId,
      paidByUserId: args.paidByUserId,
      status: args.status,
    })
    const { household } = ctx.principal
    const [service, project] = await Promise.all([
      app.container.make(RecurringService),
      recurringProjector(ctx),
    ])
    const before = project(await findInHousehold(RecurringItem, household, params.id))

    let item: RecurringItem
    try {
      item = await service.update(household, params.id, payload, {
        async written(trx, saved) {
          // Same values: roll back, or the save would still mark them as a
          // person's edit (detection then stops refreshing them).
          if (same(before, project(saved))) throw new NothingChanged()
          await AssistantWriteLog.recordTargets(trx, {
            principal: ctx.principal,
            tool: UPDATE_RECURRING,
            action: 'updated',
            targetType: 'recurring',
            targetIds: [saved.id],
          })
        },
      })
    } catch (error) {
      if (!(error instanceof NothingChanged)) throw error
      return {
        changed: [],
        skipped: [{ id: params.id, reason: 'unchanged' }],
        message: 'It already had these values: nothing changed.',
      }
    }
    const after = project(item)
    return {
      changed: [changedEntity(before, after)],
      skipped: [],
      message: 'Recurring payment updated.',
    }
  },
})

const DETECT_RECURRING = 'detect_recurring'

export const detectRecurring = defineTool({
  name: DETECT_RECURRING,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Detect recurring payments',
  description:
    "Runs the app's recurring-payment detection over the last twelve months (two years for yearly bills), like its Detect button: adds the patterns it finds, refreshes detected items and pauses those whose payments stopped. It never brings back a dismissed item nor overwrites what a person changed. Running it again right after changes nothing.",
  input: z.object({}),
  output: entityWriteOutput(recurringItemSchema, {
    created: z.number().int(),
    updated: z.number().int(),
  }),
  async run(_args, ctx) {
    const [service, project] = await Promise.all([
      app.container.make(RecurringService),
      recurringProjector(ctx),
    ])
    const before = new Map<number, RecurringItemProjection>()
    const changed: ReturnType<typeof changedEntity<RecurringItemProjection>>[] = []

    const result = await service.detect(ctx.principal.household, {
      async locked(_trx, items) {
        for (const item of items) before.set(item.id, project(item))
      },
      async written(trx, { created, updated }) {
        for (const item of created) changed.push(changedEntity(null, project(item)))
        for (const item of updated) {
          changed.push(changedEntity(before.get(item.id) ?? null, project(item)))
        }
        const trace = (action: 'created' | 'updated', items: RecurringItem[]) =>
          AssistantWriteLog.recordTargets(trx, {
            principal: ctx.principal,
            tool: DETECT_RECURRING,
            action,
            targetType: 'recurring',
            targetIds: items.map((item) => item.id),
          })
        await trace('created', created)
        await trace('updated', updated)
      },
    })
    return {
      changed,
      skipped: [],
      created: result.created,
      updated: result.updated,
      message:
        result.created + result.updated === 0
          ? 'Nothing new: the recurring payments are up to date.'
          : `Added ${result.created} and updated ${result.updated} recurring payments.`,
    }
  },
})
