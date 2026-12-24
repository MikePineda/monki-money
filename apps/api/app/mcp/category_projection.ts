import * as z from 'zod'
import { flow } from '#mcp/schemas'
import type { I18n } from '@adonisjs/i18n'
import type Category from '#models/category'
import type CategoryGroup from '#models/category_group'
import CategoryTransformer from '#transformers/category_transformer'
import CategoryGroupTransformer from '#transformers/category_group_transformer'

/**
 * Categories and category groups as the tools show them: the fields of
 * `list_categories` (names in the reader's language, through the same
 * transformers as `GET /categories`), plus, for the write tools, what they
 * can change (the group, the icon, the position). Never the slug, the
 * creator or anything else the read does not show.
 */

export const categorySummarySchema = z.object({
  id: z.number(),
  name: z.string(),
  isHidden: z.boolean(),
})

export const categoryGroupSummarySchema = z.object({
  id: z.number(),
  name: z.string(),
  kind: flow.describe('Whether its categories count as income or expense'),
  isHidden: z.boolean(),
})

export const categorySchema = categorySummarySchema.extend({
  groupId: z.number().describe('Its category group (list_categories)'),
  icon: z.string().nullable(),
  position: z.number().int().describe('Order inside its group, 0 = first'),
})

export const categoryGroupSchema = categoryGroupSummarySchema.extend({
  position: z.number().int().describe('Order among the groups, 0 = first'),
})

export type CategoryProjection = z.infer<typeof categorySchema>
export type CategoryGroupProjection = z.infer<typeof categoryGroupSchema>

export function categoryProjection(category: Category, i18n: I18n): CategoryProjection {
  const named = new CategoryTransformer(category, i18n).toObject()
  return {
    id: named.id,
    name: named.name,
    isHidden: named.isHidden,
    groupId: named.categoryGroupId,
    icon: named.icon,
    position: named.sortOrder,
  }
}

export function categoryGroupProjection(group: CategoryGroup, i18n: I18n): CategoryGroupProjection {
  const named = new CategoryGroupTransformer(group, i18n).toObject()
  return {
    id: named.id,
    name: named.name,
    kind: named.kind,
    isHidden: named.isHidden,
    position: named.sortOrder,
  }
}
