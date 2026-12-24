import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { GOAL_STATUSES } from '@monkimoney/shared'
import SavingsGoal from '#models/savings_goal'
import { defineTool } from '#mcp/tool'
import type { ToolContext } from '#mcp/tool_context'
import { ToolError } from '#mcp/tool_errors'
import { GoalTracksAccount } from '#exceptions/errors'
import { dateArg, idArg, validated } from '#mcp/schemas'
import { reorderValidator } from '#validators/reorder'
import GoalService from '#services/goals/goal_service'
import GoalTransformer from '#transformers/goal_transformer'
import { changedEntity, entityWriteOutput } from '#mcp/entity_write'
import { positionSchema } from '#mcp/position_projection'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import {
  contributionSchema,
  goalSchema,
  projectContribution,
  projectGoal,
} from '#mcp/goal_projection'
import {
  createGoalContributionValidator,
  createGoalValidator,
  updateGoalValidator,
} from '#validators/goals'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** Why `update_goal` left a goal as it was. */
export const GOAL_UNCHANGED = 'It already is like that: nothing changed.'

/** Why `reorder_goals` left a goal where it was. */
export const SAME_POSITION = 'Already in this position.'

/** A contribution to a goal that saves through an account (the web answers 409). */
export const GOAL_TRACKS_ACCOUNT_MESSAGE =
  "This goal tracks an account: what it has saved is that account's balance, so it takes no contributions."

const goalFields = {
  targetDate: dateArg.nullable().optional().describe('null clears it'),
  startingCents: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Saved before monkimoney knew (goals without an account)'),
  monthlyContributionCents: z
    .number()
    .int()
    .min(0)
    .nullable()
    .optional()
    .describe("null: use the household's 3-month average net"),
  accountId: idArg
    .nullable()
    .optional()
    .describe('Savings account whose cleared balance is the saved amount (from get_overview)'),
  userId: idArg
    .nullable()
    .optional()
    .describe('The person it belongs to (from get_overview); null = the household'),
}

/** The goal of the household locked for the rest of `trx`, or `not_found`. */
async function lockedGoal(ctx: ToolContext, goalId: number, trx: TransactionClientContract) {
  const goal = await SavingsGoal.query({ client: trx })
    .where('household_id', ctx.principal.household.id)
    .where('id', goalId)
    .forUpdate()
    .first()
  if (!goal) throw ToolError.notFound()
  return goal
}

/** What a person set on the goal (its fields as the app answers them, minus the timestamps). */
function setFields(goal: SavingsGoal) {
  const fields: Record<string, unknown> = new GoalTransformer(goal).toObject()
  return JSON.stringify(
    Object.entries(fields).filter(([key]) => key !== 'createdAt' && key !== 'updatedAt')
  )
}

/** POST /goals through its validator and `GoalService.create`. */
export const addGoal = defineTool({
  name: 'add_goal',
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: false },
  title: 'Add a savings goal',
  description:
    'Adds a savings goal, as the app does: a name and a target, optionally a target date, a monthly contribution, the savings account it tracks and the person it belongs to. Each call adds a new goal: check list_goals first.',
  input: z.object({
    name: z.string().min(1).max(80),
    targetCents: z.number().int().positive().describe('Positive integer cents'),
    ...goalFields,
  }),
  output: entityWriteOutput(goalSchema),
  async run(args, ctx) {
    const payload = await validated(createGoalValidator, args)
    const { household, user } = ctx.principal
    const service = await app.container.make(GoalService)

    const goal = await db.transaction(async (trx) => {
      const created = await service.create(household, user, payload, { trx })
      await AssistantWriteLog.recordTargets(trx, {
        principal: ctx.principal,
        tool: 'add_goal',
        action: 'created',
        targetType: 'goal',
        targetIds: [created.id],
      })
      return created
    })

    const after = await projectGoal(ctx, service, household, goal)
    return {
      changed: [changedEntity(null, after)],
      skipped: [],
      message: `Added the goal "${after.name}".`,
    }
  },
})

