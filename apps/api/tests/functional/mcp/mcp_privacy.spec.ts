import { test } from '@japa/runner'
import type User from '#models/user'
import { freezeClock } from '#tests/helpers/ledger'
import { createHousehold } from '#tests/helpers/household'
import { TransactionFactory } from '#database/factories/transaction_factory'
import {
  connectMcp,
  keysDeep,
  MCP_BANK_TEXT,
  MCP_NOW,
  principalFor,
  seedMcpHousehold,
} from '#tests/helpers/mcp'
import drive from '@adonisjs/drive/services/main'
import { uploadCsv } from '#tests/helpers/imports'
import { connectWriter } from '#tests/helpers/mcp_write'
import {
  BANK_TEXT_FRAGMENTS,
  BANK_TEXT_KEYS,
  importHousehold,
  importReads,
  SYNTHETIC_FILE_NAME,
  syntheticCardCsv,
} from '#tests/helpers/mcp_import'

/** Keys that must never reach the model, under any tool. */
const FORBIDDEN_KEYS = [
  'email',
  'password',
  'accountNumber',
  'externalAccountNumber',
  'cardSuffix',
  'cards',
  'last4',
  'rawDescription',
  'externalHash',
  'merchantKey',
  'clientId',
  'token',
  'model',
  'stack',
]

/** One call of every tool with arguments that reach real rows. */
function everyCall(ids: { categoryId: number }) {
  return [
    ['get_overview', {}],
    ['get_month', { month: '2026-10' }],
    ['get_month', { month: '2026-09' }],
    ['get_trend', { month: '2026-10', months: 3 }],
    ['get_category_detail', { categoryId: ids.categoryId, month: '2026-10' }],
    ['get_item_spend', { query: 'a', month: '2026-10' }],
    ['get_merchant_breakdown', {}],
    ['get_merchant_breakdown', { key: 'corner shop' }],
    ['get_merchant_breakdown', { key: 'sample shop' }],
    ['list_categories', {}],
    ['search_transactions', { from: '2026-09-01', to: '2026-10-31', perPage: 100 }],
    ['list_goals', {}],
    ['list_recurring', {}],
    ['list_tags', {}],
    ['get_tag_detail', { tag: 'weekly' }],
    ['get_month_summary', { month: '2026-09' }],
  ] as const
}

