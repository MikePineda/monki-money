import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { GOAL_STATUSES } from '@monkimoney/shared'
import { defineTool } from '#mcp/tool'
import { idArg, validated } from '#mcp/schemas'
import { listGoalsValidator } from '#validators/goals'
import GoalService from '#services/goals/goal_service'
import { goalSchema, projectGoals } from '#mcp/goal_projection'

const output = z.object({ goals: z.array(goalSchema) })

export const listGoals = defineTool({
  name: 'list_goals',
  access: 'read',
  title: 'Savings goals',
  description:
    "The household's savings goals with what is saved, what is missing, the monthly rate and when each is projected to be reached. Optionally one goal by id, or only one status.",
  input: z.object({
    status: z.enum(GOAL_STATUSES).optional(),
    goalId: idArg.optional().describe('Only this goal'),
  }),
  output,
  async run({ goalId, ...args }, ctx) {
    const filters = await validated(listGoalsValidator, args)
    const { household } = ctx.principal
    const service = await app.container.make(GoalService)
    const goals =
      goalId === undefined
        ? await service.list(household, { status: filters.status })
        : [await service.find(household, goalId)].filter(
            (goal) => filters.status === undefined || goal.status === filters.status
          )

    return { goals: await projectGoals(ctx, service, household, goals) }
  },
})
