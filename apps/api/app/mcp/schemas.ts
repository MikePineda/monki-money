import * as z from 'zod'
import { CATEGORY_GROUP_KINDS } from '@monkimoney/shared'
import { moneySchema, type MoneyFormatter } from '#mcp/money'
import type { CategoryDirectory, PeopleDirectory } from '#mcp/directory'
import type { CategoryLine, PersonLine } from '#domain/reports/month_summary'

/**
 * Shapes shared by several tools. Input schemas describe the arguments to
 * the model; the exact rules stay the API's own validators (`validated`),
 * so a tool accepts exactly what its endpoint accepts.
 */

export const monthArg = z
  .string()
  .regex(/^\d{4}-\d{2}$/)
  .describe("Calendar month 'YYYY-MM'")

export const dateArg = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("Calendar date 'YYYY-MM-DD'")

export const idArg = z.number().int().positive()

/** An ISO 4217 code, required: an empty one would skip the currency checks. */
export const currencyArg = z.string().regex(/^[A-Za-z]{3}$/)

/** Runs one of the API's validators over the tool arguments (failures become `invalid_input`). */
export function validated<Output>(
  validator: { validate(data: unknown): Promise<Output> },
  data: Record<string, unknown>
): Promise<Output> {
  return validator.validate(data)
}

export const flow = z.enum(CATEGORY_GROUP_KINDS)

export const categoryLineSchema = z.object({
  bucket: z
    .enum(['category', 'uncategorized', 'private'])
    .describe('`private`: a partner’s private purchases, amount only'),
  categoryId: z.number().nullable(),
  name: z.string().nullable(),
  groupId: z.number().nullable(),
  groupName: z.string().nullable(),
  kind: flow,
  amount: moneySchema,
  count: z.number().int(),
})

export function categoryLine(
  line: CategoryLine,
  categories: CategoryDirectory,
  money: MoneyFormatter
): z.input<typeof categoryLineSchema> {
  const category = line.bucket === 'category' ? categories.category(line.categoryId) : null
  return {
    bucket: line.bucket,
    categoryId: line.categoryId,
    name: category?.name ?? null,
    groupId: line.groupId,
    groupName: category?.groupName ?? categories.group(line.groupId)?.name ?? null,
    kind: line.kind,
    amount: money(line.amountCents),
    count: line.count,
  }
}

export const personLineSchema = z.object({
  bucket: z.enum(['member', 'joint']).describe('`joint`: paid by both (no single payer)'),
  userId: z.number().nullable(),
  name: z.string().nullable(),
  income: moneySchema,
  expenses: moneySchema,
  net: moneySchema,
})

export function personLine(
  line: PersonLine,
  people: PeopleDirectory,
  money: MoneyFormatter
): z.input<typeof personLineSchema> {
  return {
    bucket: line.bucket,
    userId: line.userId,
    name: people.name(line.userId),
    income: money(line.incomeCents),
    expenses: money(line.expenseCents),
    net: money(line.netCents),
  }
}
