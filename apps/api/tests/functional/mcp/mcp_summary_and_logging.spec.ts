import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import LlmUsage from '#models/llm_usage'
import app from '@adonisjs/core/services/app'
import { LlmProvider } from '#llm/llm_provider'
import ReportService from '#services/reports/report_service'
import MonthlyInsight from '#models/monthly_insight'
import { freezeClock } from '#tests/helpers/ledger'
import { createHousehold } from '#tests/helpers/household'
import { FakeLlmProvider } from '#llm/providers/fake_llm_provider'
import { TransactionFactory } from '#database/factories/transaction_factory'
import { connectMcp, MCP_NOW, principalFor } from '#tests/helpers/mcp'

async function storeInsight(householdId: number, month: string, locale: 'en' | 'es') {
  return MonthlyInsight.create({
    householdId,
    month,
    locale,
    headline: locale === 'en' ? 'A calm September' : 'Un septiembre tranquilo',
    bodyMarkdown: 'Spending stayed **below** income.',
    highlights: [{ tone: 'positive', text: 'Groceries went down' }],
    model: 'fake-model',
    // Only stored for audit; no tool reads it.
    inputJson: { month } as unknown as MonthlyInsight['inputJson'],
    generatedAt: DateTime.fromISO('2026-10-01T08:00:00Z'),
  })
}

/** The fake model, with every call it receives counted. */
async function countedLlm() {
  const llm = await app.container.make(LlmProvider)
  if (!(llm instanceof FakeLlmProvider)) throw new Error('Tests run with LLM_PROVIDER=fake')
  const calls: string[] = []
  const original = llm.monthlyInsight.bind(llm)
  llm.monthlyInsight = (async (...args: Parameters<typeof original>) => {
    calls.push('monthlyInsight')
    return original(...args)
  }) as typeof llm.monthlyInsight
  return { calls, restore: () => (llm.monthlyInsight = original) }
}

test.group('MCP: stored monthly summary', (group) => {
  group.each.setup(() => freezeClock(MCP_NOW))

  test('test_get_month_summary_returns_the_stored_summary_in_the_readers_locale', async ({
    assert,
  }) => {
    const fixture = await createHousehold({ users: 2 })
    fixture.member.locale = 'es'
    await fixture.member.save()
    await storeInsight(fixture.household.id, '2026-09', 'en')
    await storeInsight(fixture.household.id, '2026-09', 'es')
    const alex = await connectMcp(principalFor(fixture, fixture.owner))
    const sam = await connectMcp(principalFor(fixture, fixture.member))

    const english = await alex.call('get_month_summary', { month: '2026-09' })
    const spanish = await sam.call('get_month_summary')

    assert.isFalse(english.isError, english.text)
    assert.deepInclude(english.data, { month: '2026-09', locale: 'en', stored: true })
    assert.deepEqual(english.data.summary, {
      headline: 'A calm September',
      body: 'Spending stayed **below** income.',
      highlights: [{ tone: 'positive', text: 'Groceries went down' }],
      generatedAt: '2026-10-01T08:00:00.000Z',
    })
    // Without a month: the last finished one (October 2026 is running).
    assert.deepInclude(spanish.data, { month: '2026-09', locale: 'es', stored: true })
    assert.equal(spanish.data.summary.headline, 'Un septiembre tranquilo')
    await alex.close()
    await sam.close()
  })

  test('test_get_month_summary_never_asks_the_model_when_none_is_stored', async ({ assert }) => {
    const fixture = await createHousehold({ users: 1, accounts: [{ name: 'Everyday' }] })
    await TransactionFactory.merge({
      householdId: fixture.household.id,
      accountId: fixture.accounts[0].id,
      date: '2026-09-10',
    }).create()
    const llm = await countedLlm()
    const mcp = await connectMcp(principalFor(fixture, fixture.owner))

    try {
      const answer = await mcp.call('get_month_summary', { month: '2026-09' })

      assert.isFalse(answer.isError, answer.text)
      assert.deepInclude(answer.data, { stored: false, summary: null })
      assert.match(answer.data.note, /no summary/i)
      assert.deepEqual(llm.calls, [])
      assert.lengthOf(await LlmUsage.query().where('household_id', fixture.household.id), 0)
      assert.lengthOf(await MonthlyInsight.query().where('household_id', fixture.household.id), 0)
    } finally {
      llm.restore()
      await mcp.close()
    }
  })
})

