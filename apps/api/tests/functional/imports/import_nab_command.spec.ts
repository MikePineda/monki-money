import { test } from '@japa/runner'
import ImportNab from '#commands/import_nab'
import ImportRow from '#models/import_row'
import ImportBatch from '#models/import_batch'
import Transaction from '#models/transaction'
import ace from '@adonisjs/core/services/ace'
import app from '@adonisjs/core/services/app'
import drive from '@adonisjs/drive/services/main'
import { freezeClock } from '#tests/helpers/ledger'
import { TransactionFactory } from '#database/factories/transaction_factory'
import HouseholdMember from '#models/household_member'
import type { ApiClient } from '@japa/api-client'
import { nabCsv } from '#tests/helpers/importing'
import {
  EVERYDAY_NUMBER,
  SAVINGS_NUMBER,
  countOf,
  nabHousehold,
  nabLine,
  uploadCsv,
} from '#tests/helpers/imports'

const TODAY = '2026-10-15T09:00:00+10:00'
const SAMPLE = app.makePath('tests/fixtures/nab/sample.csv')

test.group('Imports: import:nab command', (group) => {
  group.each.setup(() => {
    drive.fake()
    ace.ui.switchMode('raw')
    const restoreClock = freezeClock(TODAY)
    return () => {
      ace.ui.switchMode('normal')
      drive.restore()
      restoreClock()
    }
  })

  test('test_import_nab_stages_and_prints_a_summary', async ({ assert }) => {
    const home = await nabHousehold()

    const command = await ace.create(ImportNab, [
      SAMPLE,
      '--account',
      EVERYDAY_NUMBER,
      '--household',
      String(home.household.id),
    ])
    await command.exec()

    command.assertSucceeded()
    const batch = await ImportBatch.query().where('household_id', home.household.id).firstOrFail()
    assert.equal(batch.status, 'staged')
    assert.equal(batch.newCount, 29)
    assert.equal(await countOf(Transaction.query().where('household_id', home.household.id)), 0)
    command.assertLogMatches(/29/)
  })

  test('test_import_nab_confirm_auto_leaves_doubtful_rows_for_the_ui', async ({ assert }) => {
    const home = await nabHousehold()
    await TransactionFactory.merge({
      householdId: home.household.id,
      accountId: home.everyday.id,
      date: '2026-09-19',
      amountCents: -16_340,
      payee: 'FreshCo Market Northvale',
      paidByUserId: home.member.id,
    }).createMany(2)

    const command = await ace.create(ImportNab, [
      SAMPLE,
      '--account',
      String(home.everyday.id),
      '--household',
      String(home.household.id),
      '--confirm-auto',
    ])
    await command.exec()

    command.assertSucceeded()
    const batch = await ImportBatch.query().where('household_id', home.household.id).firstOrFail()
    assert.equal(batch.status, 'staged', 'the ambiguous row still waits for a person')
    const open = await ImportRow.query()
      .where('import_batch_id', batch.id)
      .whereNull('confirmed_at')
    assert.deepEqual(
      open.map((row) => row.resolution),
      ['needs_confirmation']
    )
    // 28 new rows + 4 transfer legs in the everyday account, plus the two manual twins.
    assert.equal(await countOf(Transaction.query().where('account_id', home.everyday.id)), 34)
  })

  test('test_import_nab_fails_for_an_unknown_household_or_account', async () => {
    const home = await nabHousehold()

    const noHousehold = await ace.create(ImportNab, [
      SAMPLE,
      '--account',
      EVERYDAY_NUMBER,
      '--household',
      '999999',
    ])
    await noHousehold.exec()
    noHousehold.assertFailed()

    const noAccount = await ace.create(ImportNab, [
      SAMPLE,
      '--account',
      '000000000',
      '--household',
      String(home.household.id),
    ])
    await noAccount.exec()
    noAccount.assertFailed()
  })

  test('test_import_nab_confirm_staged_confirms_ready_rows_and_leaves_undecided_rows_staged', async ({
    assert,
  }) => {
    const home = await nabHousehold()
    await TransactionFactory.merge({
      householdId: home.household.id,
      accountId: home.everyday.id,
      date: '2026-09-19',
      amountCents: -16_340,
      payee: 'FreshCo Market Northvale',
      paidByUserId: home.member.id,
    }).createMany(2)
    const batch = await stageSample(home.household.id)

    const command = await ace.create(ImportNab, [
      '--confirm-staged',
      String(batch.id),
      '--household',
      String(home.household.id),
    ])
    await command.exec()

    command.assertSucceeded()
    await batch.refresh()
    assert.equal(batch.status, 'staged', 'the ambiguous row still waits for a person')
    const open = await ImportRow.query()
      .where('import_batch_id', batch.id)
      .whereNull('confirmed_at')
    assert.deepEqual(
      open.map((row) => row.resolution),
      ['needs_confirmation']
    )
    assert.equal(await countOf(Transaction.query().where('account_id', home.everyday.id)), 34)
    assert.equal(
      await countOf(ImportBatch.query().where('household_id', home.household.id)),
      1,
      'nothing new is staged'
    )
    command.assertLogMatches(new RegExp(`batch #${batch.id} confirmed: 28 created`))
    command.assertLogMatches(/balance on /)
  })

  test('test_import_nab_confirm_staged_fails_for_a_batch_of_another_household', async ({
    assert,
  }) => {
    const home = await nabHousehold()
    const other = await nabHousehold()
    const batch = await stageSample(home.household.id)

    const command = await ace.create(ImportNab, [
      '--confirm-staged',
      String(batch.id),
      '--household',
      String(other.household.id),
    ])
    await command.exec()

    command.assertFailed()
    command.assertLogMatches(/not found/i)
    await batch.refresh()
    assert.equal(batch.status, 'staged')
    assert.equal(await countOf(Transaction.query().where('household_id', home.household.id)), 0)
    assert.equal(await countOf(Transaction.query().where('household_id', other.household.id)), 0)
  })

  test('test_import_nab_confirm_staged_fails_for_a_closed_batch', async () => {
    const home = await nabHousehold()
    const batch = await stageSample(home.household.id)
    batch.status = 'cancelled'
    await batch.save()

    const command = await ace.create(ImportNab, [
      '--confirm-staged',
      String(batch.id),
      '--household',
      String(home.household.id),
    ])
    await command.exec()

    command.assertFailed()
    command.assertLogMatches(/E_IMPORT_BATCH_CLOSED/)
  })

  test('test_import_nab_confirm_staged_acts_as_the_person_who_uploaded_the_batch', async ({
    client,
    assert,
  }) => {
    const { home, batch, credit } = await memberDebitProvenByAPrivateCredit(client)

    const command = await confirmStaged(batch.id, home.household.id)

    command.assertSucceeded()
    await credit.refresh()
    assert.equal(credit.kind, 'transfer', 'the private credit is the other leg')
    const savings = await Transaction.query().where('account_id', home.savings.id)
    assert.lengthOf(savings, 1, 'no second leg in savings')
    const everyday = await Transaction.query().where('account_id', home.everyday.id).firstOrFail()
    assert.equal(everyday.transferId, credit.transferId)
    assert.equal(everyday.createdByUserId, home.member.id)
  })

  test('test_import_nab_confirm_staged_refuses_when_the_uploader_is_gone ({label})')
    .with([
      { label: 'left the household', user: 'left' },
      { label: 'account deleted', user: 'deleted' },
    ] as const)
    .run(async ({ client, assert }, { user }) => {
      const { home, batch } = await memberDebitProvenByAPrivateCredit(client)
      await HouseholdMember.query().where('user_id', home.member.id).delete()
      if (user === 'deleted') {
        await ImportBatch.query().where('id', batch.id).update({ uploaded_by_user_id: null })
      }

      const command = await confirmStaged(batch.id, home.household.id)

      command.assertFailed()
      command.assertLogMatches(/uploaded batch .* is no longer a member/)
      await batch.refresh()
      assert.equal(batch.status, 'staged')
      assert.equal(await countOf(Transaction.query().where('account_id', home.everyday.id)), 0)
    })

  test('test_import_nab_confirm_staged_files_an_unsure_category_flagged_for_review', async ({
    assert,
  }) => {
    const home = await nabHousehold()
    const batch = await stageSample(home.household.id)
    const unsure = await ImportRow.query()
      .where('import_batch_id', batch.id)
      .where('resolution', 'new')
      .where('suggestion_needs_review', false)
      .firstOrFail()
    // What the classify run leaves when the model is not sure.
    unsure.merge({
      suggestionSource: 'llm',
      suggestionConfidence: 0.5,
      suggestionNeedsReview: true,
    })
    await unsure.save()

    const command = await confirmStaged(batch.id, home.household.id)

    command.assertSucceeded()
    await unsure.refresh()
    const filed = await Transaction.findOrFail(unsure.transactionId)
    assert.equal(filed.categoryId, unsure.suggestedCategoryId)
    assert.isTrue(filed.needsReview, 'the ledger keeps asking about its category')
  })

  test('test_import_nab_confirm_staged_requires_a_household', async ({ assert }) => {
    const home = await nabHousehold()
    const batch = await stageSample(home.household.id)

    const command = await ace.create(ImportNab, ['--confirm-staged', String(batch.id)])
    await command.exec()

    command.assertFailed()
    command.assertLogMatches(/--household/)
    await batch.refresh()
    assert.equal(batch.status, 'staged')
  })
})

