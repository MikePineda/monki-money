import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import type User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import drive from '@adonisjs/drive/services/main'
import Transaction from '#models/transaction'
import TransactionSplit from '#models/transaction_split'
import limiter from '@adonisjs/limiter/services/main'
import type { ApiClient } from '@japa/api-client'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { categoryBySlug, freezeClock } from '#tests/helpers/ledger'
import { connect, SERVER_MCP_URL } from '#tests/helpers/oauth'
import { fixtureLines, nabCsv } from '#tests/helpers/importing'
import { WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { nabHousehold, nabLine, uploadCsv } from '#tests/helpers/imports'

/**
 * The receipt stories end to end, as a person lives them: a real OAuth
 * connection with writing switched on, the real SDK client over the /mcp
 * door with its access token, the tools in the order the instructions ask
 * for, and the bank export that comes later through the real import.
 */

const TODAY = '2026-10-15T09:00:00+10:00'

type Home = Awaited<ReturnType<typeof nabHousehold>>

/**
 * Connects `user` through the whole OAuth dance (writing on unless told
 * otherwise) and answers an SDK client over the door with its token.
 */
async function connectAssistant(client: ApiClient, user: User, write = true) {
  const connection = await connect(client, user, { write })
  const sdk = new Client({ name: 'japa-receipt-story', version: '1.0.0' })
  await sdk.connect(
    new StreamableHTTPClientTransport(new URL(SERVER_MCP_URL), {
      requestInit: { headers: { Authorization: `Bearer ${connection.tokens.access_token}` } },
    })
  )

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await sdk.callTool({ name, arguments: args })
    const text = result.content.find((block) => block.type === 'text')
    return {
      isError: result.isError === true,
      data: result.structuredContent as any,
      text: text?.type === 'text' ? text.text : '',
    }
  }

  async function data(name: string, args: Record<string, unknown> = {}) {
    const answer = await call(name, args)
    if (answer.isError) throw new Error(`${name} failed: ${answer.text}`)
    return answer.data
  }

  return { connection, call, data, close: () => sdk.close() }
}

/** Uploads `lines` as a NAB export and confirms it as `home`'s owner. */
async function importLines(client: ApiClient, home: Home, lines: string[]) {
  const upload = await uploadCsv(client, home.owner, nabCsv(lines))
  upload.assertStatus(201)
  const batchId = upload.body().data[0].id
  const detail = await client.get(`/api/v1/imports/${batchId}`).actingAs(home.owner)
  const confirm = await client.post(`/api/v1/imports/${batchId}/confirm`).actingAs(home.owner)
  confirm.assertStatus(200)
  return detail.body().data.rows as any[]
}

/**
 * The id of `home`'s category `slug`, which list_categories must offer
 * (the model picks the receipt's categories from that answer).
 */
async function categoryId(home: Home, categories: any, slug: string): Promise<number> {
  const { id } = await categoryBySlug(home.household.id, slug)
  const offered = categories.groups.flatMap((group: any) => group.categories)
  if (!offered.some((category: any) => category.id === id)) {
    throw new Error(`list_categories does not offer ${slug}`)
  }
  return id
}

async function linesOf(transactionId: number) {
  const lines = await TransactionSplit.query()
    .where('transaction_id', transactionId)
    .orderBy('sort_order')
  return lines.map((line) => ({ categoryId: line.categoryId, amountCents: line.amountCents }))
}

function writesOf(home: Home) {
  return db
    .from('assistant_writes')
    .where('household_id', home.household.id)
    .orderBy('id')
    .select('transaction_id', 'tool', 'action', 'client_name')
}

async function addedWith(client: ApiClient, home: Home, transactionId: number) {
  const detail = await client.get(`/api/v1/transactions/${transactionId}`).actingAs(home.owner)
  detail.assertStatus(200)
  return detail.body().data.addedWith
}

/** The fixture's Kmart purchase of 26 Sept: the pending hold, then its posted copy. */
function kmartLines(amount = '-9.00') {
  return fixtureLines('pending-then-posted.csv').map((line) => line.replace('-9.00', amount))
}

