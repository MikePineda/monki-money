import app from '@adonisjs/core/services/app'
import type { CategoryGroupKind, MemberRole } from '@monkimoney/shared'
import type { ToolContext } from '#mcp/tool_context'
import { householdPeople } from '#services/auth/current_session'
import CategoryTransformer from '#transformers/category_transformer'
import CategoryGroupService from '#services/categories/category_group_service'
import CategoryGroupTransformer from '#transformers/category_group_transformer'
import MemberSummaryTransformer from '#transformers/member_summary_transformer'

/**
 * Names for the ids the reports answer, in the reader's language: the
 * same transformers as `GET /categories?tree=1` and `GET /auth/me` (no
 * email), read once per tool call.
 */

export interface GroupName {
  id: number
  name: string
  kind: CategoryGroupKind
  isHidden: boolean
}

export interface CategoryName {
  id: number
  name: string
  groupId: number
  groupName: string
  kind: CategoryGroupKind
  isHidden: boolean
}

export async function categoryDirectory(ctx: ToolContext) {
  const service = await app.container.make(CategoryGroupService)
  const groups = await service.tree(ctx.principal.household)
  const tree = groups.map((group) => {
    const named = new CategoryGroupTransformer(group, ctx.i18n).toObject()
    return {
      group: { id: named.id, name: named.name, kind: named.kind, isHidden: named.isHidden },
      categories: group.categories.map((category) => {
        const entry = new CategoryTransformer(category, ctx.i18n).toObject()
        return {
          id: entry.id,
          name: entry.name,
          groupId: named.id,
          groupName: named.name,
          kind: named.kind,
          isHidden: entry.isHidden,
        }
      }),
    }
  })
  const groupsById = new Map<number, GroupName>(tree.map((node) => [node.group.id, node.group]))
  const categoriesById = new Map<number, CategoryName>(
    tree.flatMap((node) => node.categories.map((category) => [category.id, category] as const))
  )
  return {
    tree,
    group: (id: number | null) => (id === null ? null : (groupsById.get(id) ?? null)),
    category: (id: number | null) => (id === null ? null : (categoriesById.get(id) ?? null)),
  }
}

export type CategoryDirectory = Awaited<ReturnType<typeof categoryDirectory>>

export interface PersonName {
  userId: number
  name: string
  color: string | null
  role: MemberRole
  you: boolean
}

/** The current members as `GET /auth/me` lists them, the reader flagged as `you`. */
export async function peopleDirectory(ctx: ToolContext) {
  const { members } = await householdPeople(ctx.principal.user, ctx.principal.household)
  const people: PersonName[] = members.map((member) => {
    const summary = new MemberSummaryTransformer(member).toObject()
    return {
      userId: summary.id,
      name: summary.displayName,
      color: summary.color,
      role: summary.role,
      you: summary.id === ctx.principal.user.id,
    }
  })
  const byId = new Map(people.map((person) => [person.userId, person]))
  return {
    people,
    /** A member's name; null for joint (no payer) or someone who left. */
    name: (userId: number | null) => (userId === null ? null : (byId.get(userId)?.name ?? null)),
  }
}

export type PeopleDirectory = Awaited<ReturnType<typeof peopleDirectory>>
