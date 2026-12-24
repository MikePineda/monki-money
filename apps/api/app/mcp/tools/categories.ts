import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import Category from '#models/category'
import CategoryGroup from '#models/category_group'
import { CATEGORY_GROUP_KINDS } from '@monkimoney/shared'
import type { LucidModel, LucidRow } from '@adonisjs/lucid/types/model'
import { defineTool } from '#mcp/tool'
import { ToolError } from '#mcp/tool_errors'
import { idArg, validated } from '#mcp/schemas'
import type { ToolContext } from '#mcp/tool_context'
import { findInHousehold } from '#repositories/scoped'
import { reorderValidator } from '#validators/reorder'
import { changedEntity, entityWriteOutput } from '#mcp/entity_write'
import CategoryService from '#services/categories/category_service'
import CategoryGroupService from '#services/categories/category_group_service'
import AssistantWriteLog, {
  type AssistantWriteEntityType,
} from '#services/oauth/assistant_write_log'
import {
  createCategoryGroupValidator,
  createCategoryValidator,
  updateCategoryGroupValidator,
  updateCategoryValidator,
} from '#validators/categories'
import {
  categoryGroupProjection,
  categoryGroupSchema,
  categoryProjection,
  categorySchema,
  type CategoryGroupProjection,
  type CategoryProjection,
} from '#mcp/category_projection'
import type { AssistantWriteAction } from '#models/assistant_write'

/**
 * The categories screen's writes (`/categories`, `/category-groups`):
 * the same validators and services, any member may make them (like the
 * app), and each record changed leaves an `assistant_writes` row inside
 * the change's own database transaction. Nothing here deletes.
 */

const CONFIRM =
  'Confirm with the person before calling: it changes how the whole household sorts its money.'

const categoryOutput = entityWriteOutput(categorySchema)
const groupOutput = entityWriteOutput(categoryGroupSchema)

const nameArg = z.string().describe('1 to 80 characters')
const iconArg = z
  .string()
  .nullable()
  .describe(
    'Icon name: lowercase letters, digits and dashes (e.g. "shopping-cart"); null clears it'
  )

/** The service's `written` hook: one trace row per record it changed. */
function traced(
  ctx: ToolContext,
  tool: string,
  action: AssistantWriteAction,
  targetType: AssistantWriteEntityType
) {
  return {
    written: (trx: Parameters<typeof AssistantWriteLog.recordTargets>[0], ids: number[]) =>
      AssistantWriteLog.recordTargets(trx, {
        principal: ctx.principal,
        tool,
        action,
        targetType,
        targetIds: ids,
      }),
  }
}

function sameProjection(before: object, after: object) {
  return JSON.stringify(before) === JSON.stringify(after)
}

/** An edit's answer: changed, or skipped as `unchanged` when it changed nothing. */
function editAnswer<Projection extends { id: number; name: string }>(
  before: Projection,
  after: Projection,
  noun: string
) {
  if (sameProjection(before, after)) {
    return {
      changed: [],
      skipped: [{ id: after.id, reason: 'unchanged' }],
      message: `The ${noun} "${after.name}" was already like that: nothing changed.`,
    }
  }
  return {
    changed: [changedEntity(before, after)],
    skipped: [],
    message: `Updated the ${noun} "${after.name}".`,
  }
}

/** A reorder's answer: the records whose position moved; the others skipped as `unchanged`. */
function reorderAnswer<Projection extends { id: number }>(
  ids: number[],
  before: Map<number, Projection>,
  after: Map<number, Projection>,
  nouns: string
) {
  const changed = []
  const skipped = []
  for (const id of ids) {
    const was = before.get(id)!
    const now = after.get(id)!
    if (sameProjection(was, now)) skipped.push({ id, reason: 'unchanged' })
    else changed.push(changedEntity(was, now))
  }
  return {
    changed,
    skipped,
    message:
      changed.length === 0
        ? `The ${nouns} were already in that order: nothing changed.`
        : `Moved ${changed.length} of the ${ids.length} ${nouns} listed.`,
  }
}

/** The listed rows of the household, projected and keyed by id. */
async function projected<Model extends LucidModel, Projection>(
  model: Model,
  ctx: ToolContext,
  ids: number[],
  project: (row: InstanceType<Model> & LucidRow) => Projection
) {
  const rows = (await model
    .query()
    .where('household_id', ctx.principal.household.id)
    .whereIn('id', ids)) as Array<InstanceType<Model> & LucidRow>
  return new Map(rows.map((row) => [Number(row.$primaryKeyValue), project(row)]))
}

export const addCategory = defineTool({
  name: 'add_category',
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: false },
  title: 'Add a category',
  description: `Adds a category at the end of a category group (like the categories screen). ${CONFIRM} A repeat adds a second one: check list_categories first.`,
  input: z.object({
    categoryGroupId: idArg.describe('From list_categories'),
    name: nameArg,
    icon: iconArg.optional(),
    isHidden: z.boolean().optional().describe('Archived: kept but not offered'),
  }),
  output: categoryOutput,
  async run(args, ctx) {
    const input = await validated(createCategoryValidator, args)
    const service = await app.container.make(CategoryService)
    const { household, user } = ctx.principal
    const category = await service.create(
      household,
      user,
      input,
      traced(ctx, 'add_category', 'created', 'category')
    )
    const after = categoryProjection(category, ctx.i18n)
    return {
      changed: [changedEntity<CategoryProjection>(null, after)],
      skipped: [],
      message: `Added the category "${after.name}".`,
    }
  },
})