/** Stages tests/fixtures/nab/sample.csv into the everyday account with the command itself. */
async function stageSample(householdId: number) {
  const command = await ace.create(ImportNab, [
    SAMPLE,
    '--account',
    EVERYDAY_NUMBER,
    '--household',
    String(householdId),
  ])
  await command.exec()
  command.assertSucceeded()
  return ImportBatch.query().where('household_id', householdId).firstOrFail()
}

async function confirmStaged(batchId: number, householdId: number) {
  const command = await ace.create(ImportNab, [
    '--confirm-staged',
    String(batchId),
    '--household',
    String(householdId),
  ])
  await command.exec()
  return command
}

/**
 * The member's private savings income came from the bank with the reference
 * of the everyday debit the member then staged: its other side, which the
 * owner may not see.
 */
async function memberDebitProvenByAPrivateCredit(client: ApiClient) {
  const home = await nabHousehold({ savingsNumber: SAVINGS_NUMBER })
  const line = (account: string, amount: string) =>
    nabLine({
      date: '01 Oct 26',
      amount,
      account,
      type: 'TRANSFER DEBIT',
      details: 'ONLINE C1000000010 Monthly saving',
      category: 'Internal transfers',
    })
  const credits = await uploadCsv(client, home.member, nabCsv([line(SAVINGS_NUMBER, '250.00')]))
  credits.assertStatus(201)
  const creditBatch = credits.body().data[0].id
  const row = await ImportRow.query().where('import_batch_id', creditBatch).firstOrFail()
  const filed = await client
    .post(`/api/v1/imports/${creditBatch}/confirm`)
    .json({ decisions: [{ rowId: row.id, resolution: 'new' }] })
    .actingAs(home.member)
  filed.assertStatus(200)
  const credit = await Transaction.query().where('account_id', home.savings.id).firstOrFail()
  credit.merge({ isPrivate: true, paidByUserId: home.member.id })
  await credit.save()
  const debits = await uploadCsv(client, home.member, nabCsv([line(EVERYDAY_NUMBER, '-250.00')]))
  debits.assertStatus(201)
  const batch = await ImportBatch.findOrFail(debits.body().data[0].id)
  return { home, batch, credit }
}