test.group('MCP: call logging', (group) => {
  group.each.setup(() => freezeClock(MCP_NOW))

  function memoryLogger() {
    const lines: Array<{ level: string; context: any; message: string }> = []
    const logger = {
      info: (context: any, message: string) => lines.push({ level: 'info', context, message }),
      error: (context: any, message: string) => lines.push({ level: 'error', context, message }),
    }
    return { lines, logger }
  }

  test('test_each_tool_call_is_logged_with_name_duration_and_outcome_never_arguments', async ({
    assert,
  }) => {
    const fixture = await createHousehold({ users: 1, taxonomy: true })
    const { lines, logger } = memoryLogger()
    const mcp = await connectMcp(principalFor(fixture, fixture.owner), { logger })

    await mcp.call('search_transactions', { text: 'secret-search-term', month: '2026-10' })
    await mcp.call('get_category_detail', { categoryId: 2_000_000_000 })

    const calls = lines.filter((line) => line.level === 'info')
    assert.lengthOf(calls, 2)
    assert.deepInclude(calls[0].context.mcp, {
      tool: 'search_transactions',
      userId: fixture.owner.id,
      householdId: fixture.household.id,
      grantId: 1,
      outcome: 'ok',
    })
    assert.isNumber(calls[0].context.mcp.durationMs)
    assert.deepInclude(calls[1].context.mcp, {
      tool: 'get_category_detail',
      outcome: 'error',
      errorCode: 'not_found',
    })
    const everything = JSON.stringify(lines)
    assert.notInclude(everything, 'secret-search-term')
    assert.notInclude(everything, '2_000_000_000')
    assert.notInclude(everything, '2000000000')
    await mcp.close()
  })

  test('test_an_unexpected_failure_answers_a_short_message_and_logs_the_real_error', async ({
    assert,
    cleanup,
  }) => {
    const fixture = await createHousehold({ users: 1 })
    const { lines, logger } = memoryLogger()
    class BrokenReports extends ReportService {
      override async month(): Promise<never> {
        throw new Error('relation "secret_table" does not exist')
      }
    }
    app.container.swap(
      ReportService,
      () => new BrokenReports(...([] as unknown as [any, any, any, any]))
    )
    cleanup(() => app.container.restore(ReportService))
    const mcp = await connectMcp(principalFor(fixture, fixture.owner), { logger })

    const answer = await mcp.call('get_month', { month: '2026-10' })

    assert.isTrue(answer.isError)
    assert.notMatch(answer.text, /secret_table|relation|Error:/)
    const info = lines.find((line) => line.level === 'info')
    assert.deepInclude(info?.context.mcp, {
      tool: 'get_month',
      outcome: 'error',
      errorCode: 'internal',
    })
    const error = lines.find((line) => line.level === 'error')
    assert.exists(error?.context.err)
    await mcp.close()
  })

  test('test_an_argument_the_database_cannot_store_is_invalid_input_not_a_failure', async ({
    assert,
  }) => {
    const fixture = await createHousehold({ users: 1 })
    const { lines, logger } = memoryLogger()
    const mcp = await connectMcp(principalFor(fixture, fixture.owner), { logger })

    const answer = await mcp.call('search_transactions', { text: 'a\u0000b' })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'Invalid input')
    assert.lengthOf(
      lines.filter((line) => line.level === 'error'),
      0
    )
    await mcp.close()
  })
})
