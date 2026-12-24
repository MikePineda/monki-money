import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import type User from '#models/user'
import OauthGrant from '#models/oauth_grant'
import OauthClient from '#models/oauth_client'
import AccountCard from '#models/account_card'
import Transaction from '#models/transaction'
import type { ApiClient } from '@japa/api-client'
import { Client } from '@modelcontextprotocol/client'
import { categoryBySlug } from '#tests/helpers/ledger'
import { InMemoryTransport, type McpServer } from '@modelcontextprotocol/server'
import type { McpPrincipal } from '#mcp/principal'
import { createHousehold, type TestHousehold } from '#tests/helpers/household'
import { TransactionFactory, TransferFactory } from '#database/factories/transaction_factory'
import { createMcpServer, type McpServerOptions } from '#mcp/server_factory'

/**
 * The principal the /mcp door would build for `user` of `fixture` (a token
 * with the `read` scope, grant 1).
 */
export function principalFor(fixture: TestHousehold, user: User): McpPrincipal {
  const index = fixture.users.findIndex((candidate) => candidate.id === user.id)
  if (index === -1) throw new Error('The user does not belong to the fixture')
  return {
    user,
    household: fixture.household,
    membership: fixture.memberships[index],
    scopes: ['read'],
    grantId: 1,
  }
}

/**
 * A real SDK client connected in memory to a fresh server for `principal`,
 * as the stateless door builds one per request.
 */
export async function connectMcp(principal: McpPrincipal, options: McpServerOptions = {}) {
  return connectServer(createMcpServer(principal, options))
}

/** A real SDK client connected in memory to `server` (any set of tools). */
export async function connectServer(server: McpServer) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'monkimoney-tests', version: '1.0.0' })
  await client.connect(clientTransport)

  /** Calls a tool; `data` is its structured content (any, for terse assertions). */
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args })
    const text = result.content.find((block) => block.type === 'text')
    return {
      result,
      isError: result.isError === true,
      data: result.structuredContent as any,
      text: text?.type === 'text' ? text.text : '',
    }
  }

  /** The structured content of a call that must succeed. */
  async function data(name: string, args: Record<string, unknown> = {}) {
    const answer = await call(name, args)
    if (answer.isError) throw new Error(`${name} failed: ${answer.text}`)
    return answer.data
  }

  return {
    client,
    call,
    data,
    async close() {
      await client.close()
      await server.close()
    },
  }
}

export type McpTestClient = Awaited<ReturnType<typeof connectServer>>

/**
 * A real grant row of `user` (synthetic client) with `scopes`, as the
 * consent screen would create it; `redirectUri` decides the trusted name
 * (the Claude callback by default).
 */
export async function createGrant(
  fixture: TestHousehold,
  user: User,
  options: { scopes?: string[]; redirectUri?: string; clientName?: string | null } = {}
) {
  const redirectUri = options.redirectUri ?? 'https://claude.ai/api/mcp/auth_callback'
  const client = await OauthClient.create({
    clientId: `mm_client_test_${randomUUID()}`,
    clientName: options.clientName === undefined ? 'Test connector' : options.clientName,
    redirectUris: [redirectUri],
    lastGrantedAt: DateTime.now(),
  })
  return OauthGrant.create({
    userId: user.id,
    householdId: fixture.household.id,
    oauthClientId: client.id,
    redirectUri,
    scopes: options.scopes ?? ['read'],
    sessionVersion: user.sessionVersion,
    lastUsedAt: null,
    revokedAt: null,
  })
}

/** Bank text of the fixture's payee-less row: it must never reach the model. */
export const MCP_BANK_TEXT = 'V0000 01/01 SAMPLE SHOP 0000000000'

/** Mid-October 2026 in Brisbane (the fixture household's time zone). */
export const MCP_NOW = '2026-10-15T09:00:00+10:00'

/**
 * A synthetic household of two (Alex owns it, Sam is the member) with
 * everything the privacy rule touches: each partner's private purchase
 * (tagged), a joint split purchase, an imported row (bank description,
 * card digits), a payee-less row known only by its bank text, a transfer to savings, a payslip whose gross line is
 * private to Alex and whose memo was copied onto its transfer, two goals,
 * a recurring payment and an account number plus a card on file. Built
 * through factories and the API (payslip), so every write follows the app's
 * own rules. Freeze the clock at {@link MCP_NOW} first.
 */