test.group('MCP: privacy and tenancy', (group) => {
  group.each.setup(() => freezeClock(MCP_NOW))

  test('test_no_tool_output_contains_a_forbidden_field_or_secret_text', async ({
    client,
    assert,
  }) => {
    const fixture = await seedMcpHousehold(client)
    const emails = fixture.users.map((user) => user.email)

    for (const user of [fixture.owner, fixture.member]) {
      const mcp = await connectMcp(principalFor(fixture, user))
      for (const [name, args] of everyCall({ categoryId: fixture.gifts.id })) {
        const answer = await mcp.call(name, args)
        assert.isFalse(answer.isError, `${name}: ${answer.text}`)
        const keys = keysDeep(answer.data)
        for (const key of FORBIDDEN_KEYS) assert.isFalse(keys.has(key), `${name} has ${key}`)
        const body = JSON.stringify(answer.result)
        for (const secret of ['000-000 00000001', 'V4321', 'V0000', MCP_BANK_TEXT, ...emails]) {
          assert.notInclude(body, secret, `${name} leaks ${secret}`)
        }
        assert.deepEqual(JSON.parse(answer.text), answer.data, `${name} text block`)
      }
      await mcp.close()
    }
  })

  test('test_a_read_only_grant_never_sees_the_bank_text_of_import_rows', async ({
    client,
    assert,
  }) => {
    drive.fake()
    try {
      const home = await importHousehold()
      const upload = await uploadCsv(client, home.owner, syntheticCardCsv(), {
        filename: SYNTHETIC_FILE_NAME,
      })
      upload.assertStatus(201)
      const { mcp } = await connectWriter(home, home.owner, ['read'])

      const answers = await importReads(mcp, upload.body().data[0].id)
      await mcp.close()

      for (const [name, answer] of Object.entries(answers)) {
        assert.isFalse(answer.isError, `${name}: ${answer.text}`)
        const keys = keysDeep(answer.data)
        for (const key of [...FORBIDDEN_KEYS, ...BANK_TEXT_KEYS]) {
          assert.isFalse(keys.has(key), `${name} has ${key}`)
        }
        const body = JSON.stringify(answer.result)
        for (const secret of [...BANK_TEXT_FRAGMENTS, home.owner.email, home.member.email]) {
          assert.notInclude(body, secret, `${name} leaks ${secret}`)
        }
        assert.deepEqual(JSON.parse(answer.text), answer.data, `${name} text block`)
      }
    } finally {
      drive.restore()
    }
  })

  test('test_the_partners_private_row_is_masked_like_the_api_masks_it', async ({
    client,
    assert,
  }) => {
    const fixture = await seedMcpHousehold(client)
    const sam = await connectMcp(principalFor(fixture, fixture.member))

    const { data } = await sam.call('search_transactions', { month: '2026-10' })
    const gift = data.transactions.find((row: any) => row.id === fixture.ownersGift.id)
    const own = data.transactions.find((row: any) => row.id === fixture.membersGift.id)

    assert.deepInclude(gift, {
      isPrivate: true,
      isMasked: true,
      payee: null,
      description: null,
      categoryId: null,
      categoryName: null,
      tags: [],
      splits: [],
      isSplit: false,
    })
    assert.equal(gift.amount.cents, -30_000)
    assert.deepInclude(own, { isMasked: false, payee: 'Gadget shop', tags: ['birthday'] })
    const { tags: samsTags } = await sam.data('list_tags')
    const tags = samsTags.map((t: any) => t.tag)
    assert.notInclude(tags, 'anniversary')
    await sam.close()
  })

  test('test_another_households_ids_answer_not_found_like_a_missing_id', async ({
    client,
    assert,
  }) => {
    const fixture = await seedMcpHousehold(client)
    const other = await createHousehold({
      users: 1,
      taxonomy: true,
      accounts: [{ name: 'Elsewhere' }],
    })
    const [otherCategory] = await other.household.related('categories').query().limit(1)
    await TransactionFactory.merge({
      householdId: other.household.id,
      accountId: other.accounts[0].id,
      tags: ['elsewhere'],
    }).create()
    const created = await client
      .post('/api/v1/goals')
      .json({ name: 'Other goal', targetCents: 10_000 })
      .actingAs(other.owner)
    const otherGoalId: number = created.body().data.id
    const mcp = await connectMcp(principalFor(fixture, fixture.owner))
    const missing = 2_000_000_000

    const pairs: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['get_category_detail', { categoryId: otherCategory.id }, { categoryId: missing }],
      ['search_transactions', { accountIds: [other.accounts[0].id] }, { accountIds: [missing] }],
      ['search_transactions', { categoryIds: [otherCategory.id] }, { categoryIds: [missing] }],
      ['search_transactions', { paidByUserId: other.owner.id }, { paidByUserId: missing }],
      ['get_month', { paidByUserId: other.owner.id }, { paidByUserId: missing }],
      ['get_tag_detail', { tag: 'elsewhere' }, { tag: 'never-used' }],
      ['list_goals', { goalId: otherGoalId }, { goalId: missing }],
    ]
    for (const [name, foreign, absent] of pairs) {
      const fromOther = await mcp.call(name, foreign)
      const nowhere = await mcp.call(name, absent)
      assert.isTrue(fromOther.isError, `${name} foreign`)
      assert.isTrue(nowhere.isError, `${name} missing`)
      assert.equal(fromOther.text, nowhere.text, name)
      assert.match(fromOther.text, /not found/i)
      assert.isUndefined(fromOther.data, name)
    }
    await mcp.close()
  })

  test('test_a_private_tag_of_the_partner_is_not_found_for_the_other', async ({
    client,
    assert,
  }) => {
    const fixture = await seedMcpHousehold(client)
    const sam = await connectMcp(principalFor(fixture, fixture.member))
    const alex = await connectMcp(principalFor(fixture, fixture.owner))

    const hidden = await sam.call('get_tag_detail', { tag: 'anniversary' })
    const visible = await alex.call('get_tag_detail', { tag: 'anniversary' })

    assert.isTrue(hidden.isError)
    const missing = await sam.call('get_tag_detail', { tag: 'never-used' })
    assert.equal(hidden.text, missing.text)
    assert.isFalse(visible.isError)
    await sam.close()
    await alex.close()
  })
})

test.group('MCP: search pagination', (group) => {
  group.each.setup(() => freezeClock(MCP_NOW))

  async function manyRows(count: number) {
    const fixture = await createHousehold({ users: 1, accounts: [{ name: 'Everyday' }] })
    await TransactionFactory.merge({
      householdId: fixture.household.id,
      accountId: fixture.accounts[0].id,
      date: '2026-10-02',
    }).createMany(count)
    return fixture
  }

  test('test_search_transactions_pages_by_fifty_and_reports_the_total', async ({ assert }) => {
    const fixture = await manyRows(120)
    const mcp = await connectMcp(principalFor(fixture, fixture.owner as User))

    const first = await mcp.data('search_transactions')
    const last = await mcp.data('search_transactions', { page: 3 })

    assert.lengthOf(first.transactions, 50)
    assert.include(first, { page: 1, perPage: 50, total: 120, lastPage: 3, hasMore: true })
    assert.lengthOf(last.transactions, 20)
    assert.include(last, { page: 3, hasMore: false, total: 120 })
    await mcp.close()
  })

  test('test_search_transactions_never_answers_more_than_one_hundred_rows', async ({ assert }) => {
    const fixture = await manyRows(105)
    const mcp = await connectMcp(principalFor(fixture, fixture.owner))

    const capped = await mcp.call('search_transactions', { perPage: 100 })
    const tooMany = await mcp.call('search_transactions', { perPage: 500 })

    assert.lengthOf(capped.data.transactions, 100)
    assert.equal(capped.data.total, 105)
    assert.isTrue(tooMany.isError)
    await mcp.close()
  })
})
