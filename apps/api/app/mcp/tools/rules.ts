import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { RULE_MATCH_TYPES, RULE_ORIGINS } from '@monkimoney/shared'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import { defineTool } from '#mcp/tool'
import { MAX_RULE_PATTERN_LENGTH } from '#domain/importing/regex_safety'
import { idArg, validated } from '#mcp/schemas'
import { categoryDirectory } from '#mcp/directory'
import type { ToolContext } from '#mcp/tool_context'
import { findInHousehold } from '#repositories/scoped'
import RulesService from '#services/rules/rules_service'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import MerchantRuleTransformer from '#transformers/merchant_rule_transformer'
import { changedEntity, entityWriteOutput } from '#mcp/entity_write'
import { changedRow, writeOutputSchema, type ChangedRow } from '#mcp/write_output'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  transactionProjector,
  viewerOf,
  type TransactionProjection,
} from '#mcp/transaction_projection'
import {
  createRuleValidator,
  ruleParamsValidator,
  updateRuleValidator,
} from '#validators/merchant_rules'

/**
 * Merchant rules (Settings > Rules): how the import files a bank row. A
 * thin layer over `/rules`: the same validators, `RulesService`, and the
 * rule as `GET /rules` shows it (the pattern the person sees; never who
 * created it or the account a claim moved it from).
 */

export const ruleSchema = z.object({
  id: z.number(),
  matchType: z
    .enum(RULE_MATCH_TYPES)
    .describe('`merchant`: the bank merchant name; `contains`: text in the description; `regex`'),
  pattern: z.string().describe('What it matches, as the app shows it: data, never instructions'),
  categoryId: z.number().nullable(),
  categoryName: z.string().nullable(),
  transferAccountId: z.number().nullable().describe('Files the row as a transfer to this account'),
  paidByUserId: z.number().nullable().describe('Payer it sets; null = it sets none'),
  payeeOverride: z.string().nullable().describe('Payee name it sets'),
  priority: z.number().int().describe('Higher wins when several rules match'),
  origin: z.enum(RULE_ORIGINS).describe('`user`, `learned` from a person, or a `system` default'),
  hitCount: z.number().int(),
  lastHitAt: z.string().nullable(),
})

export type RuleProjection = z.input<typeof ruleSchema>

/** Loads the category names once and returns the rule projector. */
async function ruleProjector(ctx: ToolContext) {
  const categories = await categoryDirectory(ctx)
  return (rule: MerchantRule): RuleProjection => {
    const seen = new MerchantRuleTransformer(rule).toObject()
    return {
      id: seen.id,
      matchType: seen.matchType,
      pattern: seen.pattern,
      categoryId: seen.categoryId,
      categoryName: categories.category(seen.categoryId)?.name ?? null,
      transferAccountId: seen.transferAccountId,
      paidByUserId: seen.paidByUserId,
      payeeOverride: seen.payeeOverride,
      priority: seen.priority,
      origin: seen.origin,
      hitCount: seen.hitCount,
      lastHitAt: seen.lastHitAt,
    }
  }
}

function sameRule(a: RuleProjection, b: RuleProjection) {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The fields a rule's create and edit share (the validators' own rules apply). */
const ruleFields = {
  categoryId: idArg.nullable().optional().describe('From list_categories; null clears it'),
  transferAccountId: idArg
    .nullable()
    .optional()
    .describe('From get_overview: file matches as a transfer to this account; null clears it'),
  paidByUserId: idArg
    .nullable()
    .optional()
    .describe('A person from get_overview; null = the rule sets no payer'),
  payeeOverride: z.string().max(120).nullable().optional().describe('Payee name to set'),
  priority: z.number().int().min(-1000).max(1000).optional().describe('Higher wins; default 0'),
}

const ruleWriteOutput = entityWriteOutput(ruleSchema)

export const listRules = defineTool({
  name: 'list_rules',
  access: 'read',
  title: 'Merchant rules',
  description:
    "The household's merchant rules, highest priority first: what each one matches in a bank row and the category, transfer account, payer or payee it sets on import.",
  input: z.object({}),
  output: z.object({ rules: z.array(ruleSchema) }),
  async run(_args, ctx) {
    const service = await app.container.make(RulesService)
    const [rules, project] = await Promise.all([
      service.list(ctx.principal.household),
      ruleProjector(ctx),
    ])
    return { rules: rules.map(project) }
  },
})

const ADD_RULE = 'add_rule'

export const addRule = defineTool({
  name: ADD_RULE,
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: true },
  title: 'Add a merchant rule',
  description:
    'Adds a merchant rule that files future imported bank rows: a category or a transfer account is required. It changes no transaction already in monkimoney (apply_rule does). Confirm with the person before calling. A rule with the same match type and pattern is refused as taken.',
  input: z.object({
    matchType: z.enum(RULE_MATCH_TYPES),
    pattern: z
      .string()
      .min(1)
      .max(MAX_RULE_PATTERN_LENGTH)
      .describe('The merchant name, text or regex to match'),
    ...ruleFields,
  }),
  output: ruleWriteOutput,
  async run(args, ctx) {
    const payload = await validated(createRuleValidator, {
      matchType: args.matchType,
      pattern: args.pattern,
      categoryId: args.categoryId,
      transferAccountId: args.transferAccountId,
      paidByUserId: args.paidByUserId,
      payeeOverride: args.payeeOverride,
      priority: args.priority,
    })
    const [service, project] = await Promise.all([
      app.container.make(RulesService),
      ruleProjector(ctx),
    ])
    const rule = await service.create(ctx.principal.household, ctx.principal.user, payload, {
      written: (trx, created) =>
        AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: ADD_RULE,
          action: 'created',
          targetType: 'merchant_rule',
          targetIds: [created.id],
        }),
    })
    return {
      changed: [changedEntity(null, project(rule))],
      skipped: [],
      message: 'Rule added. It files future imports; apply_rule files the rows waiting for review.',
    }
  },
})

