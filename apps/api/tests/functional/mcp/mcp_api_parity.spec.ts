import { test } from '@japa/runner'
import type User from '#models/user'
import type { ApiClient } from '@japa/api-client'
import { freezeClock } from '#tests/helpers/ledger'
import {
  connectMcp,
  MCP_NOW,
  principalFor,
  seedMcpHousehold,
  type McpHousehold,
  type McpTestClient,
} from '#tests/helpers/mcp'

/**
 * Every tool against its API endpoint, as the same reader: the numbers,
 * the rows and the masking must be the same (the tool only reshapes what
 * the services answer). Run for both partners, since each one has a
 * private purchase the other must not see.
 */

const cents = (money: { cents: number } | null) => (money === null ? null : money.cents)

async function api(client: ApiClient, user: User, url: string) {
  const response = await client.get(url).actingAs(user)
  response.assertStatus(200)
  return response.body()
}

async function readers(client: ApiClient) {
  const fixture = await seedMcpHousehold(client)
  return { fixture, people: [fixture.owner, fixture.member] }
}

async function asReader(fixture: McpHousehold, user: User) {
  return connectMcp(principalFor(fixture, user))
}

async function compareMonth(
  assert: any,
  client: ApiClient,
  mcp: McpTestClient,
  user: User,
  month: string
) {
  const { data: report } = await api(client, user, `/api/v1/reports/month?month=${month}`)
  const tool = await mcp.call('get_month', { month })
  assert.isFalse(tool.isError, tool.text)
  const data = tool.data

  assert.equal(data.month, month)
  assert.deepEqual(
    [
      cents(data.income),
      cents(data.expenses),
      cents(data.net),
      cents(data.uncategorized),
      cents(data.pending),
      data.transactionCount,
    ],
    [
      report.incomeCents,
      report.expenseCents,
      report.netCents,
      report.uncategorizedCents,
      report.pendingCents,
      report.transactionCount,
    ],
    `${month} totals`
  )
  assert.deepEqual(
    [cents(data.previous.income), cents(data.previous.expenses), cents(data.previous.net)],
    [report.previous.incomeCents, report.previous.expenseCents, report.previous.netCents]
  )
  assert.deepEqual(
    data.byCategory.map((line: any) => [
      line.bucket,
      line.categoryId,
      cents(line.amount),
      line.count,
    ]),
    report.byCategory.map((line: any) => [
      line.bucket,
      line.categoryId,
      line.amountCents,
      line.count,
    ]),
    `${month} by category`
  )
  assert.deepEqual(
    data.byGroup.map((line: any) => [line.bucket, line.groupId, cents(line.amount), line.count]),
    report.byGroup.map((line: any) => [line.bucket, line.groupId, line.amountCents, line.count])
  )
  assert.deepEqual(
    data.byPerson.map((line: any) => [line.userId, cents(line.income), cents(line.expenses)]),
    report.byPerson.map((line: any) => [line.userId, line.incomeCents, line.expenseCents])
  )
  assert.deepEqual(
    data.topExpenses.map((row: any) => [
      row.transactionId,
      row.payee,
      row.description,
      cents(row.amount),
      row.categoryId,
      row.isMasked,
    ]),
    report.topExpenses.map((row: any) => [
      row.id,
      row.payee,
      row.description,
      row.amountCents,
      row.categoryId,
      row.isMasked,
    ]),
    `${month} top expenses`
  )
  assert.deepEqual(
    [cents(data.committed.paid), cents(data.committed.upcoming), data.committed.items.length],
    [report.committed.paidCents, report.committed.upcomingCents, report.committed.items.length]
  )
  assert.equal(data.summaryStored, report.insight.available)
}

