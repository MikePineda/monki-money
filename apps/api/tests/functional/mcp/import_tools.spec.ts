import { test } from '@japa/runner'
import ImportRow from '#models/import_row'
import ImportBatch from '#models/import_batch'
import Transaction from '#models/transaction'
import drive from '@adonisjs/drive/services/main'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import { MAX_CSV_BYTES } from '#importers/bank_csv_parser'
import GrantService from '#services/oauth/grant_service'
import { MCP_WRITES_PER_HOUR_PER_GRANT } from '#mcp/tool'
import { createHousehold } from '#tests/helpers/household'
import { connectWriter } from '#tests/helpers/mcp_write'
import { uploadCsv } from '#tests/helpers/imports'
import { categoryBySlug, freezeClock } from '#tests/helpers/ledger'
import {
  IMPORT_NOT_ALLOWED_MESSAGE,
  NOT_FOUND_MESSAGE,
  STALE_STATE_MESSAGE,
} from '#mcp/tool_errors'
import { keysDeep } from '#tests/helpers/mcp'
import { recordQueries } from '#tests/helpers/queries'
import {
  assistantAnswers,
  assistantCsv,
  BANK_TEXT_FRAGMENTS,
  BANK_TEXT_KEYS,
  importHousehold,
  importReads,
  SYNTHETIC_CARD_TEXT,
  SYNTHETIC_FILE_NAME,
  syntheticCardCsv,
  rowOf,
  traceOf,
  type ImportHome,
} from '#tests/helpers/mcp_import'
import type { ApiClient } from '@japa/api-client'

const TODAY = '2026-10-15T09:00:00+10:00'

/** Stages the fixture through the web, as `home.owner`; answers the batch id. */
async function stagedThroughTheWeb(client: ApiClient, home: ImportHome): Promise<number> {
  const upload = await uploadCsv(client, home.owner, assistantCsv())
  upload.assertStatus(201)
  return upload.body().data[0].id
}

async function answers(home: ImportHome, batchId: number) {
  const groceries = await categoryBySlug(home.household.id, 'groceries')
  const salary = await categoryBySlug(home.household.id, 'salary')
  return assistantAnswers(home, batchId, { groceries: groceries.id, salary: salary.id })
}

async function ledgerCount(home: ImportHome) {
  const rows = await Transaction.query().where('household_id', home.household.id)
  return rows.length
}

/** The reads of a batch's open rows (not confirmed, not superseded) among `statements`. */
function openRowReads(statements: string[]) {
  return statements.filter(
    (sql) =>
      /^select .* from "import_rows"/i.test(sql) &&
      sql.includes('"confirmed_at" is null') &&
      sql.includes('not "resolution" =')
  )
}

async function statusOf(batchId: number) {
  const batch = await ImportBatch.findOrFail(batchId)
  return batch.status
}

/** The trace rows as `[pick(row)]`, oldest first. */
async function traced<Value>(
  home: ImportHome,
  pick: (row: Awaited<ReturnType<typeof traceOf>>[number]) => Value
) {
  const rows = await traceOf(home)
  return rows.map(pick)
}