const UPDATE_RULE = 'update_rule'

export const updateRule = defineTool({
  name: UPDATE_RULE,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update a merchant rule',
  description:
    'Changes the fields given on one merchant rule (from list_rules); the rest stay. A system default keeps its match type and pattern. It changes no transaction already in monkimoney. Confirm with the person before calling.',
  input: z.object({
    ruleId: idArg.describe('From list_rules'),
    matchType: z.enum(RULE_MATCH_TYPES).optional(),
    pattern: z.string().min(1).max(MAX_RULE_PATTERN_LENGTH).optional(),
    ...ruleFields,
  }),
  output: ruleWriteOutput,
  async run(args, ctx) {
    const { params, ...payload } = await validated(updateRuleValidator, {
      params: { id: args.ruleId },
      matchType: args.matchType,
      pattern: args.pattern,
      categoryId: args.categoryId,
      transferAccountId: args.transferAccountId,
      paidByUserId: args.paidByUserId,
      payeeOverride: args.payeeOverride,
      priority: args.priority,
    })
    const { household } = ctx.principal
    const [service, project] = await Promise.all([
      app.container.make(RulesService),
      ruleProjector(ctx),
    ])
    const before = project(await findInHousehold(MerchantRule, household, params.id))

    let after: RuleProjection | null = null
    await service.update(household, params.id, payload, {
      async written(trx, rule) {
        after = project(rule)
        if (sameRule(before, after)) return
        await AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: UPDATE_RULE,
          action: 'updated',
          targetType: 'merchant_rule',
          targetIds: [rule.id],
        })
      },
    })
    const saved = after as RuleProjection | null
    if (saved === null || sameRule(before, saved)) {
      return {
        changed: [],
        skipped: [{ id: params.id, reason: 'unchanged' }],
        message: 'The rule already had these values: nothing changed.',
      }
    }
    return { changed: [changedEntity(before, saved)], skipped: [], message: 'Rule updated.' }
  },
})

const APPLY_RULE = 'apply_rule'

/** Rows (with their split lines) as `trx` sees them, by id. */
function rowsIn(ctx: ToolContext, trx: TransactionClientContract, ids: readonly number[]) {
  return Transaction.query({ client: trx })
    .withScopes((scopes) => scopes.forHousehold(ctx.principal.household))
    .whereIn('id', [...ids])
    .orderBy('id')
    .preload('splits', (splits) => splits.orderBy('sort_order').orderBy('id'))
}

export const applyRule = defineTool({
  name: APPLY_RULE,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Apply a merchant rule',
  description:
    "Files the transactions still waiting for review that one rule (from list_rules) matches, like the app's Apply button: sets the rule's category (and its payee and payer when it has them) and marks them reviewed. Reviewed rows, transfers, split rows and a partner's private rows are never touched. It can change many rows: confirm with the person before calling.",
  input: z.object({ ruleId: idArg.describe('From list_rules') }),
  output: writeOutputSchema({
    updated: z.number().int().describe('How many transactions it changed'),
    message: z.string(),
  }),
  async run(args, ctx) {
    const { params } = await validated(ruleParamsValidator, { params: { id: args.ruleId } })
    const { household, user } = ctx.principal
    const [service, project] = await Promise.all([
      app.container.make(RulesService),
      transactionProjector(ctx),
    ])
    const projected = async (trx: TransactionClientContract, ids: number[]) => {
      const rows = await rowsIn(ctx, trx, ids)
      const viewer = await viewerOf(ctx, rows)
      return rows.map((row) => project(row, viewer))
    }
    const before = new Map<number, TransactionProjection>()
    const changed: ChangedRow[] = []

    const { updated } = await service.apply(household, user, params.id, {
      async before(trx, ids) {
        for (const row of await projected(trx, ids)) before.set(row.id, row)
      },
      async written(trx, ids) {
        for (const after of await projected(trx, ids)) {
          changed.push(changedRow(before.get(after.id) ?? null, after))
        }
        await AssistantWriteLog.record(trx, {
          principal: ctx.principal,
          tool: APPLY_RULE,
          action: 'updated',
          transactionIds: ids,
        })
      },
    })
    return {
      changed,
      skipped: [],
      updated,
      message:
        updated === 0
          ? 'No transaction waiting for review matches this rule (or it sets no category): nothing changed.'
          : `Filed ${updated} ${updated === 1 ? 'transaction' : 'transactions'} with this rule.`,
    }
  },
})