/** PATCH /goals/:id through its validator and `GoalService.update`. */
export const updateGoal = defineTool({
  name: 'update_goal',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update a savings goal',
  description:
    "Changes a savings goal, as the app's goal editor does: only the fields given change. status `reached` marks it reached (keeps the first date it was), `active` reopens it, `archived` puts it away.",
  input: z.object({
    goalId: idArg.describe('From list_goals'),
    name: z.string().min(1).max(80).optional(),
    targetCents: z.number().int().positive().optional().describe('Positive integer cents'),
    ...goalFields,
    status: z.enum(GOAL_STATUSES).optional(),
  }),
  output: entityWriteOutput(goalSchema),
  async run({ goalId, ...fields }, ctx) {
    const { params, ...payload } = await validated(updateGoalValidator, {
      params: { id: goalId },
      ...fields,
    })
    const { household } = ctx.principal
    const service = await app.container.make(GoalService)

    const { before, goal } = await db.transaction(async (trx) => {
      const locked = await lockedGoal(ctx, params.id, trx)
      const seen = await projectGoal(ctx, service, household, locked)
      const updated = await service.update(household, params.id, payload, { trx })
      const changed = setFields(locked) !== setFields(updated)
      if (changed) {
        await AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: 'update_goal',
          action: 'updated',
          targetType: 'goal',
          targetIds: [updated.id],
        })
      }
      return { before: changed ? seen : null, goal: updated }
    })

    const after = await projectGoal(ctx, service, household, goal)
    if (before === null) {
      return {
        changed: [],
        skipped: [{ id: after.id, reason: GOAL_UNCHANGED }],
        message: `The goal "${after.name}" already was like that.`,
      }
    }
    return {
      changed: [changedEntity(before, after)],
      skipped: [],
      message: `Updated the goal "${after.name}".`,
    }
  },
})

/** PUT /goals/reorder through its validator and `GoalService.reorder`. */
export const reorderGoals = defineTool({
  name: 'reorder_goals',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Reorder savings goals',
  description:
    'Sets the order the goals are shown in, as dragging them in the app does: goalIds is the new order, first = top; goals left out keep their place. Confirm the order with the person before calling.',
  input: z.object({
    goalIds: z
      .array(idArg)
      .min(1)
      .max(500)
      .describe('Every goal id in the new order, first = top (from list_goals)'),
  }),
  output: entityWriteOutput(positionSchema),
  async run(args, ctx) {
    const { ids } = await validated(reorderValidator, { ids: args.goalIds })
    const { household } = ctx.principal
    const service = await app.container.make(GoalService)

    // Where each one was: the shared reorder moves only those whose place changes.
    const goals = await SavingsGoal.query()
      .where('household_id', household.id)
      .whereIn('id', ids)
      .orderBy('id')
    if (goals.length !== ids.length) throw ToolError.notFound()
    const byId = new Map(goals.map((goal) => [goal.id, goal]))

    let moved: number[] = []
    await service.reorder(household, ids, {
      written: async (trx, movedIds) => {
        moved = movedIds
        await AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: 'reorder_goals',
          action: 'updated',
          targetType: 'goal',
          targetIds: movedIds,
        })
      },
    })

    const at = (id: number, position: number) => ({
      id,
      name: byId.get(id)!.name,
      position,
    })
    return {
      changed: moved.map((id) =>
        changedEntity(at(id, byId.get(id)!.sortOrder), at(id, ids.indexOf(id)))
      ),
      skipped: ids.filter((id) => !moved.includes(id)).map((id) => ({ id, reason: SAME_POSITION })),
      message:
        moved.length === 0
          ? 'The goals already were in this order.'
          : `Moved ${moved.length} ${moved.length === 1 ? 'goal' : 'goals'}.`,
    }
  },
})

/** POST /goals/:id/contributions through its validator and `GoalService.contribute`. */
export const addGoalContribution = defineTool({
  name: 'add_goal_contribution',
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: false },
  title: 'Add a goal contribution',
  description:
    'Logs money put into (positive) or taken out of (negative) a savings goal that has no account, as the app does; a goal that tracks an account saves through that account and takes none. Each call adds a new entry. Answers the entry and the goal after it.',
  input: z.object({
    goalId: idArg.describe('From list_goals'),
    amountCents: z
      .number()
      .int()
      .refine((cents) => cents !== 0, 'Not 0')
      .describe('Integer cents, not 0: positive put in, negative taken out'),
    date: dateArg.describe("Today or earlier, in the household's time zone"),
    memo: z.string().max(140).nullable().optional(),
  }),
  output: entityWriteOutput(contributionSchema, { goal: goalSchema }),
  async run({ goalId, ...fields }, ctx) {
    const { params, ...payload } = await validated(createGoalContributionValidator, {
      params: { id: goalId },
      ...fields,
    })
    const { household, user } = ctx.principal
    const service = await app.container.make(GoalService)

    const contribution = await db
      .transaction(async (trx) => {
        await lockedGoal(ctx, params.id, trx)
        const created = await service.contribute(household, user, params.id, payload, { trx })
        await AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: 'add_goal_contribution',
          action: 'created',
          targetType: 'goal_contribution',
          targetIds: [created.id],
        })
        return created
      })
      .catch((error) => {
        if (error instanceof GoalTracksAccount) {
          throw new ToolError('invalid_input', GOAL_TRACKS_ACCOUNT_MESSAGE)
        }
        throw error
      })

    const goal = await projectGoal(ctx, service, household, await service.find(household, goalId))
    const after = projectContribution(ctx, contribution)
    return {
      changed: [changedEntity(null, after)],
      skipped: [],
      message: `Logged ${after.amount.text} on the goal "${goal.name}".`,
      goal,
    }
  },
})