export async function seedMcpHousehold(client: ApiClient) {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [
      { name: 'Everyday', externalAccountNumber: '000-000 00000001' },
      { name: 'Savings', kind: 'savings' },
      { name: 'Payroll wallet', kind: 'wallet', owner: 0 },
    ],
  })
  const { household, owner, member, accounts } = fixture
  const [everyday, savings, wallet] = accounts
  await AccountCard.create({
    accountId: everyday.id,
    cardSuffix: '4321',
    userId: owner.id,
  })
  const [groceries, restaurants, salary, gifts, electronics, taxes, fees] = await Promise.all(
    [
      'groceries',
      'restaurants-takeaway',
      'salary',
      'gifts',
      'electronics',
      'taxes',
      'bank-fees',
    ].map((slug) => categoryBySlug(household.id, slug))
  )
  const base = { householdId: household.id, accountId: everyday.id, createdByUserId: owner.id }

  await TransactionFactory.merge([
    {
      ...base,
      kind: 'income',
      date: '2026-10-01',
      amountCents: 500_000,
      categoryId: salary.id,
      payee: 'Employer',
      paidByUserId: owner.id,
    },
    {
      ...base,
      date: '2026-10-03',
      amountCents: -80_000,
      categoryId: groceries.id,
      payee: 'Market',
      tags: ['weekly'],
    },
    {
      ...base,
      date: '2026-10-05',
      amountCents: -20_000,
      categoryId: restaurants.id,
      payee: 'Bistro',
      paidByUserId: member.id,
      createdByUserId: member.id,
      tags: ['date-night'],
    },
    { ...base, kind: 'income', date: '2026-09-01', amountCents: 500_000, categoryId: salary.id },
    { ...base, date: '2026-09-03', amountCents: -60_000, categoryId: groceries.id },
  ]).createMany(5)
  await TransactionFactory.merge({
    ...base,
    date: '2026-10-06',
    amountCents: -1_500,
    payee: 'Corner shop',
    cardSuffix: '4321',
  })
    .apply('imported')
    .create()
  // A bank row matched onto a quick-added expense that had no payee: only
  // the bank's text (card-like digits included) says who was paid.
  await TransactionFactory.merge({
    ...base,
    date: '2026-10-07',
    amountCents: -2_500,
    payee: null,
    rawDescription: MCP_BANK_TEXT,
    description: 'Snack bar',
    categoryId: groceries.id,
  }).create()
  const ownersGift = await TransactionFactory.merge({
    ...base,
    date: '2026-10-10',
    amountCents: -30_000,
    payee: 'Jewellery store',
    description: 'Anniversary ring',
    categoryId: gifts.id,
    paidByUserId: owner.id,
    tags: ['anniversary'],
  })
    .apply('private')
    .create()
  const membersGift = await TransactionFactory.merge({
    ...base,
    date: '2026-10-11',
    amountCents: -40_000,
    payee: 'Gadget shop',
    description: 'Headphones for Alex',
    categoryId: electronics.id,
    paidByUserId: member.id,
    createdByUserId: member.id,
    tags: ['birthday'],
  })
    .apply('private')
    .create()
  await TransactionFactory.merge({
    ...base,
    date: '2026-10-12',
    amountCents: -12_000,
    payee: 'Supermarket',
    tags: ['weekly'],
  })
    .apply('split')
    .create()
  await TransferFactory.merge({
    householdId: household.id,
    fromAccountId: everyday.id,
    toAccountId: savings.id,
    date: '2026-10-13',
    amountCents: 100_000,
    createdByUserId: owner.id,
  }).create()

  // A payslip that creates the transfer of its net; Alex then hides the gross.
  const payslip = await client
    .post('/api/v1/payslips')
    .json({
      accountId: wallet.id,
      date: '2026-09-30',
      grossCents: 500_000,
      deductions: [
        { categoryId: taxes.id, amountCents: 125_000 },
        { categoryId: fees.id, amountCents: 5_000 },
      ],
      toAccountId: everyday.id,
      memo: 'September invoice',
    })
    .actingAs(owner)
  payslip.assertStatus(201)
  const gross = await Transaction.query()
    .where('payslip_id', payslip.body().data.id)
    .where('kind', 'income')
    .firstOrFail()
  const hidden = await client
    .patch(`/api/v1/transactions/${gross.id}`)
    .json({ isPrivate: true })
    .actingAs(owner)
  hidden.assertStatus(200)

  const goals = []
  for (const body of [
    { name: 'Holiday', targetCents: 500_000, accountId: savings.id },
    { name: 'Emergency fund', targetCents: 1_000_000, monthlyContributionCents: 50_000 },
  ]) {
    const created = await client.post('/api/v1/goals').json(body).actingAs(owner)
    created.assertStatus(201)
    goals.push(created.body().data)
  }
  const recurring = await client
    .post('/api/v1/recurring')
    .json({
      payee: 'Streaming service',
      cadence: 'monthly',
      amountCents: 1_999,
      nextExpectedDate: '2026-10-20',
      categoryId: electronics.id,
      accountId: everyday.id,
    })
    .actingAs(owner)
  recurring.assertStatus(201)

  return {
    ...fixture,
    everyday,
    savings,
    wallet,
    groceries,
    gifts,
    electronics,
    ownersGift,
    membersGift,
    goals,
  }
}

export type McpHousehold = Awaited<ReturnType<typeof seedMcpHousehold>>

/** Every key found anywhere in `value` (objects inside arrays included). */
export function keysDeep(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, keys)
  } else if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      keys.add(key)
      keysDeep(nested, keys)
    }
  }
  return keys
}
