import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { LlmProvider } from '#llm/llm_provider'
import MonthlyInsight from '#models/monthly_insight'
import limiter from '@adonisjs/limiter/services/main'
import { keysDeep } from '#tests/helpers/mcp'
import { createHousehold } from '#tests/helpers/household'
import { WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { categoryBySlug, freezeClock } from '#tests/helpers/ledger'
import { FakeLlmProvider } from '#llm/providers/fake_llm_provider'
import { TransactionFactory } from '#database/factories/transaction_factory'
import { assistantWritesOf, connectWriter } from '#tests/helpers/mcp_write'

/**
 * `generate_insights`: the month view's "write a summary"
 * (`POST /insights/:month/generate`) behind the write gate, the stored
 * summary unless `force`, and the household's monthly AI quota counted
 * exactly as for the web.
 */

/** Mid-October 2026 in Brisbane (the households' time zone). */
const NOW = '2026-10-15T09:00:00+10:00'

async function fakeLlm() {
  const llm = await app.container.make(LlmProvider)
  if (!(llm instanceof FakeLlmProvider)) throw new Error('Tests run with LLM_PROVIDER=fake')
  return llm
}

/** A synthetic September 2026: salary and groceries. */
async function insightHome() {
  const fixture = await createHousehold({ users: 2, taxonomy: true, accounts: [{}] })
  const [groceries, salary] = await Promise.all(
    ['groceries', 'salary'].map((slug) => categoryBySlug(fixture.household.id, slug))
  )
  const base = {
    householdId: fixture.household.id,
    accountId: fixture.accounts[0].id,
    createdByUserId: fixture.owner.id,
  }
  await TransactionFactory.merge([
    { ...base, kind: 'income', date: '2026-09-01', amountCents: 500_000, categoryId: salary.id },
    { ...base, date: '2026-09-03', amountCents: -80_000, categoryId: groceries.id },
  ]).createMany(2)
  return fixture
}

function storedInsights(householdId: number) {
  return MonthlyInsight.query().where('household_id', householdId).orderBy('id')
}

test.group('MCP: generate_insights', (group) => {
  group.each.setup(() => {
    limiter.clear()
    return freezeClock(NOW)
  })

  test('test_generate_insights_stores_the_same_summary_as_post_generate', async ({
    client,
    assert,
  }) => {
    const webHome = await insightHome()
    const toolHome = await insightHome()
    const web = await client.post('/api/v1/insights/2026-09/generate').actingAs(webHome.owner)
    web.assertStatus(201)
    const { mcp, grant } = await connectWriter(toolHome)

    const data = await mcp.data('generate_insights', { month: '2026-09' })

    const [webRow] = await storedInsights(webHome.household.id)
    const [toolRow] = await storedInsights(toolHome.household.id)
    const shape = (row: MonthlyInsight) => ({
      month: row.month,
      locale: row.locale,
      headline: row.headline,
      bodyMarkdown: row.bodyMarkdown,
      highlights: row.highlights,
    })
    assert.deepEqual(shape(toolRow), shape(webRow))
    assert.equal(toolRow.generatedByUserId, toolHome.owner.id)
    assert.include(data, { month: '2026-09', locale: 'en', stored: true, generated: true })
    assert.equal(data.summary.headline, web.body().data.headline)
    assert.isFalse(keysDeep(data).has('model'))
    assert.deepEqual(await assistantWritesOf(toolHome, 'insight'), [
      {
        target_type: 'insight',
        target_id: toolRow.id,
        transaction_id: null,
        tool: 'generate_insights',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_generate_insights_returns_the_stored_summary_unless_forced', async ({ assert }) => {
    const home = await insightHome()
    const llm = await fakeLlm()
    const { mcp } = await connectWriter(home)
    await mcp.data('generate_insights', { month: '2026-09' })
    const calls = llm.requests.length

    const again = await mcp.data('generate_insights', { month: '2026-09' })

    assert.isFalse(again.generated)
    assert.equal(llm.requests.length, calls, 'the stored summary costs no call')
    assert.lengthOf(await assistantWritesOf(home, 'insight'), 1)

    llm.script(JSON.stringify({ headline: 'A second look', body: 'Still fine.', highlights: [] }))
    const forced = await mcp.data('generate_insights', { month: '2026-09', force: true })
    assert.isTrue(forced.generated)
    assert.equal(forced.summary.headline, 'A second look')
    assert.equal(llm.requests.length, calls + 1)
    assert.lengthOf(await storedInsights(home.household.id), 1)
    const traces = await assistantWritesOf(home, 'insight')
    assert.deepEqual(
      traces.map((row) => row.action),
      ['created', 'created']
    )
    await mcp.close()
  })

  test('test_generate_insights_counts_against_the_households_ai_quota', async ({
    assert,
    cleanup,
  }) => {
    const previous = app.config.get('llm.monthlyCapOverride')
    app.config.set('llm.monthlyCapOverride', 0)
    cleanup(() => app.config.set('llm.monthlyCapOverride', previous))
    const home = await insightHome()
    const llm = await fakeLlm()
    const calls = llm.requests.length
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('generate_insights', { month: '2026-09' })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'quota')
    assert.equal(llm.requests.length, calls)
    assert.lengthOf(await storedInsights(home.household.id), 0)
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_generate_insights_without_write_scope_is_refused_before_any_model_call', async ({
    assert,
  }) => {
    const home = await insightHome()
    const llm = await fakeLlm()
    const calls = llm.requests.length
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('generate_insights', { month: '2026-09' })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.equal(llm.requests.length, calls)
    assert.lengthOf(await storedInsights(home.household.id), 0)
    await mcp.close()
  })

  test('test_generate_insights_refuses_a_month_that_has_not_started', async ({ assert }) => {
    const home = await insightHome()
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('generate_insights', { month: '2026-11' })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'Invalid input')
    assert.lengthOf(await storedInsights(home.household.id), 0)
    await mcp.close()
  })
})
