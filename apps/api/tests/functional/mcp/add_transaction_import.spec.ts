import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import drive from '@adonisjs/drive/services/main'
import Transaction from '#models/transaction'
import limiter from '@adonisjs/limiter/services/main'
import { freezeClock } from '#tests/helpers/ledger'
import { connectWriter } from '#tests/helpers/mcp_write'
import { fixtureLines, nabCsv } from '#tests/helpers/importing'
import { nabHousehold, uploadCsv } from '#tests/helpers/imports'

/**
 * The story: a purchase the bank has not brought yet is added by the
 * assistant; the bank export that later brings it links that row instead
 * of adding a second one (the importer's matcher, unchanged).
 */

const TODAY = '2026-10-15T09:00:00+10:00'

test.group('MCP: add_transaction then the bank import', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    limiter.clear()
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_assistant_added_purchase_is_linked_by_the_later_bank_import', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const { mcp } = await connectWriter(home)
    const added = await mcp.data('add_transaction', {
      clientId: randomUUID(),
      kind: 'expense',
      date: '2026-09-26',
      accountId: home.everyday.id,
      amountCents: 900,
      currencyCode: 'AUD',
      payee: 'Kmart',
    })
    assert.isTrue(added.added)
    const [, postedLine] = fixtureLines('pending-then-posted.csv')

    const upload = await uploadCsv(client, home.owner, nabCsv([postedLine]))
    const batch = upload.body().data[0]
    const detail = await client.get(`/api/v1/imports/${batch.id}`).actingAs(home.owner)
    const [row] = detail.body().data.rows
    assert.equal(row.resolution, 'auto_matched')
    assert.include(row.match, { transactionId: added.transaction.id })
    const confirm = await client.post(`/api/v1/imports/${batch.id}/confirm`).actingAs(home.owner)

    confirm.assertStatus(200)
    const ledger = await Transaction.query().where('account_id', home.everyday.id)
    assert.lengthOf(ledger, 1, 'the bank row linked the assistant’s row')
    assert.include(ledger[0].serialize(), {
      id: added.transaction.id,
      source: 'manual',
      amountCents: -900,
      bankDate: '2026-09-29',
    })
    await mcp.close()
  })

  test('test_assistant_purchase_with_another_payee_waits_for_a_person_instead_of_duplicating', async ({
    client,
    assert,
  }) => {
    const home = await nabHousehold()
    const { mcp } = await connectWriter(home)
    const added = await mcp.data('add_transaction', {
      clientId: randomUUID(),
      kind: 'expense',
      date: '2026-09-26',
      accountId: home.everyday.id,
      amountCents: 900,
      currencyCode: 'AUD',
      payee: 'Birthday candles',
    })
    const [, postedLine] = fixtureLines('pending-then-posted.csv')

    const upload = await uploadCsv(client, home.owner, nabCsv([postedLine]))
    const batch = upload.body().data[0]
    const detail = await client.get(`/api/v1/imports/${batch.id}`).actingAs(home.owner)
    const [row] = detail.body().data.rows

    // Same account, amount and day, but nothing in the bank text matches the
    // payee: the matcher proposes the link and a person confirms it.
    assert.equal(row.resolution, 'needs_confirmation')
    assert.include(row.match, { transactionId: added.transaction.id })
    await mcp.close()
  })
})