async function compareTransactions(
  assert: any,
  client: ApiClient,
  mcp: McpTestClient,
  user: User,
  month: string
) {
  const list = await api(client, user, `/api/v1/transactions?month=${month}&perPage=100`)
  const tool = await mcp.call('search_transactions', { month, perPage: 100 })
  assert.isFalse(tool.isError, tool.text)

  assert.equal(tool.data.total, list.metadata.total)
  assert.deepEqual(
    tool.data.transactions.map((row: any) => [
      row.id,
      cents(row.amount),
      row.isMasked,
      row.payee,
      row.description,
      row.categoryId,
      row.tags,
      row.isSplit,
      row.splits.map((line: any) => [line.categoryId, cents(line.amount)]),
      row.transferId,
      row.paidByUserId,
    ]),
    list.data.map((row: any) => [
      row.id,
      row.amountCents,
      row.isMasked,
      row.payee,
      row.description,
      row.categoryId,
      row.tags,
      row.isSplit,
      row.splits.map((line: any) => [line.categoryId, line.amountCents]),
      row.transferId,
      row.paidByUserId,
    ]),
    `${month} rows`
  )
}

test.group('MCP: tools answer what the API answers', (group) => {
  group.each.setup(() => freezeClock(MCP_NOW))

  test('test_get_month_matches_the_month_report_for_both_partners', async ({ client, assert }) => {
    const { fixture, people } = await readers(client)

    for (const user of people) {
      const mcp = await asReader(fixture, user)
      await compareMonth(assert, client, mcp, user, '2026-10')
      await compareMonth(assert, client, mcp, user, '2026-09')
      await mcp.close()
    }
  })

  test('test_get_month_masks_each_partners_private_purchase_from_the_other', async ({
    client,
    assert,
  }) => {
    const { fixture } = await readers(client)

    const alex = await asReader(fixture, fixture.owner)
    const sam = await asReader(fixture, fixture.member)
    const forAlex = await alex.data('get_month', { month: '2026-10' })
    const forSam = await sam.data('get_month', { month: '2026-10' })

    const privateLine = (data: any) =>
      data.byCategory.find((line: any) => line.bucket === 'private')
    assert.equal(cents(privateLine(forAlex).amount), 40_000)
    assert.equal(cents(privateLine(forSam).amount), 30_000)
    assert.isNull(privateLine(forSam).name)
    assert.notInclude(JSON.stringify(forSam), 'Jewellery')
    assert.notInclude(JSON.stringify(forAlex), 'Gadget')
    assert.equal(cents(forAlex.expenses), cents(forSam.expenses))
    await alex.close()
    await sam.close()
  })

  test('test_get_trend_and_category_detail_match_their_reports', async ({ client, assert }) => {
    const { fixture, people } = await readers(client)

    for (const user of people) {
      const mcp = await asReader(fixture, user)
      const qs = 'month=2026-10&months=3&groupBy=category'
      const { data: trend } = await api(client, user, `/api/v1/reports/trend?${qs}`)
      const tool = await mcp.call('get_trend', { month: '2026-10', months: 3, groupBy: 'category' })
      assert.isFalse(tool.isError, tool.text)
      assert.deepEqual(tool.data.months, trend.months)
      assert.deepEqual(
        tool.data.totals.map((t: any) => [t.month, cents(t.income), cents(t.expenses)]),
        trend.totals.map((t: any) => [t.month, t.incomeCents, t.expenseCents])
      )
      assert.deepEqual(
        tool.data.series.map((s: any) => [
          s.bucket,
          s.id,
          cents(s.total),
          s.points.map((p: any) => cents(p.amount)),
        ]),
        trend.series.map((s: any) => [
          s.bucket,
          s.id,
          s.totalCents,
          s.points.map((p: any) => p.amountCents),
        ])
      )

      for (const category of [fixture.groceries, fixture.gifts, fixture.electronics]) {
        const { data: detail } = await api(
          client,
          user,
          `/api/v1/reports/category/${category.id}?month=2026-10&months=3`
        )
        const answer = await mcp.call('get_category_detail', {
          categoryId: category.id,
          month: '2026-10',
          months: 3,
        })
        assert.isFalse(answer.isError, answer.text)
        assert.equal(answer.data.category.id, category.id)
        assert.deepEqual(
          [cents(answer.data.total), cents(answer.data.average)],
          [detail.totalCents, detail.averageCents]
        )
        assert.deepEqual(
          answer.data.points.map((p: any) => [p.month, cents(p.amount)]),
          detail.points.map((p: any) => [p.month, p.amountCents])
        )
      }
      await mcp.close()
    }
  })

  test('test_search_transactions_matches_the_list_with_the_same_masking', async ({
    client,
    assert,
  }) => {
    const { fixture, people } = await readers(client)

    for (const user of people) {
      const mcp = await asReader(fixture, user)
      await compareTransactions(assert, client, mcp, user, '2026-10')
      await compareTransactions(assert, client, mcp, user, '2026-09')
      await mcp.close()
    }

    const sam = await asReader(fixture, fixture.member)
    const september = await sam.data('search_transactions', { month: '2026-09' })
    assert.notInclude(JSON.stringify(september), 'September invoice')
    const found = await sam.data('search_transactions', { text: 'Jewellery' })
    assert.equal(found.total, 0)
    const alex = await asReader(fixture, fixture.owner)
    const memo = await alex.data('search_transactions', { month: '2026-09' })
    assert.include(JSON.stringify(memo), 'September invoice')
    const ownSearch = await alex.data('search_transactions', { text: 'Jewellery' })
    assert.equal(ownSearch.total, 1)
    await sam.close()
    await alex.close()
  })

  test('test_search_transactions_filters_like_the_list', async ({ client, assert }) => {
    const { fixture } = await readers(client)
    const user = fixture.owner
    const mcp = await asReader(fixture, user)

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ accountIds: [fixture.savings.id] }, `accountId=${fixture.savings.id}`],
      [{ categoryIds: [fixture.groceries.id] }, `categoryId=${fixture.groceries.id}`],
      [{ tag: 'weekly' }, 'tag=weekly'],
      [{ text: 'market' }, 'q=market'],
      [
        { kind: 'transfer', from: '2026-10-01', to: '2026-10-31' },
        'kind=transfer&from=2026-10-01&to=2026-10-31',
      ],
      [{ paidByUserId: fixture.member.id }, `paidByUserId=${fixture.member.id}`],
      [{ paidBy: 'joint', sort: 'amount' }, 'paidBy=joint&sort=amount'],
      [{ uncategorized: true }, 'uncategorized=1'],
    ]
    for (const [args, qs] of cases) {
      const list = await api(client, user, `/api/v1/transactions?${qs}&perPage=100`)
      const tool = await mcp.call('search_transactions', { ...args, perPage: 100 })
      assert.isFalse(tool.isError, `${qs}: ${tool.text}`)
      assert.deepEqual(
        tool.data.transactions.map((row: any) => row.id),
        list.data.map((row: any) => row.id),
        qs
      )
      assert.equal(tool.data.total, list.metadata.total, qs)
    }
    await mcp.close()
  })

  test('test_tags_goals_recurring_and_categories_match_their_endpoints', async ({
    client,
    assert,
  }) => {
    const { fixture, people } = await readers(client)

    for (const user of people) {
      const mcp = await asReader(fixture, user)

      const { data: tags } = await api(client, user, '/api/v1/tags')
      const toolTags = await mcp.call('list_tags')
      assert.isFalse(toolTags.isError, toolTags.text)
      assert.deepEqual(
        toolTags.data.tags.map((t: any) => [t.tag, t.count, cents(t.expenses), cents(t.income)]),
        tags.map((t: any) => [t.tag, t.count, t.expenseCents, t.incomeCents])
      )
      const ranged = await api(client, user, '/api/v1/tags?from=2026-10-04&to=2026-10-31')
      const toolRanged = await mcp.call('list_tags', { from: '2026-10-04', to: '2026-10-31' })
      assert.deepEqual(
        toolRanged.data.tags.map((t: any) => [t.tag, cents(t.expenses)]),
        ranged.data.map((t: any) => [t.tag, t.expenseCents])
      )

      const { data: weekly } = await api(client, user, '/api/v1/tags/weekly')
      const toolWeekly = await mcp.call('get_tag_detail', { tag: 'weekly' })
      assert.isFalse(toolWeekly.isError, toolWeekly.text)
      assert.deepEqual(
        toolWeekly.data.byCategory.map((l: any) => [l.categoryId, cents(l.amount)]),
        weekly.byCategory.map((l: any) => [l.categoryId, l.amountCents])
      )
      assert.equal(cents(toolWeekly.data.expenses), weekly.expenseCents)

      const { data: goals } = await api(client, user, '/api/v1/goals?include=projection')
      const toolGoals = await mcp.call('list_goals')
      assert.isFalse(toolGoals.isError, toolGoals.text)
      assert.deepEqual(
        toolGoals.data.goals.map((g: any) => [
          g.id,
          g.name,
          cents(g.target),
          cents(g.projection.saved),
          cents(g.projection.remaining),
          g.projection.projectedDate,
          g.projection.monthsToGoal,
        ]),
        goals.map((g: any) => [
          g.id,
          g.name,
          g.targetCents,
          g.projection.savedCents,
          g.projection.remainingCents,
          g.projection.projectedDate,
          g.projection.monthsToGoal,
        ])
      )

      const { data: recurring } = await api(client, user, '/api/v1/recurring')
      const toolRecurring = await mcp.call('list_recurring')
      assert.isFalse(toolRecurring.isError, toolRecurring.text)
      assert.deepEqual(
        toolRecurring.data.items.map((i: any) => [
          i.id,
          i.payee,
          cents(i.amount),
          i.nextExpectedDate,
        ]),
        recurring.map((i: any) => [i.id, i.payee, i.amountCents, i.nextExpectedDate])
      )

      const { data: tree } = await api(client, user, '/api/v1/categories?tree=1')
      const toolTree = await mcp.call('list_categories')
      assert.isFalse(toolTree.isError, toolTree.text)
      assert.deepEqual(
        toolTree.data.groups.map((g: any) => [
          g.id,
          g.name,
          g.categories.map((c: any) => [c.id, c.name]),
        ]),
        tree.map((g: any) => [g.id, g.name, g.categories.map((c: any) => [c.id, c.name])])
      )
      await mcp.close()
    }
  })

  test('test_get_overview_matches_me_and_accounts', async ({ client, assert }) => {
    const { fixture, people } = await readers(client)

    for (const user of people) {
      const mcp = await asReader(fixture, user)
      const me = await api(client, user, '/api/v1/auth/me')
      const { data: accounts } = await api(client, user, '/api/v1/accounts')
      const tool = await mcp.call('get_overview')
      assert.isFalse(tool.isError, tool.text)
      const data = tool.data

      assert.equal(data.household.currency, 'AUD')
      assert.equal(data.today, '2026-10-15')
      assert.equal(data.currentMonth, '2026-10')
      assert.deepEqual(
        data.people.map((p: any) => [p.userId, p.name, p.color, p.role, p.you]),
        me.data.members.map((m: any) => [m.id, m.displayName, m.color, m.role, m.id === user.id])
      )
      assert.deepEqual(
        data.accounts.map((a: any) => [
          a.id,
          a.name,
          cents(a.clearedBalance),
          cents(a.availableBalance),
        ]),
        accounts.map((a: any) => [a.id, a.name, a.clearedBalanceCents, a.availableBalanceCents])
      )
      assert.equal(data.lastBankDate, '2026-10-06')
      assert.deepEqual(
        data.accounts.map((a: any) => [a.name, a.lastBankDate]),
        [
          ['Everyday', '2026-10-06'],
          ['Savings', null],
          ['Payroll wallet', null],
        ]
      )
      assert.deepEqual(
        data.totals.map((t: any) => [t.currency, cents(t.cleared)]),
        [['AUD', accounts.reduce((sum: number, a: any) => sum + a.clearedBalanceCents, 0)]]
      )
      await mcp.close()
    }
  })

  test('test_amounts_carry_currency_and_text_in_the_readers_locale', async ({ client, assert }) => {
    const { fixture } = await readers(client)
    fixture.member.locale = 'es'
    await fixture.member.save()

    const alex = await asReader(fixture, fixture.owner)
    const sam = await asReader(fixture, fixture.member)
    const inEnglish = await alex.data('get_month', { month: '2026-10' })
    const inSpanish = await sam.data('get_month', { month: '2026-10' })

    assert.deepEqual(inEnglish.income, { cents: 500_000, currency: 'AUD', text: '$5,000.00' })
    assert.equal(inSpanish.income.cents, 500_000)
    assert.equal(inSpanish.income.text, 'AUD\u00a05,000.00')
    const groceries = (data: any) =>
      data.byCategory.find((line: any) => line.categoryId === fixture.groceries.id).name
    assert.equal(groceries(inEnglish), 'Groceries')
    assert.notEqual(groceries(inSpanish), 'Groceries')
    await alex.close()
    await sam.close()
  })
})