test.group('MCP import tools', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock(TODAY)
    void limiter.clear()
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  for (const scopes of [['read'], ['read', 'write']]) {
    test(`test_import_tools_are_refused_without_the_import_scope (${scopes.join('+')})`, async ({
      client,
      assert,
    }) => {
      const home = await importHousehold()
      const batchId = await stagedThroughTheWeb(client, home)
      const before = await ledgerCount(home)
      const { mcp } = await connectWriter(home, home.owner, scopes)

      const calls: Array<[string, Record<string, unknown>]> = [
        ['upload_import', { csvText: assistantCsv().toString('utf8') }],
        ['answer_import_questions', { batchId, changes: await answers(home, batchId) }],
        ['confirm_import_batch', { batchId, stateToken: 'a'.repeat(64) }],
      ]
      for (const [tool, args] of calls) {
        const answer = await mcp.call(tool, args)
        assert.isTrue(answer.isError, tool)
        assert.equal(answer.text, IMPORT_NOT_ALLOWED_MESSAGE, tool)
      }
      await mcp.close()

      assert.lengthOf(await ImportBatch.query().where('household_id', home.household.id), 1)
      const rows = await ImportRow.query().where('import_batch_id', batchId)
      assert.isTrue(rows.every((row) => row.decidedAt === null))
      assert.equal(await ledgerCount(home), before)
      assert.lengthOf(await traceOf(home), 0)
    })
  }

  test('test_read_tools_answer_on_a_read_only_grant', async ({ client, assert }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const list = await mcp.data('list_import_batches')
    assert.lengthOf(list.batches, 1)
    assert.include(list.batches[0], {
      id: batchId,
      accountId: home.everyday.id,
      accountName: 'Everyday',
      status: 'staged',
      dateFrom: '2026-10-02',
      dateTo: '2026-10-10',
    })
    assert.isAbove(list.batches[0].openQuestions, 0)
    assert.equal(list.batches[0].blockingQuestions, 1)

    const detail = await mcp.data('get_import_batch', { batchId })
    assert.equal(detail.batch.id, batchId)
    assert.equal(detail.questionCount, detail.questions.length)
    assert.equal(
      detail.questionCount + detail.otherRowCount,
      await ImportRow.query()
        .where('import_batch_id', batchId)
        .then((rows) => rows.length)
    )

    const preview = await mcp.data('preview_import_confirmation', { batchId })
    assert.isFalse(preview.canConfirm)
    assert.match(preview.stateToken, /^[0-9a-f]{64}$/)
    await mcp.close()
  })

  for (const scopes of [['read'], ['read', 'write']]) {
    test(`test_a_grant_without_the_import_scope_never_sees_the_bank_text_of_import_rows (${scopes.join('+')})`, async ({
      client,
      assert,
    }) => {
      const home = await importHousehold()
      const upload = await uploadCsv(client, home.owner, syntheticCardCsv(), {
        filename: SYNTHETIC_FILE_NAME,
      })
      upload.assertStatus(201)
      const batchId: number = upload.body().data[0].id
      const { mcp } = await connectWriter(home, home.owner, scopes)

      const reads = await importReads(mcp, batchId)
      await mcp.close()

      for (const [tool, answer] of Object.entries(reads)) {
        assert.isFalse(answer.isError, `${tool}: ${answer.text}`)
        const keys = keysDeep(answer.data)
        for (const key of BANK_TEXT_KEYS) assert.isFalse(keys.has(key), `${tool} has ${key}`)
        const body = JSON.stringify(answer.result)
        for (const fragment of BANK_TEXT_FRAGMENTS) {
          assert.notInclude(body, fragment, `${tool} leaks ${fragment}`)
        }
      }
      // A row's payee is read from its bank text: omitted too, the rest stays.
      const { get_import_batch: detail, preview_import_confirmation: preview } = reads
      assert.isNotEmpty(detail.data.questions)
      for (const question of detail.data.questions) {
        assert.notProperty(question.current, 'payee')
        assert.properties(question, ['rowId', 'date', 'amount', 'state', 'options'])
      }
      assert.isNotEmpty(preview.data.rows)
      for (const row of preview.data.rows) assert.notProperty(row, 'payee')
      assert.include(reads.list_import_batches.data.batches[0], {
        id: batchId,
        status: 'staged',
      })
    })
  }

  test('test_an_import_grant_sees_the_bank_text_of_import_rows', async ({ client, assert }) => {
    const home = await importHousehold()
    const upload = await uploadCsv(client, home.owner, syntheticCardCsv(), {
      filename: SYNTHETIC_FILE_NAME,
    })
    upload.assertStatus(201)
    const batchId: number = upload.body().data[0].id
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])

    const reads = await importReads(mcp, batchId)
    await mcp.close()

    const row = await rowOf(batchId, SYNTHETIC_CARD_TEXT)
    const question = reads.get_import_batch.data.questions.find(
      (entry: any) => entry.rowId === row.id
    )
    assert.include(question, {
      cardSuffix: '9999',
      bankText: `${SYNTHETIC_CARD_TEXT} 70000000999`,
    })
    assert.property(question, 'bankMerchant')
    assert.property(question, 'bankCategory')
    assert.property(question.current, 'payee')
    assert.equal(reads.list_import_batches.data.batches[0].fileName, SYNTHETIC_FILE_NAME)
    assert.equal(reads.get_import_batch.data.batch.fileName, SYNTHETIC_FILE_NAME)
    assert.equal(reads.preview_import_confirmation.data.batch.fileName, SYNTHETIC_FILE_NAME)
    for (const entry of reads.preview_import_confirmation.data.rows) {
      assert.property(entry, 'payee')
    }
  })

  test('test_get_import_batch_offers_the_choices_the_review_screen_offers', async ({
    client,
    assert,
  }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])

    const detail = await mcp.data('get_import_batch', { batchId })
    await mcp.close()

    // The possible match: blocking, with its candidates to link and the other choices.
    const match = await rowOf(batchId, 'V2222 01/10 FRESHCO')
    const question = detail.questions.find((entry: any) => entry.rowId === match.id)
    assert.isTrue(question.blocking)
    assert.equal(question.state, 'doubtful')
    assert.equal(question.bankText, 'V2222 01/10 FRESHCO MARKET NORTHVALE 70000000804')
    const actions = question.options.map((option: any) => option.action)
    assert.includeMembers(actions, ['accept', 'link', 'link_other', 'category', 'ignore'])
    const linked = question.options
      .filter((option: any) => option.action === 'link' || option.action === 'link_other')
      .map((option: any) => option.change.matchTransactionId)
    assert.sameMembers(
      linked,
      home.twins.map((twin) => twin.id)
    )
    const category = question.options.find((option: any) => option.action === 'category')
    assert.deepEqual(category.change, { resolution: 'new' })
    assert.equal(category.fill, 'categoryId')

    // The accounts and people a `fill` names.
    assert.deepEqual(
      detail.transferAccounts.map((account: any) => account.name),
      ['Savings', 'Hnry']
    )
    assert.sameMembers(
      detail.people.map((person: any) => person.userId),
      [home.owner.id, home.member.id]
    )
  })

  test('test_upload_import_stages_like_the_app_and_leaves_one_trace_per_batch', async ({
    assert,
  }) => {
    const home = await importHousehold()
    const { mcp, grant } = await connectWriter(home, home.owner, ['read', 'import'])

    const staged = await mcp.data('upload_import', {
      csvText: assistantCsv().toString('utf8'),
      fileName: 'october.csv',
    })

    assert.lengthOf(staged.batches, 1)
    const [{ batch }] = staged.batches
    assert.include(batch, {
      status: 'staged',
      accountId: home.everyday.id,
      fileName: 'october.csv',
    })
    const stored = await ImportBatch.findOrFail(batch.id)
    assert.equal(stored.uploadedByUserId, home.owner.id)
    assert.isNotNull(stored.filePath, 'the file is archived like an upload through the app')
    assert.deepEqual(await traceOf(home), [
      {
        transaction_id: null,
        target_type: 'import_batch',
        target_id: batch.id,
        tool: 'upload_import',
        action: 'import_uploaded',
        oauth_grant_id: grant.id,
      },
    ])

    // The same file again is refused by the stager, as in the app.
    const again = await mcp.call('upload_import', { csvText: assistantCsv().toString('utf8') })
    assert.isTrue(again.isError)
    assert.match(again.text, /import waiting for review/)
    assert.lengthOf(await traceOf(home), 1)
    await mcp.close()
  })

  test('test_upload_import_measures_the_size_limit_in_utf8_bytes', async ({ assert }) => {
    const home = await importHousehold()
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])

    // Under the limit in characters, over it in bytes (two bytes each).
    const csvText = 'é'.repeat(MAX_CSV_BYTES / 2 + 1)
    assert.isBelow(csvText.length, MAX_CSV_BYTES)
    const answer = await mcp.call('upload_import', { csvText })
    await mcp.close()

    assert.isTrue(answer.isError)
    assert.match(answer.text, /larger than 2 MB/)
    assert.lengthOf(await ImportBatch.query().where('household_id', home.household.id), 0)
    assert.lengthOf(await traceOf(home), 0)
  })

  test('test_upload_import_refuses_a_file_that_is_not_a_bank_export', async ({ assert }) => {
    const home = await importHousehold()
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])

    const answer = await mcp.call('upload_import', { csvText: 'hello,world\n1,2\n' })
    await mcp.close()

    assert.isTrue(answer.isError)
    assert.equal(answer.text, 'This is not a bank export we can read yet.')
    assert.lengthOf(await traceOf(home), 0)
  })

  test('test_answer_import_questions_is_all_or_nothing_with_the_apps_messages', async ({
    client,
    assert,
  }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const other = await createHousehold({ taxonomy: true })
    const foreign = await categoryBySlug(other.household.id, 'groceries')
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])
    const [deli] = await answers(home, batchId)

    const refused = await mcp.call('answer_import_questions', {
      batchId,
      changes: [deli, { rowId: deli.rowId, categoryId: foreign.id }],
    })

    assert.isTrue(refused.isError)
    assert.equal(refused.text, NOT_FOUND_MESSAGE)
    const row = await ImportRow.findOrFail(deli.rowId)
    assert.isNull(row.decidedAt)
    assert.lengthOf(await traceOf(home), 0)

    // A rule only the service checks: split lines that miss the amount.
    const invalid = await mcp.call('answer_import_questions', {
      batchId,
      changes: [
        deli,
        {
          rowId: deli.rowId,
          splits: [
            { categoryId: deli.categoryId, amountCents: 100 },
            { categoryId: deli.categoryId, amountCents: 100 },
          ],
        },
      ],
    })
    assert.isTrue(invalid.isError)
    assert.match(invalid.text, /^Invalid input: changes\.1\./)
    await row.refresh()
    assert.isNull(row.decidedAt)

    const answered = await mcp.data('answer_import_questions', { batchId, changes: [deli] })
    await mcp.close()
    assert.isUndefined(answered.questions.find((entry: any) => entry.rowId === deli.rowId))
    await row.refresh()
    assert.include(row.decision, { payee: 'Riverside Deli' })
    assert.deepEqual(await traced(home, (entry) => [entry.action, entry.target_id]), [
      ['import_answered', batchId],
    ])
  })

  test('test_confirm_writes_the_ledger_and_leaves_one_trace_and_no_added_with', async ({
    client,
    assert,
  }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])
    await mcp.data('answer_import_questions', { batchId, changes: await answers(home, batchId) })

    const preview = await mcp.data('preview_import_confirmation', { batchId })
    assert.isTrue(preview.canConfirm)
    assert.deepEqual(preview.undecidedRowIds, [])
    const result = await mcp.data('confirm_import_batch', {
      batchId,
      stateToken: preview.stateToken,
    })
    await mcp.close()

    assert.include(result, {
      batchId,
      status: 'completed',
      created: preview.wouldCreate,
      matched: preview.wouldMatch,
      transfers: preview.wouldTransfer,
      ignored: preview.wouldIgnore,
      remaining: 0,
    })
    assert.deepEqual(await traced(home, (entry) => [entry.tool, entry.action, entry.target_id]), [
      ['answer_import_questions', 'import_answered', batchId],
      ['confirm_import_batch', 'import_confirmed', batchId],
    ])
    // An imported movement is the bank's, never "Added with" the assistant.
    const imported = await Transaction.query()
      .where('household_id', home.household.id)
      .where('source', 'import')
      .firstOrFail()
    const detail = await client.get(`/api/v1/transactions/${imported.id}`).actingAs(home.owner)
    detail.assertStatus(200)
    assert.isNull(detail.body().data.addedWith)
    assert.isNull(detail.body().data.changedWith)
    // The household export copes with import traces (no transaction) and names none.
    const exported = await client.get('/api/v1/household/export').actingAs(home.owner)
    exported.assertStatus(200)
    assert.isTrue(
      exported.body().transactions.every((row: { addedWith: string | null }) => !row.addedWith)
    )
  })

  test('test_an_import_action_needs_an_import_batch_target_and_a_known_action', async ({
    client,
    assert,
  }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const base = {
      household_id: home.household.id,
      client_name: 'Claude',
      tool: 'upload_import',
      created_at: new Date(),
    }
    const insert = (values: Record<string, unknown>) =>
      db.transaction((trx) => trx.table('assistant_writes').insert({ ...base, ...values }))

    await insert({ target_type: 'import_batch', target_id: batchId, action: 'import_uploaded' })
    await assert.rejects(
      // Defaults to a transaction target without a transaction: both CHECKs refuse it.
      () => insert({ action: 'import_uploaded' }),
      /assistant_writes_(transaction|import)_target/
    )
    await assert.rejects(
      () => insert({ target_type: 'goal', target_id: batchId, action: 'import_confirmed' }),
      /assistant_writes_import_target/
    )
    await assert.rejects(
      () => insert({ target_type: 'import_batch', target_id: batchId, action: 'deleted' }),
      /assistant_writes_action_known/
    )
    assert.lengthOf(await traceOf(home), 1)
  })

  test('test_the_trace_of_a_discarded_batch_stays_until_the_household_goes', async ({
    client,
    assert,
  }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])
    await mcp.data('answer_import_questions', { batchId, changes: await answers(home, batchId) })
    await mcp.close()

    // Like every other trace target, the batch id has no FK (migration 077).
    await ImportBatch.query().where('id', batchId).delete()
    assert.deepEqual(await traced(home, (entry) => [entry.target_type, entry.target_id]), [
      ['import_batch', batchId],
    ])
  })

  test('test_confirm_refuses_undecided_rows_and_writes_nothing', async ({ client, assert }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const before = await ledgerCount(home)
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])

    const preview = await mcp.data('preview_import_confirmation', { batchId })
    const match = await rowOf(batchId, 'V2222 01/10 FRESHCO')
    assert.include(preview.undecidedRowIds, match.id)
    const answer = await mcp.call('confirm_import_batch', {
      batchId,
      stateToken: preview.stateToken,
    })
    await mcp.close()

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'Some movements still need your decision.')
    assert.include(answer.text, `Row ids: ${preview.undecidedRowIds.join(', ')}.`)
    assert.equal(await ledgerCount(home), before)
    assert.equal(await statusOf(batchId), 'staged')
    assert.lengthOf(await traceOf(home), 0)
  })

  test('test_confirm_with_a_stale_state_token_writes_nothing', async ({ client, assert }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const [deli, ...rest] = await answers(home, batchId)
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])
    await mcp.data('answer_import_questions', { batchId, changes: rest })
    const preview = await mcp.data('preview_import_confirmation', { batchId })
    assert.isTrue(preview.canConfirm)
    const before = await ledgerCount(home)

    // The person answers another row in the app after the preview.
    const patched = await client
      .patch(`/api/v1/imports/${batchId}/rows`)
      .json({ changes: [deli] })
      .actingAs(home.member)
    patched.assertStatus(200)

    const answer = await mcp.call('confirm_import_batch', {
      batchId,
      stateToken: preview.stateToken,
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, STALE_STATE_MESSAGE)
    assert.equal(await ledgerCount(home), before)
    assert.equal(await statusOf(batchId), 'staged')
    assert.deepEqual(await traced(home, (entry) => entry.action), ['import_answered'])

    // A fresh preview confirms.
    const fresh = await mcp.data('preview_import_confirmation', { batchId })
    assert.notEqual(fresh.stateToken, preview.stateToken)
    await mcp.data('confirm_import_batch', { batchId, stateToken: fresh.stateToken })
    await mcp.close()
    assert.equal(await statusOf(batchId), 'completed')
  })

  test('test_confirm_reads_the_rows_it_checks_the_state_token_against_under_a_row_lock', async ({
    client,
    assert,
  }) => {
    // A classify run writes row suggestions without the batch lock: the
    // token check must lock the rows it reads, so a classify commit either
    // lands before it (stale token) or waits until the confirm commits.
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])
    await mcp.data('answer_import_questions', { batchId, changes: await answers(home, batchId) })

    let preview: { stateToken: string } = { stateToken: '' }
    const previewStatements = await recordQueries(async () => {
      preview = await mcp.data('preview_import_confirmation', { batchId })
    })
    const previewReads = previewStatements.filter((sql) => sql.includes('from "import_rows"'))
    const confirmReads = openRowReads(
      await recordQueries(() =>
        mcp.data('confirm_import_batch', { batchId, stateToken: preview.stateToken })
      )
    )
    await mcp.close()

    assert.isNotEmpty(previewReads)
    assert.isTrue(previewReads.every((sql) => !/ for update/i.test(sql)))
    // The token check's read and the confirmer's own.
    assert.isAtLeast(confirmReads.length, 2)
    assert.isTrue(
      confirmReads.every((sql) => / for update/i.test(sql)),
      confirmReads.join('\n')
    )
    assert.equal(await statusOf(batchId), 'completed')
  })

  const ENDINGS = {
    switched_off: (home: ImportHome, grantId: number) =>
      new GrantService().setScopes(home.owner, grantId, { import: false }),
    disconnected: (home: ImportHome, grantId: number) =>
      new GrantService().revokeConnection(home.owner, grantId),
  }

  for (const [ending, end] of Object.entries(ENDINGS)) {
    test(`test_confirm_after_the_import_permission_${ending}_is_refused_at_commit`, async ({
      client,
      assert,
    }) => {
      const home = await importHousehold()
      const batchId = await stagedThroughTheWeb(client, home)
      // The connection was resolved with `import` on: its pre-check passes.
      const { mcp, grant } = await connectWriter(home, home.owner, ['read', 'import'])
      await mcp.data('answer_import_questions', {
        batchId,
        changes: await answers(home, batchId),
      })
      const preview = await mcp.data('preview_import_confirmation', { batchId })
      const before = await ledgerCount(home)

      await end(home, grant.id)
      const answer = await mcp.call('confirm_import_batch', {
        batchId,
        stateToken: preview.stateToken,
      })
      await mcp.close()

      assert.isTrue(answer.isError)
      assert.equal(answer.text, IMPORT_NOT_ALLOWED_MESSAGE)
      assert.equal(await ledgerCount(home), before)
      const batch = await ImportBatch.findOrFail(batchId)
      assert.equal(batch.status, 'staged')
      const rows = await ImportRow.query().where('import_batch_id', batchId)
      assert.isTrue(rows.every((row) => row.confirmedAt === null || row.resolution === 'duplicate'))
      assert.deepEqual(await traced(home, (entry) => entry.action), ['import_answered'])
    })
  }

  test('test_a_write_only_grant_cannot_spend_its_write_permission_on_imports', async ({
    client,
    assert,
  }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    // Resolved with import on, but the row says read + write: refused at commit.
    const { mcp, grant } = await connectWriter(home, home.owner, ['read', 'write', 'import'])
    await new GrantService().setScopes(home.owner, grant.id, { import: false })

    const answer = await mcp.call('answer_import_questions', {
      batchId,
      changes: await answers(home, batchId),
    })
    await mcp.close()

    assert.isTrue(answer.isError)
    assert.equal(answer.text, IMPORT_NOT_ALLOWED_MESSAGE)
    const rows = await ImportRow.query().where('import_batch_id', batchId)
    assert.isTrue(rows.every((row) => row.decidedAt === null))
    assert.lengthOf(await traceOf(home), 0)
  })

  test('test_an_upload_after_the_import_permission_was_switched_off_stages_nothing', async ({
    assert,
  }) => {
    const home = await importHousehold()
    const { mcp, grant } = await connectWriter(home, home.owner, ['read', 'import'])
    await new GrantService().setScopes(home.owner, grant.id, { import: false })

    const answer = await mcp.call('upload_import', { csvText: assistantCsv().toString('utf8') })
    await mcp.close()

    assert.isTrue(answer.isError)
    assert.equal(answer.text, IMPORT_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await ImportBatch.query().where('household_id', home.household.id), 0)
    assert.lengthOf(await traceOf(home), 0)
  })

  test('test_another_households_batch_is_not_found_for_every_tool', async ({ client, assert }) => {
    const theirs = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, theirs)
    const home = await importHousehold()
    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])

    for (const [tool, args] of [
      ['get_import_batch', { batchId }],
      ['preview_import_confirmation', { batchId }],
      ['answer_import_questions', { batchId, changes: [{ rowId: 1, resolution: 'ignored' }] }],
      ['confirm_import_batch', { batchId, stateToken: 'a'.repeat(64) }],
    ] as const) {
      const answer = await mcp.call(tool, args)
      assert.isTrue(answer.isError, tool)
      assert.equal(answer.text, NOT_FOUND_MESSAGE, tool)
    }
    const list = await mcp.data('list_import_batches')
    await mcp.close()
    assert.lengthOf(list.batches, 0)
    assert.equal(await statusOf(batchId), 'staged')
  })

  test('test_a_row_linked_to_the_partners_private_movement_is_masked_and_cannot_be_answered', async ({
    client,
    assert,
  }) => {
    const home = await importHousehold()
    const gift = await client
      .post('/api/v1/transactions')
      .json({
        accountId: home.everyday.id,
        kind: 'expense',
        date: '2026-10-08',
        amountCents: 5_420,
        payee: 'FreshCo surprise',
        isPrivate: true,
      })
      .actingAs(home.member)
    gift.assertStatus(201)
    const batchId = await stagedThroughTheWeb(client, home)
    const row = await rowOf(batchId, 'V1111 08/10 FRESHCO')
    assert.equal(row.matchTransactionId, gift.body().data.id)

    // As the web shows it to the owner.
    const web = await client.get(`/api/v1/imports/${batchId}`).actingAs(home.owner)
    const masked = web.body().data.rows.find((entry: any) => entry.id === row.id)
    assert.isTrue(masked.isMasked)

    const { mcp } = await connectWriter(home, home.owner, ['read', 'import'])
    const preview = await mcp.data('preview_import_confirmation', { batchId })
    // Paid by the other card than the partner's: a possible match, still to decide.
    assert.include(preview.undecidedRowIds, row.id)

    const detail = await mcp.data('get_import_batch', { batchId, limit: 200 })
    const asked = detail.questions.find((entry: any) => entry.rowId === row.id)
    assert.include(asked, { isMasked: true, bankText: null, bankMerchant: null, blocking: true })
    assert.deepEqual(asked.options, [])
    assert.isNull(asked.match.payee)
    assert.notInclude(JSON.stringify(detail), 'FreshCo surprise')
    assert.notInclude(JSON.stringify(preview), 'FreshCo surprise')
    assert.notInclude(JSON.stringify(detail), '70000000801')

    const answer = await mcp.call('answer_import_questions', {
      batchId,
      changes: [{ rowId: row.id, resolution: 'ignored' }],
    })
    await mcp.close()
    assert.isTrue(answer.isError)
    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    await row.refresh()
    assert.isNull(row.decidedAt)

    // The partner sees their own row in full.
    const { mcp: partner } = await connectWriter(home, home.member, ['read'])
    const theirs = await partner.data('get_import_batch', { batchId, limit: 200 })
    await partner.close()
    const own = theirs.questions.find((entry: any) => entry.rowId === row.id)
    assert.include(own, { isMasked: false })
    assert.equal(own.match.payee, 'FreshCo surprise')
    assert.isNotEmpty(own.options)
  })

  test('test_import_calls_share_the_hourly_cap_with_write_calls', async ({ client, assert }) => {
    const home = await importHousehold()
    const batchId = await stagedThroughTheWeb(client, home)
    const { mcp, grant } = await connectWriter(home, home.owner, ['read', 'write', 'import'])
    const groceries = await categoryBySlug(home.household.id, 'groceries')
    const [twin] = home.twins

    const half = MCP_WRITES_PER_HOUR_PER_GRANT / 2
    for (let call = 0; call < half; call++) {
      await mcp.data('categorize_transactions', {
        transactionIds: [twin.id],
        categoryId: groceries.id,
      })
    }
    const [deli] = await answers(home, batchId)
    for (let call = 0; call < MCP_WRITES_PER_HOUR_PER_GRANT - half; call++) {
      await mcp.data('answer_import_questions', { batchId, changes: [deli] })
    }

    const importRefused = await mcp.call('answer_import_questions', { batchId, changes: [deli] })
    const writeRefused = await mcp.call('categorize_transactions', {
      transactionIds: [twin.id],
      categoryId: groceries.id,
    })
    // Reading never counts.
    await mcp.data('get_import_batch', { batchId })
    await mcp.close()

    assert.isTrue(importRefused.isError)
    assert.match(importRefused.text, /^Too many changes in the last hour/)
    assert.isTrue(writeRefused.isError)
    assert.match(writeRefused.text, /^Too many changes in the last hour/)
    const remaining = await limiter
      .use({ requests: MCP_WRITES_PER_HOUR_PER_GRANT, duration: '1 hour' })
      .remaining(`mcp_write_${grant.id}`)
    assert.equal(remaining, 0)
  })
})