export const updateCategory = defineTool({
  name: 'update_category',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Edit a category',
  description: `Renames a category, moves it to another group (it goes last there), changes its icon, or archives/restores it (isHidden). Renaming a built-in category keeps the typed name from then on, in every language. ${CONFIRM}`,
  input: z.object({
    categoryId: idArg.describe('From list_categories'),
    categoryGroupId: idArg.optional().describe('Move it to this group (list_categories)'),
    name: nameArg.optional(),
    icon: iconArg.optional(),
    isHidden: z.boolean().optional().describe('true archives it, false restores it'),
  }),
  output: categoryOutput,
  async run({ categoryId, ...fields }, ctx) {
    if (Object.values(fields).every((value) => value === undefined)) {
      throw new ToolError('invalid_input', 'Invalid input: give at least one field to change.')
    }
    const { params, ...input } = await validated(updateCategoryValidator, {
      ...fields,
      params: { id: categoryId },
    })
    const service = await app.container.make(CategoryService)
    const { household } = ctx.principal
    const before = categoryProjection(
      await findInHousehold(Category, household, params.id),
      ctx.i18n
    )
    const category = await service.update(
      household,
      params.id,
      input,
      traced(ctx, 'update_category', 'updated', 'category')
    )
    return editAnswer(before, categoryProjection(category, ctx.i18n), 'category')
  },
})

export const reorderCategories = defineTool({
  name: 'reorder_categories',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Reorder categories',
  description: `Sets the order of categories inside their groups, like dragging them on the categories screen: position = place in categoryIds (first = top); categories not listed keep their position. ${CONFIRM}`,
  input: z.object({
    categoryIds: z
      .array(idArg)
      .min(1)
      .max(500)
      .describe('Category ids in the new order, each once (list_categories)'),
  }),
  output: categoryOutput,
  async run(args, ctx) {
    const { ids } = await validated(reorderValidator, { ids: args.categoryIds })
    const service = await app.container.make(CategoryService)
    const project = (row: Category) => categoryProjection(row, ctx.i18n)
    const before = await projected(Category, ctx, ids, project)
    await service.reorder(
      ctx.principal.household,
      ids,
      traced(ctx, 'reorder_categories', 'updated', 'category')
    )
    const after = await projected(Category, ctx, ids, project)
    return reorderAnswer<CategoryProjection>(ids, before, after, 'categories')
  },
})

export const addCategoryGroup = defineTool({
  name: 'add_category_group',
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: false },
  title: 'Add a category group',
  description: `Adds an empty category group at the end (expense unless kind says income). ${CONFIRM} A repeat adds a second one: check list_categories first.`,
  input: z.object({
    name: nameArg,
    kind: z
      .enum(CATEGORY_GROUP_KINDS)
      .optional()
      .describe('Whether its categories count as income or expense (default expense)'),
  }),
  output: groupOutput,
  async run(args, ctx) {
    const input = await validated(createCategoryGroupValidator, args)
    const service = await app.container.make(CategoryGroupService)
    const group = await service.create(
      ctx.principal.household,
      input,
      traced(ctx, 'add_category_group', 'created', 'category_group')
    )
    const after = categoryGroupProjection(group, ctx.i18n)
    return {
      changed: [changedEntity<CategoryGroupProjection>(null, after)],
      skipped: [],
      message: `Added the category group "${after.name}".`,
    }
  },
})

export const updateCategoryGroup = defineTool({
  name: 'update_category_group',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Edit a category group',
  description: `Renames a category group or archives/restores it (isHidden). Renaming a built-in group keeps the typed name from then on, in every language. Its kind cannot change. ${CONFIRM}`,
  input: z.object({
    groupId: idArg.describe('From list_categories'),
    name: nameArg.optional(),
    isHidden: z.boolean().optional().describe('true archives it, false restores it'),
  }),
  output: groupOutput,
  async run({ groupId, ...fields }, ctx) {
    if (Object.values(fields).every((value) => value === undefined)) {
      throw new ToolError('invalid_input', 'Invalid input: give at least one field to change.')
    }
    const { params, ...input } = await validated(updateCategoryGroupValidator, {
      ...fields,
      params: { id: groupId },
    })
    const service = await app.container.make(CategoryGroupService)
    const { household } = ctx.principal
    const before = categoryGroupProjection(
      await findInHousehold(CategoryGroup, household, params.id),
      ctx.i18n
    )
    const group = await service.update(
      household,
      params.id,
      input,
      traced(ctx, 'update_category_group', 'updated', 'category_group')
    )
    return editAnswer(before, categoryGroupProjection(group, ctx.i18n), 'category group')
  },
})

export const reorderCategoryGroups = defineTool({
  name: 'reorder_category_groups',
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Reorder category groups',
  description: `Sets the order of the category groups, like the categories screen: position = place in groupIds (first = top); groups not listed keep their position. ${CONFIRM}`,
  input: z.object({
    groupIds: z
      .array(idArg)
      .min(1)
      .max(500)
      .describe('Category group ids in the new order, each once (list_categories)'),
  }),
  output: groupOutput,
  async run(args, ctx) {
    const { ids } = await validated(reorderValidator, { ids: args.groupIds })
    const service = await app.container.make(CategoryGroupService)
    const project = (row: CategoryGroup) => categoryGroupProjection(row, ctx.i18n)
    const before = await projected(CategoryGroup, ctx, ids, project)
    await service.reorder(
      ctx.principal.household,
      ids,
      traced(ctx, 'reorder_category_groups', 'updated', 'category_group')
    )
    const after = await projected(CategoryGroup, ctx, ids, project)
    return reorderAnswer<CategoryGroupProjection>(ids, before, after, 'category groups')
  },
})