test.group('MCP: the receipt stories through the real client', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    limiter.clear()
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_receipt_of_an_imported_purchase_is_saved_onto_that_row', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const [, posted] = kmartLines()
    await importLines(client, home, [posted])
    const bankRow = await Transaction.query().where('account_id', home.everyday.id).firstOrFail()
    const assistant = await connectAssistant(client, home.owner)

    const categories = await assistant.data('list_categories')
    const groceries = await categoryId(home, categories, 'groceries')
    const alcohol = await categoryId(home, categories, 'alcohol')
    const household = await categoryId(home, categories, 'home-goods')
    const found = await assistant.data('find_receipt_matches', {
      totalCents: 900,
      date: '2026-09-26',
      currencyCode: 'AUD',
    })
    assert.deepEqual(
      found.matches.map((match: any) => [match.transaction.id, match.canTakeBreakdown]),
      [[bankRow.id, true]]
    )
    const saved = await assistant.data('save_receipt', {
      transactionId: bankRow.id,
      currencyCode: 'AUD',
      lines: [
        { categoryId: groceries, amountCents: 500, memo: 'Bread' },
        { categoryId: alcohol, amountCents: 300, memo: 'Cider' },
      ],
      otherCategoryId: household,
    })

    assert.deepEqual(
      saved.changed.map((row: any) => [row.transactionId, row.before.isSplit, row.after.isSplit]),
      [[bankRow.id, false, true]]
    )
    const search = await assistant.data('search_transactions', { from: '2026-09-01' })
    assert.lengthOf(search.transactions, 1, 'still one row: the breakdown went onto it')
    const [shown] = search.transactions
    assert.include(shown, { id: bankRow.id, isSplit: true, source: 'import' })
    assert.equal(shown.amount.cents, -900)
    assert.deepEqual(
      shown.splits.map((line: any) => [line.categoryId, line.amount.cents, line.memo]),
      [
        [groceries, -500, 'Bread'],
        [alcohol, -300, 'Cider'],
        [household, -100, shown.splits[2].memo],
      ]
    )
    assert.deepEqual(await writesOf(home), [
      {
        transaction_id: bankRow.id,
        tool: 'save_receipt',
        action: 'updated',
        client_name: 'Claude',
      },
    ])
    assert.isNull(await addedWith(client, home, bankRow.id), 'an update never says "added with"')
    await assistant.close()
  })

  test('test_receipt_of_a_surcharged_hold_keeps_its_lines_when_the_posted_copy_upgrades_it', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    // The card added a 3% surcharge: the bank row is $9.27 for a $9.00 receipt.
    const [pending, posted] = kmartLines('-9.27')
    await importLines(client, home, [pending])
    const hold = await Transaction.query().where('account_id', home.everyday.id).firstOrFail()
    assert.equal(hold.status, 'pending')
    const assistant = await connectAssistant(client, home.owner)
    const categories = await assistant.data('list_categories')
    const groceries = await categoryId(home, categories, 'groceries')
    const alcohol = await categoryId(home, categories, 'alcohol')
    const fees = await categoryId(home, categories, 'bank-fees')

    const found = await assistant.data('find_receipt_matches', {
      totalCents: 900,
      date: '2026-09-26',
      currencyCode: 'AUD',
    })
    assert.deepEqual(
      found.matches.map((match: any) => [match.transaction.id, match.overByCents]),
      [[hold.id, 27]]
    )
    await assistant.data('save_receipt', {
      transactionId: hold.id,
      currencyCode: 'AUD',
      lines: [
        { categoryId: groceries, amountCents: 600 },
        { categoryId: alcohol, amountCents: 300 },
      ],
      otherCategoryId: fees,
    })
    const expectedLines = [
      { categoryId: groceries, amountCents: -600 },
      { categoryId: alcohol, amountCents: -300 },
      { categoryId: fees, amountCents: -27 },
    ]
    assert.deepEqual(await linesOf(hold.id), expectedLines, 'the surcharge went on the extra line')

    const rows = await importLines(client, home, [posted])

    assert.include(rows[0].match, { transactionId: hold.id, upgradesPending: true })
    const ledger = await Transaction.query().where('account_id', home.everyday.id)
    assert.lengthOf(ledger, 1, 'the posted copy upgraded the hold, it did not add a row')
    assert.include(ledger[0].serialize(), {
      id: hold.id,
      status: 'cleared',
      isSplit: true,
      amountCents: -927,
    })
    assert.deepEqual(await linesOf(hold.id), expectedLines)
    await assistant.close()
  })

  test('test_receipt_the_bank_has_not_brought_yet_is_added_and_the_later_import_links_it', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    // The last export reaches 20 Sept; the purchase is from the 26th.
    await importLines(client, home, [
      nabLine({ date: '20 Sept 26', amount: '-4.50', details: 'V1111 20/09 SAMPLE CAFE' }),
    ])
    const assistant = await connectAssistant(client, home.owner)
    const categories = await assistant.data('list_categories')
    const groceries = await categoryId(home, categories, 'groceries')
    const alcohol = await categoryId(home, categories, 'alcohol')

    const found = await assistant.data('find_receipt_matches', {
      totalCents: 900,
      date: '2026-09-26',
      currencyCode: 'AUD',
    })
    assert.deepEqual(found.matches, [])
    assert.equal(found.bankThrough, '2026-09-20', 'the purchase is after the bank data')
    const added = await assistant.data('add_transaction', {
      clientId: randomUUID(),
      kind: 'expense',
      date: '2026-09-26',
      accountId: home.everyday.id,
      amountCents: 900,
      currencyCode: 'AUD',
      payee: 'Kmart',
      fromReceipt: true,
      splits: [
        { categoryId: groceries, amountCents: 600 },
        { categoryId: alcohol, amountCents: 300 },
      ],
    })
    assert.isTrue(added.added)
    assert.include(added.transaction, { source: 'receipt', isSplit: true })
    assert.equal(await addedWith(client, home, added.transaction.id), 'Claude')

    const [, posted] = kmartLines()
    const rows = await importLines(client, home, [posted])

    // The bank text names the payee: the matcher links the row on its own.
    assert.equal(rows[0].resolution, 'auto_matched')
    assert.include(rows[0].match, { transactionId: added.transaction.id })
    const purchases = await Transaction.query()
      .where('account_id', home.everyday.id)
      .where('amount_cents', -900)
    assert.lengthOf(purchases, 1, 'the bank row linked the receipt, it did not add a second')
    assert.include(purchases[0].serialize(), {
      id: added.transaction.id,
      source: 'receipt',
      bankDate: '2026-09-29',
      isSplit: true,
    })
    assert.deepEqual(await linesOf(added.transaction.id), [
      { categoryId: groceries, amountCents: -600 },
      { categoryId: alcohol, amountCents: -300 },
    ])
    const writes = await writesOf(home)
    assert.deepEqual(
      writes.map((row) => [row.tool, row.action]),
      [['add_transaction', 'created']]
    )
    await assistant.close()
  })

  test('test_switching_writing_off_in_settings_refuses_the_next_write_call', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const assistant = await connectAssistant(client, home.owner)
    const purchase = (amountCents: number) => ({
      clientId: randomUUID(),
      kind: 'expense',
      date: '2026-10-10',
      accountId: home.everyday.id,
      amountCents,
      currencyCode: 'AUD',
      payee: 'Synthetic Grocer',
    })
    await assistant.data('add_transaction', purchase(1_000))

    // The person switches writing off in Settings > Connections (cookie API).
    const switched = await client
      .patch(`/api/v1/oauth/connections/${assistant.connection.grant.id}`)
      .json({ write: false })
      .actingAs(home.owner)
    switched.assertStatus(200)
    assert.deepEqual(switched.body().data.scopes, ['read'])
    const refused = await assistant.call('add_transaction', purchase(2_000))

    assert.isTrue(refused.isError)
    assert.equal(refused.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await Transaction.query().where('account_id', home.everyday.id), 1)
    // Reading still works on the same connection.
    const search = await assistant.call('search_transactions', { month: '2026-10' })
    assert.isFalse(search.isError)
    await assistant.close()
  })
})
