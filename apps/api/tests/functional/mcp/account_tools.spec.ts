import { test } from '@japa/runner'
import Account from '#models/account'
import AccountCard from '#models/account_card'
import { createHousehold } from '#tests/helpers/household'
import { AccountFactory } from '#database/factories/account_factory'
import { TransactionFactory } from '#database/factories/transaction_factory'
import { assistantWritesOf, connectWriter, silentLogger } from '#tests/helpers/mcp_write'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { ACCOUNT_LIMIT_MESSAGE, ACCOUNT_UNCHANGED, SAME_POSITION } from '#mcp/tools/account_tools'

/**
 * `add_account`, `update_account`, `reorder_accounts` and
 * `add_account_card`: the accounts endpoints' validators and service
 * behind the write gate, the same stored result as the app, another
 * household's account answering "Not found", one trace row per account or
 * card written, and never an account number or card digits in an answer.
 */

/** Synthetic numbers and suffixes, never real ones. */
const NUMBER = '000-111 22223333'
const OTHER_NUMBER = '000-111 99990000'
const SUFFIX = '4242'

async function household() {
  const fixture = await createHousehold({
    users: 2,
    accounts: [
      { name: 'Everyday', institution: 'Example Bank' },
      { name: 'Savings', kind: 'savings', owner: 1 },
    ],
  })
  const [everyday, savings] = fixture.accounts
  return { ...fixture, everyday, savings }
}

type Home = Awaited<ReturnType<typeof household>>

/** What a person set on an account, without what tells two accounts apart. */
async function stored(accountId: number) {
  const row = await Account.findOrFail(accountId)
  return without(row.serialize(), [
    'id',
    'sortOrder',
    'createdAt',
    'updatedAt',
    'externalAccountNumber',
  ])
}

/** A twin of `account` (same household, every field but the name and number the same). */
function twin(home: Home, account: Account, name: string) {
  return AccountFactory.merge({
    householdId: home.household.id,
    name,
    kind: account.kind,
    institution: account.institution,
    ownerUserId: account.ownerUserId,
    openingBalanceCents: account.openingBalanceCents,
    openingBalanceDate: account.openingBalanceDate,
    sortOrder: 9,
  }).create()
}

/** `row` without the `keys` that tell two records apart. */
function without(row: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)))
}

/** One field of the record as stored now. */
async function field<Key extends keyof Account>(id: number, key: Key) {
  const row = await Account.findOrFail(id)
  return row[key]
}

test.group('MCP: account write tools', () => {
  test('test_add_account_stores_the_same_account_as_the_web_create', async ({ client, assert }) => {
    const home = await household()
    const body = {
      name: 'Card',
      kind: 'wallet',
      institution: 'Example Bank',
      ownerUserId: home.member.id,
      openingBalanceCents: -12_345,
      openingBalanceDate: '2026-09-30',
    }
    const web = await client
      .post('/api/v1/accounts')
      .json({ ...body, externalAccountNumber: OTHER_NUMBER })
      .actingAs(home.owner)
    web.assertStatus(201)
    const { mcp, grant } = await connectWriter(home)

    const answer = await mcp.call('add_account', { ...body, externalAccountNumber: NUMBER })

    assert.isFalse(answer.isError, answer.text)
    const [created] = answer.data.changed
    assert.isNull(created.before)
    assert.include(created.after, {
      name: 'Card',
      kind: 'wallet',
      ownerUserId: home.member.id,
      isJoint: false,
      isActive: true,
    })
    assert.equal(created.after.clearedBalance.cents, -12_345)
    assert.deepEqual(
      { ...(await stored(created.id)), name: 'Card' },
      { ...(await stored(web.body().data.id)), name: 'Card' }
    )
    assert.equal(await field(created.id, 'externalAccountNumber'), NUMBER)
    assert.notInclude(answer.text, '22223333', 'the account number is never echoed')
    assert.notProperty(created.after, 'externalAccountNumber')
    assert.deepEqual(await assistantWritesOf(home, 'account'), [
      {
        target_type: 'account',
        target_id: created.id,
        transaction_id: null,
        tool: 'add_account',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_add_account_refuses_like_the_web', async ({ assert }) => {
    const home = await household()
    const other = await household()
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })
    const reader = await connectWriter(home, home.owner, ['read'], { logger: silentLogger })
    await home.everyday.merge({ externalAccountNumber: NUMBER }).save()

    const readOnly = await reader.mcp.call('add_account', { name: 'New', kind: 'transaction' })
    const foreignOwner = await mcp.call('add_account', {
      name: 'New',
      kind: 'transaction',
      ownerUserId: other.owner.id,
    })
    const takenNumber = await mcp.call('add_account', {
      name: 'New',
      kind: 'transaction',
      externalAccountNumber: NUMBER,
    })

    assert.equal(readOnly.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.equal(foreignOwner.text, NOT_FOUND_MESSAGE)
    assert.equal(takenNumber.text, 'Invalid input: externalAccountNumber (taken).')
    assert.lengthOf(await Account.query().where('household_id', home.household.id), 2)
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
    await reader.mcp.close()
  })

  test('test_add_account_past_the_plan_limit_adds_nothing', async ({ assert }) => {
    const home = await household()
    for (let index = 0; index < 4; index++) {
      await AccountFactory.merge({ householdId: home.household.id }).create()
    }
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })

    const answer = await mcp.call('add_account', { name: 'Seventh', kind: 'transaction' })

    assert.equal(answer.text, ACCOUNT_LIMIT_MESSAGE)
    assert.lengthOf(await Account.query().where('household_id', home.household.id), 6)
    await mcp.close()
  })

  test('test_update_account_stores_the_same_change_as_the_web_edit', async ({ client, assert }) => {
    const home = await household()
    const viaWeb = await twin(home, home.everyday, 'Twin')
    const viaTool = home.everyday
    await TransactionFactory.merge({
      householdId: home.household.id,
      accountId: viaTool.id,
      createdByUserId: home.owner.id,
      amountCents: -5_000,
      date: '2026-10-10',
    }).create()
    const patch = {
      name: 'Bills',
      kind: 'savings',
      institution: null,
      ownerUserId: home.owner.id,
      openingBalanceCents: 100_000,
      openingBalanceDate: '2026-09-30',
      isActive: false,
    }
    const web = await client
      .patch(`/api/v1/accounts/${viaWeb.id}`)
      .json({ ...patch, externalAccountNumber: OTHER_NUMBER })
      .actingAs(home.owner)
    web.assertStatus(200)
    const { mcp, grant } = await connectWriter(home)

    const answer = await mcp.call('update_account', {
      accountId: viaTool.id,
      ...patch,
      externalAccountNumber: NUMBER,
    })

    assert.isFalse(answer.isError, answer.text)
    assert.deepEqual(await stored(viaTool.id), await stored(viaWeb.id))
    assert.equal(await field(viaTool.id, 'externalAccountNumber'), NUMBER)
    assert.notInclude(answer.text, '22223333', 'the account number is never echoed')
    const [changed] = answer.data.changed
    assert.include(changed.before, {
      name: 'Everyday',
      institution: 'Example Bank',
      isActive: true,
    })
    assert.include(changed.after, { name: 'Bills', institution: null, isActive: false })
    assert.equal(changed.before.clearedBalance.cents, -5_000)
    assert.equal(changed.after.clearedBalance.cents, 95_000, 'opening 1,000.00 less the row')
    assert.deepEqual(await assistantWritesOf(home, 'account'), [
      {
        target_type: 'account',
        target_id: viaTool.id,
        transaction_id: null,
        tool: 'update_account',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_update_account_that_changes_nothing_is_skipped_and_not_traced', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('update_account', { accountId: home.everyday.id, name: 'Everyday' })

    assert.deepEqual(data.changed, [])
    assert.deepEqual(data.skipped, [{ id: home.everyday.id, reason: ACCOUNT_UNCHANGED }])
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_update_account_of_another_household_or_read_only_changes_nothing', async ({
    assert,
  }) => {
    const home = await household()
    const other = await household()
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })
    const reader = await connectWriter(home, home.owner, ['read'], { logger: silentLogger })

    const theirs = await mcp.call('update_account', { accountId: other.everyday.id, name: 'X' })
    const readOnly = await reader.mcp.call('update_account', {
      accountId: home.everyday.id,
      name: 'X',
    })

    assert.equal(theirs.text, NOT_FOUND_MESSAGE)
    assert.equal(readOnly.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.equal(await field(other.everyday.id, 'name'), 'Everyday')
    assert.equal(await field(home.everyday.id, 'name'), 'Everyday')
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
    await reader.mcp.close()
  })

  test('test_update_account_of_the_partner_works_like_the_web_and_hides_their_private_rows', async ({
    assert,
  }) => {
    const home = await household()
    await TransactionFactory.merge({
      householdId: home.household.id,
      accountId: home.savings.id,
      createdByUserId: home.member.id,
      paidByUserId: home.member.id,
      payee: 'Secret Gift Shop',
      amountCents: -7_000,
      date: '2026-10-10',
    })
      .apply('private')
      .create()
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('update_account', {
      accountId: home.savings.id,
      name: 'Their savings',
    })

    assert.isFalse(answer.isError, answer.text)
    assert.equal(await field(home.savings.id, 'name'), 'Their savings')
    assert.equal(answer.data.changed[0].after.ownerUserId, home.member.id)
    assert.notInclude(answer.text, 'Secret Gift Shop')
    assert.notInclude(answer.text, home.member.email)
    await mcp.close()
  })

  test('test_reorder_accounts_stores_the_same_order_as_the_web_reorder', async ({
    client,
    assert,
  }) => {
    const web = await household()
    const tool = await household()
    const response = await client
      .put('/api/v1/accounts/reorder')
      .json({ ids: [web.savings.id, web.everyday.id] })
      .actingAs(web.owner)
    response.assertStatus(204)
    const { mcp, grant } = await connectWriter(tool)

    const data = await mcp.data('reorder_accounts', {
      accountIds: [tool.savings.id, tool.everyday.id],
    })

    const order = async (home: Home) =>
      Account.query()
        .where('household_id', home.household.id)
        .orderBy('sort_order')
        .then((rows) => rows.map((row) => [row.name, row.sortOrder]))
    assert.deepEqual(await order(tool), await order(web))
    assert.deepEqual(
      data.changed.map((entry: any) => [entry.after.name, entry.after.position]),
      [
        ['Savings', 0],
        ['Everyday', 1],
      ]
    )
    const writes = await assistantWritesOf(tool, 'account')
    assert.sameMembers(
      writes.map((row) => row.target_id),
      [tool.savings.id, tool.everyday.id]
    )
    assert.isTrue(
      writes.every((row) => row.action === 'updated' && row.oauth_grant_id === grant.id)
    )
    await mcp.close()
  })

  test('test_reorder_accounts_refuses_another_households_account_and_skips_ones_in_place', async ({
    assert,
  }) => {
    const home = await household()
    const other = await household()
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })
    const before = home.everyday.sortOrder

    const foreign = await mcp.call('reorder_accounts', {
      accountIds: [other.everyday.id, home.everyday.id],
    })
    const current = await Account.query()
      .where('household_id', home.household.id)
      .orderBy('sort_order')
    const inPlace = await mcp.data('reorder_accounts', {
      accountIds: current.map((row) => row.id),
    })

    assert.equal(foreign.text, NOT_FOUND_MESSAGE)
    assert.equal(await field(home.everyday.id, 'sortOrder'), before)
    assert.deepEqual(inPlace.changed, [])
    assert.deepEqual(
      inPlace.skipped.map((entry: any) => entry.reason),
      [SAME_POSITION, SAME_POSITION]
    )
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_add_account_card_stores_the_same_card_as_the_web_and_never_echoes_its_digits', async ({
    client,
    assert,
  }) => {
    const home = await household()
    const body = { cardSuffix: SUFFIX, userId: home.member.id, label: 'Partner card' }
    const web = await client
      .post(`/api/v1/accounts/${home.savings.id}/cards`)
      .json(body)
      .actingAs(home.owner)
    web.assertStatus(201)
    const { mcp, grant } = await connectWriter(home)

    const answer = await mcp.call('add_account_card', { accountId: home.everyday.id, ...body })

    assert.isFalse(answer.isError, answer.text)
    const card = await AccountCard.query().where('account_id', home.everyday.id).firstOrFail()
    const webCard = await AccountCard.findOrFail(web.body().data.id)
    assert.deepEqual(
      [card.cardSuffix, card.userId, card.label],
      [webCard.cardSuffix, webCard.userId, webCard.label]
    )
    const [created] = answer.data.changed
    assert.isNull(created.before)
    assert.deepEqual(created.after, {
      id: card.id,
      accountId: home.everyday.id,
      userId: home.member.id,
      label: 'Partner card',
    })
    assert.notInclude(answer.text, SUFFIX)
    assert.deepEqual(await assistantWritesOf(home, 'account_card'), [
      {
        target_type: 'account_card',
        target_id: card.id,
        transaction_id: null,
        tool: 'add_account_card',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_add_account_card_refuses_like_the_web', async ({ assert }) => {
    const home = await household()
    const other = await household()
    await AccountCard.create({ accountId: home.everyday.id, cardSuffix: SUFFIX })
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })
    const reader = await connectWriter(home, home.owner, ['read'], { logger: silentLogger })

    const taken = await mcp.call('add_account_card', {
      accountId: home.everyday.id,
      cardSuffix: SUFFIX,
    })
    const theirs = await mcp.call('add_account_card', {
      accountId: other.everyday.id,
      cardSuffix: '1111',
    })
    const foreignHolder = await mcp.call('add_account_card', {
      accountId: home.everyday.id,
      cardSuffix: '1111',
      userId: other.owner.id,
    })
    const readOnly = await reader.mcp.call('add_account_card', {
      accountId: home.everyday.id,
      cardSuffix: '1111',
    })

    assert.equal(taken.text, 'Invalid input: cardSuffix (taken).')
    assert.equal(theirs.text, NOT_FOUND_MESSAGE)
    assert.equal(foreignHolder.text, NOT_FOUND_MESSAGE)
    assert.equal(readOnly.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await AccountCard.query().where('account_id', other.everyday.id), 0)
    assert.lengthOf(await AccountCard.query().where('account_id', home.everyday.id), 1)
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
    await reader.mcp.close()
  })
})
