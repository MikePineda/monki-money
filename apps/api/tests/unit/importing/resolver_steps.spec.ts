import { test } from '@japa/runner'
import { TAXONOMY } from '@monkimoney/shared'
import {
  defaultResolverSteps,
  draftFor,
  resolveRows,
  unpairedStagedLegs,
} from '#domain/importing/resolver_steps'
import { stageRows } from '#domain/importing/staging'
import {
  type CategorySuggester,
  CategorySuggesterChain,
} from '#domain/importing/suggesters/category_suggester'
import { NabCategorySuggester } from '#domain/importing/suggesters/nab_category_suggester'
import { NoneSuggester } from '#domain/importing/suggesters/none_suggester'
import { RuleSuggester } from '#domain/importing/suggesters/rule_suggester'
import type { MerchantRule, ResolverContext, StagedRow } from '#domain/importing/types'
import { mapNabCategory } from '#importers/nab/category_map'
import { NAB_SYSTEM_RULES, resolveSystemRules } from '#importers/nab/system_rules'
import { parseBankCsv } from '#importers/registry'
import {
  candidate,
  householdAccount,
  merchantRule,
  nabFixture,
  stagedRow,
  transferLeg,
} from '#tests/helpers/importing'

const EVERYDAY = 1
const SAVINGS = 2
const HNRY = 3
const SLUGS = TAXONOMY.flatMap((group) => group.categories.map((category) => category.slug))
const CATEGORY_IDS = new Map(SLUGS.map((slug, index) => [slug, index + 100]))
const id = (slug: string) => CATEGORY_IDS.get(slug)!

function systemRules(): MerchantRule[] {
  return resolveSystemRules(NAB_SYSTEM_RULES, {
    categoryIdBySlug: CATEGORY_IDS,
    accounts: [
      { id: EVERYDAY, institution: 'NAB', kind: 'transaction' },
      { id: SAVINGS, institution: 'NAB', kind: 'savings' },
      { id: HNRY, institution: 'Hnry', kind: 'wallet' },
    ],
  }).map((seed, index) => ({ ...seed, id: index + 1 }))
}

function stagingSuggester(rules: readonly MerchantRule[]): CategorySuggester {
  return new CategorySuggesterChain([
    new RuleSuggester(rules),
    new NabCategorySuggester(mapNabCategory, CATEGORY_IDS),
    new NoneSuggester(),
  ])
}

function context(overrides: Partial<ResolverContext> = {}): ResolverContext {
  return {
    existingHashes: new Set(),
    candidates: [],
    transferLegs: [],
    rules: [],
    accounts: [],
    importedAccountIds: new Set(),
    ...overrides,
  }
}

function resolve(rows: StagedRow[], ctx: ResolverContext) {
  return resolveRows(rows, ctx, defaultResolverSteps(stagingSuggester(ctx.rules)))
}

function sampleRows(): StagedRow[] {
  return stageRows(parseBankCsv(nabFixture('sample.csv')).rows, {
    accountId: EVERYDAY,
    today: '2026-10-15',
  })
}

const linkedTransfer = stagedRow({
  amountCents: -75000,
  bankDate: '2026-07-31',
  date: '2026-07-31',
  details: 'ONLINE A1000000001 Linked Acc Trns SAMPLE HOUSEHO',
  transferReference: 'A1000000001',
  descriptionNormalized: 'Linked Acc Trns SAMPLE HOUSEHO',
  nabCategory: 'Internal transfers',
  nabMerchant: null,
  merchantKey: 'linked acc trns sample househo',
  merchantFullKey: 'linked acc trns sample househo',
  cardSuffix: null,
})

/** A 25.00 debit of the everyday account to savings (`savingContext`'s learned rule). */
function savingDebit({ date, ...overrides }: Partial<StagedRow> & { date: string }): StagedRow {
  return stagedRow({
    accountId: EVERYDAY,
    amountCents: -2500,
    date,
    bankDate: date,
    externalHash: `saving-${date}-${overrides.transferReference ?? ''}`,
    details: `${overrides.transferReference ? `ONLINE ${overrides.transferReference} ` : ''}Monthly saving`,
    descriptionNormalized: 'Monthly saving',
    merchantKey: 'monthly saving',
    merchantFullKey: 'monthly saving',
    nabCategory: 'Internal transfers',
    nabMerchant: null,
    cardSuffix: null,
    ...overrides,
  })
}

/** Both accounts imported before, and a learned rule sends `Monthly saving` to savings. */
function savingContext(overrides: Partial<ResolverContext>): ResolverContext {
  return context({
    accounts: [
      householdAccount({ id: EVERYDAY, kind: 'transaction' }),
      householdAccount({ id: SAVINGS }),
    ],
    rules: [
      merchantRule({ pattern: 'monthly saving', categoryId: null, transferAccountId: SAVINGS }),
    ],
    importedAccountIds: new Set([EVERYDAY, SAVINGS]),
    ...overrides,
  })
}

/** Deterministic numbers in [0, 1) (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test.group('Importing / resolver', () => {
  test('test_reimporting_the_same_file_is_all_duplicates', async ({ assert }) => {
    const rows = sampleRows()
    let suggestCalls = 0
    const spy: CategorySuggester = {
      async suggest(inputs) {
        suggestCalls++
        return inputs.map(() => null)
      },
    }
    const resolved = await resolveRows(
      rows,
      context({ existingHashes: new Set(rows.map((row) => row.externalHash)) }),
      defaultResolverSteps(spy)
    )
    assert.isTrue(resolved.every((row) => row.resolution === 'duplicate' && row.settled))
    assert.isTrue(resolved.every((row) => row.reasons.join() === 'duplicate_hash'))
    assert.equal(suggestCalls, 0)
  })

  test('test_zero_amount_rows_are_ignored', async ({ assert }) => {
    const [zero] = await resolve([stagedRow({ amountCents: 0 })], context())
    assert.include(zero, { resolution: 'ignored', settled: true, suggestion: null })
    assert.deepEqual(zero.reasons, ['zero_amount'])
  })

  test('test_internal_transfer_with_a_known_other_leg_is_a_transfer_leg', async ({ assert }) => {
    // The savings bank row of the same transfer, already in the ledger: same reference.
    const leg = transferLeg({
      accountId: SAVINGS,
      amountCents: 75000,
      date: '2026-08-01',
      bankRow: { reference: 'A1000000001', internalTransfer: true },
    })
    const [resolved] = await resolve([linkedTransfer], context({ transferLegs: [leg] }))
    assert.equal(resolved.resolution, 'transfer_leg')
    assert.equal(resolved.transfer?.counterpartAccountId, SAVINGS)
    assert.equal(resolved.transfer?.oppositeLeg, leg)
    assert.isNull(resolved.suggestion)
    assert.isFalse(resolved.needsReview)
  })

  test('test_two_rows_never_claim_the_same_opposite_leg', async ({ assert }) => {
    const leg = transferLeg({ accountId: SAVINGS, amountCents: 75000, date: '2026-07-31' })
    const twin = { ...linkedTransfer, externalHash: 'hash-2' }
    const [first, second] = await resolve([linkedTransfer, twin], context({ transferLegs: [leg] }))
    assert.equal(first.transfer?.oppositeLeg, leg)
    assert.isNull(second.transfer?.oppositeLeg)
    assert.equal(second.resolution, 'needs_confirmation')
  })

  test('test_transfer_with_unknown_destination_needs_confirmation', async ({ assert }) => {
    const [resolved] = await resolve([linkedTransfer], context())
    assert.equal(resolved.resolution, 'needs_confirmation')
    assert.deepEqual(resolved.reasons, ['transfer_destination_unknown'])
    assert.isNull(resolved.suggestion)
  })

  test('test_a_guessed_transfer_destination_is_a_transfer_leg_flagged_for_review', async ({
    assert,
  }) => {
    const freeMemo = {
      ...linkedTransfer,
      details: 'ONLINE A1000000002 Honeymoon SAMPLE HOUSEHO',
      detailsRaw: 'ONLINE A1000000002 Honeymoon SAMPLE HOUSEHO',
      descriptionNormalized: 'Honeymoon SAMPLE HOUSEHO',
      merchantKey: 'honeymoon sample househo',
      merchantFullKey: 'honeymoon sample househo',
    }
    const accounts = [
      householdAccount({ id: EVERYDAY, institution: 'NAB', kind: 'transaction' }),
      householdAccount({ id: SAVINGS, institution: 'NAB', kind: 'savings' }),
      householdAccount({ id: HNRY, institution: 'Hnry', kind: 'wallet' }),
    ]

    const [resolved] = await resolve([freeMemo], context({ rules: systemRules(), accounts }))
    assert.equal(resolved.resolution, 'transfer_leg')
    assert.equal(resolved.transfer?.counterpartAccountId, SAVINGS)
    assert.isTrue(resolved.needsReview, 'the only possible account is a guess')
    assert.deepEqual(resolved.reasons, ['transfer_destination_guessed'])
    assert.isNull(resolved.suggestion)

    // A known leg or rule is no guess.
    const [linked] = await resolve([linkedTransfer], context({ rules: systemRules(), accounts }))
    assert.equal(linked.resolution, 'transfer_leg')
    assert.isFalse(linked.needsReview)
    assert.deepEqual(linked.reasons, [])

    const twoSavings = [...accounts, householdAccount({ id: 4, institution: 'NAB' })]
    const [ambiguous] = await resolve([freeMemo], context({ accounts: twoSavings }))
    assert.equal(ambiguous.resolution, 'needs_confirmation')
    assert.deepEqual(ambiguous.reasons, ['transfer_destination_unknown'])
  })

  test('test_a_holder_known_in_several_accounts_waits_for_a_person_with_the_candidates', async ({
    assert,
  }) => {
    const accounts = [
      householdAccount({ id: EVERYDAY, institution: 'NAB', kind: 'transaction' }),
      householdAccount({ id: SAVINGS, institution: 'NAB', kind: 'savings' }),
      householdAccount({ id: 4, institution: 'NAB', kind: 'savings' }),
    ]
    const holderKey = 'linked acc trns sample househo'
    const linkedHolders = [
      { holderKey, accountId: 4 },
      { holderKey, accountId: SAVINGS },
    ]

    const [resolved] = await resolve([linkedTransfer], context({ accounts, linkedHolders }))

    assert.equal(resolved.resolution, 'needs_confirmation')
    assert.isNull(resolved.transfer?.counterpartAccountId)
    assert.deepEqual(resolved.transfer?.candidateAccountIds, [SAVINGS, 4])
    assert.deepEqual(resolved.reasons, ['transfer_destination_unknown'])

    // Known in one account only: a confident transfer leg.
    const [single] = await resolve(
      [linkedTransfer],
      context({ accounts, linkedHolders: [linkedHolders[0]] })
    )
    assert.equal(single.resolution, 'transfer_leg')
    assert.equal(single.transfer?.counterpartAccountId, 4)
    assert.isFalse(single.needsReview)
    assert.deepEqual(single.reasons, [])
  })

  test('test_transfer_already_entered_by_hand_is_offered_as_a_match', async ({ assert }) => {
    const manualLeg = candidate({ id: 77, amountCents: -75000, date: '2026-07-31', payee: null })
    const [resolved] = await resolve([linkedTransfer], context({ candidates: [manualLeg] }))
    assert.equal(resolved.resolution, 'needs_confirmation')
    assert.equal(resolved.matchTransactionId, 77)
    assert.isNotNull(resolved.transfer)
    assert.include(resolved.reasons, 'possible_match')
  })

  test('test_a_leg_filed_under_another_account_is_claimed_with_its_reason', async ({ assert }) => {
    const credit = {
      ...linkedTransfer,
      accountId: 4,
      amountCents: 75000,
      details: 'ONLINE A1000000001 Bills',
      descriptionNormalized: 'Bills',
      transferReference: 'A1000000001',
    }
    const parked = candidate({
      id: 88,
      accountId: 4,
      amountCents: 75000,
      date: '2026-07-31',
      payee: null,
      transferLeg: true,
      parkedInAccountId: SAVINGS,
      provenReference: 'A1000000001',
    })

    const [claimed] = await resolve([credit], context({ candidates: [parked] }))

    assert.equal(claimed.resolution, 'auto_matched')
    assert.equal(claimed.matchTransactionId, 88)
    assert.include(claimed.reasons, 'transfer_filed_elsewhere')
    // Nothing proves it: a person picks, with the reason.
    const unproven = { ...parked, provenReference: null }
    const [asked] = await resolve([credit], context({ candidates: [unproven] }))
    assert.equal(asked.resolution, 'needs_confirmation')
    assert.includeMembers(asked.reasons, ['possible_match', 'transfer_filed_elsewhere'])
    const [twin] = await resolve(
      [credit],
      context({ candidates: [unproven, { ...unproven, id: 89 }] })
    )
    assert.equal(twin.resolution, 'needs_confirmation')
  })

  test('test_manual_entry_is_auto_matched_and_gets_no_suggestion', async ({ assert }) => {
    const [resolved] = await resolve(
      [stagedRow()],
      context({ candidates: [candidate({ id: 100 })] })
    )
    assert.include(resolved, {
      resolution: 'auto_matched',
      matchTransactionId: 100,
      matchScore: 95,
      suggestion: null,
      upgradesPendingTransaction: false,
    })
  })

  test('test_future_dated_row_is_never_auto_matched', async ({ assert }) => {
    const future = stagedRow({ isFutureDated: true })
    const [resolved] = await resolve([future], context({ candidates: [candidate({ id: 100 })] }))
    assert.equal(resolved.resolution, 'needs_confirmation')
    assert.isTrue(resolved.needsReview)
    assert.includeMembers(resolved.reasons, ['future_date', 'possible_match'])
  })

  test('test_pending_import_is_upgraded_when_its_posted_row_arrives', async ({ assert }) => {
    const [pending, posted] = stageRows(parseBankCsv(nabFixture('pending-then-posted.csv')).rows, {
      accountId: EVERYDAY,
      today: '2026-10-15',
    })
    const pendingTransaction = candidate({
      id: 42,
      amountCents: pending.amountCents,
      date: pending.date,
      payee: pending.nabMerchant,
      description: pending.descriptionNormalized,
      source: 'import',
      status: 'pending',
    })
    const [resolved] = await resolve(
      [posted],
      context({ existingHashes: new Set([pending.externalHash]), candidates: [pendingTransaction] })
    )
    assert.include(resolved, {
      resolution: 'auto_matched',
      matchTransactionId: 42,
      upgradesPendingTransaction: true,
    })
  })

  test('test_a_learned_rule_never_silently_files_a_savings_credit_as_a_transfer', async ({
    assert,
  }) => {
    // `bills` was learned on the everyday account's memo and names savings
    // account 2; savings account 5 shows a `Bills` credit whose everyday
    // debit is not in the ledger yet. The everyday account was imported.
    const S2 = 5
    const accounts = [
      householdAccount({ id: EVERYDAY, kind: 'transaction' }),
      householdAccount({ id: SAVINGS }),
      householdAccount({ id: S2 }),
    ]
    const importedAccountIds = new Set([EVERYDAY])
    const learned = merchantRule({
      id: 9,
      pattern: 'bills',
      categoryId: null,
      transferAccountId: SAVINGS,
      createdBy: 'system',
      origin: 'learned',
    })
    const credit = stagedRow({
      accountId: S2,
      amountCents: 13750,
      date: '2026-10-20',
      bankDate: '2026-10-20',
      details: 'ONLINE A3000002010 Bills',
      descriptionNormalized: 'Bills',
      merchantKey: 'bills',
      merchantFullKey: 'bills',
      nabCategory: 'Internal transfers',
      nabMerchant: null,
      cardSuffix: null,
    })
    const ctx = (overrides: Partial<ResolverContext> = {}) =>
      context({ accounts, rules: [learned], importedAccountIds, ...overrides })

    const [asked] = await resolve([credit], ctx())

    assert.equal(asked.resolution, 'needs_confirmation')
    assert.equal(asked.transfer?.counterpartAccountId, SAVINGS, 'proposed, not decided')
    assert.isTrue(asked.needsReview)
    assert.include(asked.reasons, 'transfer_rule_unproven')
    // The leg it names is there, the bank's own internal transfer of that
    // account: the bank proves it, a transfer as before.
    const leg = transferLeg({
      accountId: SAVINGS,
      amountCents: -13750,
      date: '2026-10-20',
      bankRow: { reference: null, internalTransfer: true },
    })
    const [proven] = await resolve([credit], ctx({ transferLegs: [leg] }))
    assert.equal(proven.resolution, 'transfer_leg')
    assert.equal(proven.transfer?.oppositeLeg, leg)
    // A rule a person typed keeps filing it (case c).
    const [typed] = await resolve(
      [credit],
      ctx({ rules: [{ ...learned, createdBy: 'user', origin: 'user' }] })
    )
    assert.equal(typed.resolution, 'transfer_leg')
    // The leg the rule's memo sent elsewhere, proven by the reference: matched, nothing to ask.
    const parked = candidate({
      id: 90,
      accountId: S2,
      amountCents: 13750,
      date: '2026-10-20',
      payee: null,
      transferLeg: true,
      parkedInAccountId: SAVINGS,
      provenReference: 'A3000002010',
    })
    const [claimed] = await resolve(
      [{ ...credit, transferReference: 'A3000002010' }],
      ctx({ candidates: [parked] })
    )
    assert.equal(claimed.resolution, 'auto_matched')
    assert.isFalse(claimed.needsReview)
    assert.notInclude(claimed.reasons, 'transfer_rule_unproven')
    // The everyday side, already imported, files its debit (case a).
    const debit = { ...credit, accountId: EVERYDAY, amountCents: -13750 }
    const [everyday] = await resolve([debit], ctx())
    assert.equal(everyday.resolution, 'transfer_leg')
  })

  test('test_a_new_transfer_files_alone_only_on_an_imported_everyday_or_the_first_account', async ({
    assert,
  }) => {
    const NEW = 5
    const accounts = [
      householdAccount({ id: EVERYDAY, kind: 'transaction' }),
      householdAccount({ id: SAVINGS }),
      householdAccount({ id: NEW, kind: 'transaction', openingBalanceDate: '2026-01-31' }),
    ]
    const credit = stagedRow({
      accountId: NEW,
      amountCents: 7700,
      date: '2026-10-05',
      bankDate: '2026-10-05',
      details: 'ONLINE C0000000999 Linked Acc Trns PARKER QZ',
      descriptionNormalized: 'Linked Acc Trns PARKER QZ',
      merchantKey: 'linked acc trns',
      merchantFullKey: 'linked acc trns parker qz',
      nabCategory: 'Internal transfers',
      nabMerchant: null,
      cardSuffix: null,
    })
    const holder = { holderKey: 'linked acc trns parker qz', accountId: SAVINGS }
    const doors: Array<[string, Partial<ResolverContext>]> = [
      [
        'system rule',
        {
          rules: [
            merchantRule({
              id: 3,
              matchType: 'contains',
              pattern: 'Linked Acc Trns',
              categoryId: null,
              transferAccountId: SAVINGS,
              createdBy: 'system',
              origin: 'system',
            }),
          ],
        },
      ],
      ['linked holder', { linkedHolders: [holder] }],
    ]
    const debit = { ...credit, amountCents: -7700 }
    for (const [door, overrides] of doors) {
      for (const row of [debit, credit]) {
        const where = `${door} ${row.amountCents < 0 ? 'debit' : 'credit'}`
        // Never imported, though it has an opening balance date: asks.
        const [first] = await resolve(
          [row],
          context({ accounts, importedAccountIds: new Set([EVERYDAY]), ...overrides })
        )
        assert.equal(first.resolution, 'needs_confirmation', where)
        assert.include(first.reasons, 'transfer_rule_unproven', where)
        // Any kind other than everyday asks, imported or not.
        for (const kind of ['savings', 'wallet', 'cash', 'other'] as const) {
          const other = accounts.map((account) =>
            account.id === NEW ? { ...account, kind } : account
          )
          const [asked] = await resolve(
            [row],
            context({
              accounts: other,
              importedAccountIds: new Set([EVERYDAY, NEW]),
              ...overrides,
            })
          )
          assert.equal(asked.resolution, 'needs_confirmation', `${where} ${kind}`)
        }
      }
      // The household's very first account: nothing can be filed elsewhere (case b).
      const first = context({ accounts, importedAccountIds: new Set([NEW]), ...overrides })
      const [alone] = await resolve([debit], first)
      assert.equal(alone.resolution, 'transfer_leg', door)
      // An everyday account already imported files as it always did (case a).
      const later = context({
        accounts,
        importedAccountIds: new Set([EVERYDAY, NEW]),
        ...overrides,
      })
      const [filed] = await resolve([debit], later)
      assert.equal(filed.resolution, 'transfer_leg', door)
      // A credit from an account at the file's bank may be filed already: it asks in both.
      for (const ctx of [first, later]) {
        const [asked] = await resolve([credit], ctx)
        assert.equal(asked.resolution, 'needs_confirmation', `${door} credit`)
        assert.include(asked.reasons, 'transfer_rule_unproven', `${door} credit`)
        assert.equal(asked.transfer?.counterpartAccountId, SAVINGS, `${door} credit`)
      }
    }
    // A credit from an account at another institution (a wallet) files as before.
    const wallet = householdAccount({ id: HNRY, institution: 'Hnry', kind: 'wallet' })
    const fromWallet = {
      ...credit,
      details: 'Hnry - INV-0042 Client Pty',
      descriptionNormalized: 'Hnry - INV-0042 Client Pty',
      merchantKey: 'hnry',
      merchantFullKey: 'hnry inv client pty',
      nabCategory: 'Transfers in',
    }
    const hnryRule = merchantRule({
      id: 4,
      matchType: 'regex',
      pattern: '^Hnry\\b',
      categoryId: null,
      transferAccountId: HNRY,
      createdBy: 'system',
      origin: 'system',
    })
    for (const imported of [new Set([NEW]), new Set([EVERYDAY, NEW])]) {
      const [alone] = await resolve(
        [fromWallet],
        context({
          accounts: [...accounts, wallet],
          rules: [hnryRule],
          importedAccountIds: imported,
        })
      )
      assert.equal(alone.resolution, 'transfer_leg', 'credit from the wallet')
      assert.equal(alone.transfer?.counterpartAccountId, HNRY)
    }
  })

  test('test_a_rule_a_claim_moved_proposes_its_new_account_with_the_old_one', async ({
    assert,
  }) => {
    const A = 5
    const accounts = [
      householdAccount({ id: EVERYDAY, kind: 'transaction' }),
      householdAccount({ id: SAVINGS }),
      householdAccount({ id: A }),
    ]
    const moved = merchantRule({
      id: 9,
      pattern: 'emergency',
      categoryId: null,
      transferAccountId: A,
      createdBy: 'system',
      origin: 'learned',
      retargetedFromAccountId: SAVINGS,
    })
    const debit = stagedRow({
      accountId: EVERYDAY,
      amountCents: -6000,
      details: 'ONLINE D0000000003 Emergency',
      descriptionNormalized: 'Emergency',
      merchantKey: 'emergency',
      merchantFullKey: 'emergency',
      nabCategory: 'Internal transfers',
      nabMerchant: null,
      cardSuffix: null,
    })
    const ctx = context({ accounts, rules: [moved], importedAccountIds: new Set([EVERYDAY, A]) })

    const [asked] = await resolve([debit], ctx)

    assert.equal(asked.resolution, 'needs_confirmation')
    assert.include(asked.reasons, 'transfer_rule_unproven')
    assert.equal(asked.transfer?.counterpartAccountId, A)
    assert.deepEqual(asked.transfer?.candidateAccountIds, [SAVINGS, A])
    // Confirmed by a person since: it files alone again.
    const [alone] = await resolve(
      [debit],
      context({ ...ctx, rules: [{ ...moved, retargetedFromAccountId: null }] })
    )
    assert.equal(alone.resolution, 'transfer_leg')
  })

  test('test_pairing_with_a_ledger_row_files_alone_only_with_proof', async ({ assert }) => {
    // Saver X (5) shows a credit from holder MORROW AJ, whose transfers were
    // confirmed to savings. A ledger row of the opposite amount sits nearby.
    const X = 5
    const accounts = [
      householdAccount({ id: EVERYDAY, kind: 'transaction' }),
      householdAccount({ id: SAVINGS }),
      householdAccount({ id: HNRY, institution: 'Hnry', kind: 'wallet' }),
      householdAccount({ id: X }),
    ]
    const credit = stagedRow({
      accountId: X,
      amountCents: 3377,
      date: '2026-04-10',
      bankDate: '2026-04-10',
      details: 'ONLINE H0000000001 Linked Acc Trns MORROW AJ',
      descriptionNormalized: 'Linked Acc Trns MORROW AJ',
      merchantKey: 'linked acc trns',
      merchantFullKey: 'linked acc trns morrow aj',
      nabCategory: 'Internal transfers',
      nabMerchant: null,
      cardSuffix: null,
      transferReference: 'H0000000001',
    })
    const ctx = (leg: ReturnType<typeof transferLeg>) =>
      context({
        accounts,
        linkedHolders: [{ holderKey: 'linked acc trns morrow aj', accountId: SAVINGS }],
        importedAccountIds: new Set([EVERYDAY]),
        transferLegs: [leg],
      })
    const leg = (overrides: Parameters<typeof transferLeg>[0]) =>
      transferLeg({ amountCents: -3377, date: '2026-04-11', transactionId: 77, ...overrides })

    const asks: Array<[string, ReturnType<typeof transferLeg>]> = [
      ['an expense typed in the wallet', leg({ accountId: HNRY })],
      ['a row typed by hand in savings', leg({ accountId: SAVINGS })],
      [
        "another account's internal transfer",
        leg({ accountId: EVERYDAY, bankRow: { reference: null, internalTransfer: true } }),
      ],
      [
        'a bank row that is not a transfer',
        leg({ accountId: SAVINGS, bankRow: { reference: null, internalTransfer: false } }),
      ],
      [
        'another reference',
        leg({ accountId: SAVINGS, bankRow: { reference: 'H0000000999', internalTransfer: true } }),
      ],
      [
        "the holder's account's internal transfer without the row's reference",
        leg({ accountId: SAVINGS, bankRow: { reference: null, internalTransfer: true } }),
      ],
    ]
    for (const [label, ledgerLeg] of asks) {
      const [asked] = await resolve([credit], ctx(ledgerLeg))
      assert.equal(asked.resolution, 'needs_confirmation', label)
      assert.isTrue(asked.needsReview, label)
      assert.include(asked.reasons, 'transfer_rule_unproven', label)
      // The pairing stays proposed: only a person's pick of that account takes the row.
      // Another reference proves another transfer: that ledger row is not even proposed.
      const proposed = label === 'another reference' ? null : ledgerLeg
      assert.equal(asked.transfer?.oppositeLeg ?? null, proposed, label)
    }

    const files: Array<[string, ReturnType<typeof transferLeg>]> = [
      [
        'the same reference, wherever it sits',
        leg({
          accountId: EVERYDAY,
          bankRow: { reference: 'H0000000001', internalTransfer: false },
        }),
      ],
    ]
    for (const [label, ledgerLeg] of files) {
      const [alone] = await resolve([credit], ctx(ledgerLeg))
      assert.equal(alone.resolution, 'transfer_leg', label)
      assert.notInclude(alone.reasons, 'transfer_rule_unproven', label)
    }

    // Neither bank row carries a reference: the holder's account's own
    // internal transfer still proves it; a reference on the ledger row alone
    // proves nothing.
    const unreferenced = {
      ...credit,
      details: 'Linked Acc Trns MORROW AJ',
      transferReference: null,
    }
    const [holders] = await resolve(
      [unreferenced],
      ctx(leg({ accountId: SAVINGS, bankRow: { reference: null, internalTransfer: true } }))
    )
    assert.equal(holders.resolution, 'transfer_leg', "the holder's account's own internal transfer")
    const [oneSided] = await resolve(
      [unreferenced],
      ctx(
        leg({ accountId: SAVINGS, bankRow: { reference: 'H0000000001', internalTransfer: true } })
      )
    )
    assert.equal(oneSided.resolution, 'needs_confirmation', 'a reference on the ledger row only')
    assert.include(oneSided.reasons, 'transfer_rule_unproven')
  })

  test('test_rule_payer_overrides_the_card_payer', async ({ assert }) => {
    const rule = merchantRule({ categoryId: id('groceries'), paidByUserId: 2 })
    const [resolved] = await resolve(
      [stagedRow({ suggestedPaidByUserId: 1 })],
      context({ rules: [rule] })
    )
    assert.equal(resolved.paidByUserId, 2)
    assert.include(resolved.suggestion, { source: 'rule', categoryId: id('groceries') })
    assert.isFalse(resolved.needsReview)
  })

  test('test_sample_fixture_resolves_end_to_end_with_system_rules', async ({ assert }) => {
    const rows = sampleRows()
    const resolved = await resolve(rows, context({ rules: systemRules() }))
    const byDetails = (prefix: string) => resolved.filter((r) => r.row.details.startsWith(prefix))

    assert.isTrue(byDetails('POS 27/09 TRANSLINK').every((r) => r.resolution === 'ignored'))
    for (const transfer of byDetails('ONLINE ')) {
      assert.include(transfer, { resolution: 'transfer_leg' })
      assert.equal(transfer.transfer?.counterpartAccountId, SAVINGS)
    }
    for (const fromHnry of byDetails('Hnry')) {
      assert.equal(fromHnry.resolution, 'transfer_leg')
      assert.include(fromHnry.transfer, { counterpartAccountId: HNRY, direction: 'in' })
    }

    const category = (prefix: string) => byDetails(prefix)[0].suggestion
    assert.include(category('INTERNET BPAY DEFT'), { source: 'rule', categoryId: id('rent') })
    assert.include(category('V1111 26/06 TRANSLINK'), { categoryId: id('public-transport') })
    assert.include(category('ACME PAYROLL'), { source: 'rule', categoryId: id('salary') })
    assert.include(category('V2222 07/08 FRESHCO'), { source: 'nab_map', needsReview: false })
    assert.include(category('J DOE'), { categoryId: id('shared-outings'), needsReview: true })
    assert.include(category('CASH'), { categoryId: id('other-income'), needsReview: true })
    assert.include(category('REFUND-EFTPOS'), { categoryId: id('refunds'), needsReview: true })

    const counts = Object.fromEntries(
      ['new', 'ignored', 'transfer_leg', 'auto_matched', 'needs_confirmation', 'duplicate'].map(
        (resolution) => [resolution, resolved.filter((r) => r.resolution === resolution).length]
      )
    )
    assert.deepEqual(counts, {
      new: 29,
      ignored: 2,
      transfer_leg: 4,
      auto_matched: 0,
      needs_confirmation: 0,
      duplicate: 0,
    })
  })

  test('test_a_pairing_within_one_upload_needs_the_same_proof_as_a_ledger_row', async ({
    assert,
  }) => {
    const accounts = [
      householdAccount({ id: EVERYDAY, kind: 'transaction' }),
      householdAccount({ id: SAVINGS }),
    ]
    const debit = stagedRow({
      accountId: EVERYDAY,
      amountCents: -2500,
      details: 'ONLINE C1000000011 Monthly saving',
      descriptionNormalized: 'Monthly saving',
      merchantKey: 'monthly saving',
      merchantFullKey: 'monthly saving',
      nabCategory: 'Internal transfers',
      nabMerchant: null,
      cardSuffix: null,
      transferReference: 'C1000000011',
    })
    const staged = (bankRow: { reference: string | null; internalTransfer: boolean }) =>
      context({
        accounts,
        transferLegs: [
          transferLeg({
            accountId: SAVINGS,
            amountCents: 2500,
            date: debit.date,
            transactionId: null,
            externalHash: 'h1',
            bankRow,
          }),
        ],
      })

    const [same] = await resolve(
      [debit],
      staged({ reference: 'C1000000011', internalTransfer: true })
    )
    assert.equal(same.resolution, 'transfer_leg', 'the same reference')
    const [oneSided] = await resolve([debit], staged({ reference: null, internalTransfer: true }))
    assert.equal(oneSided.resolution, 'needs_confirmation', 'a reference on one side only')
    assert.include(oneSided.reasons, 'transfer_rule_unproven')
    assert.equal(oneSided.transfer?.oppositeLeg?.externalHash, 'h1', 'still proposed')
  })

  test('test_a_leg_the_reference_proves_is_never_claimed_by_another_row_of_the_file', async ({
    assert,
  }) => {
    // The first debit of the file has no reference; the second one carries
    // the reference of the credit already in savings.
    const debit = (overrides: Partial<StagedRow>) =>
      stagedRow({
        accountId: EVERYDAY,
        amountCents: -2500,
        date: '2026-04-10',
        bankDate: '2026-04-10',
        descriptionNormalized: 'Monthly saving',
        merchantKey: 'monthly saving',
        merchantFullKey: 'monthly saving',
        nabCategory: 'Internal transfers',
        nabMerchant: null,
        cardSuffix: null,
        ...overrides,
      })
    const unproven = debit({ externalHash: 'a', details: 'Monthly saving' })
    const proven = debit({
      externalHash: 'b',
      details: 'ONLINE C1000000011 Monthly saving',
      transferReference: 'C1000000011',
    })
    const credit = transferLeg({
      accountId: SAVINGS,
      amountCents: 2500,
      date: '2026-04-11',
      transactionId: 77,
      bankRow: { reference: 'C1000000011', internalTransfer: true },
    })
    const ctx = context({
      accounts: [
        householdAccount({ id: EVERYDAY, kind: 'transaction' }),
        householdAccount({ id: SAVINGS }),
      ],
      rules: [
        merchantRule({ pattern: 'monthly saving', categoryId: null, transferAccountId: SAVINGS }),
      ],
      importedAccountIds: new Set([EVERYDAY, SAVINGS]),
      transferLegs: [credit],
    })

    const [other, pair] = await resolve([unproven, proven], ctx)

    assert.equal(pair.transfer?.oppositeLeg, credit, 'the same reference')
    assert.equal(pair.resolution, 'transfer_leg')
    assert.isNull(other.transfer?.oppositeLeg ?? null)
  })

  test('test_a_late_leg_is_never_taken_from_the_row_it_belongs_to_by_day', async ({ assert }) => {
    // Savings already shows the 6 April credit, no references. The 10 April
    // debit comes first in the file and could only take that credit as late.
    const [tenth, sixth] = ['2026-04-10', '2026-04-06'].map((date) => savingDebit({ date }))
    const credit = transferLeg({
      accountId: SAVINGS,
      amountCents: 2500,
      date: '2026-04-06',
      transactionId: 77,
      bankRow: { reference: null, internalTransfer: true },
    })

    const [later, pair] = await resolve([tenth, sixth], savingContext({ transferLegs: [credit] }))

    assert.equal(pair.transfer?.oppositeLeg, credit)
    assert.equal(pair.resolution, 'transfer_leg')
    assert.isNull(later.transfer?.oppositeLeg ?? null, 'its own transfer')

    // Alone, the late credit is still offered to a person.
    const [alone] = await resolve([tenth], savingContext({ transferLegs: [credit] }))
    assert.equal(alone.resolution, 'needs_confirmation')
    assert.equal(alone.transfer?.oppositeLeg, credit)
  })

  test('test_a_leg_whose_row_matched_a_typed_transfer_is_offered_to_the_row_left_without_one', async ({
    assert,
  }) => {
    // Savings showed R2's credit first, and the transfer typed by hand was R1's.
    // R2's debit matches the typed one, so its credit has no debit left.
    const [R1, R2] = ['T0000000001', 'T0000000002']
    const typed = (overrides: Parameters<typeof candidate>[0] = {}) =>
      candidate({
        id: 400,
        amountCents: -2500,
        date: '2026-04-14',
        payee: null,
        transferLeg: true,
        ...overrides,
      })
    const credit = (overrides: Parameters<typeof transferLeg>[0] = {}) =>
      transferLeg({
        accountId: SAVINGS,
        amountCents: 2500,
        date: '2026-04-14',
        transactionId: 77,
        bankRow: { reference: R2, internalTransfer: true },
        ...overrides,
      })
    const second = savingDebit({ date: '2026-04-14', transferReference: R2 })
    const first = savingDebit({ date: '2026-04-15', transferReference: R1 })
    const run = (rows: StagedRow[], overrides: Partial<ResolverContext> = {}) =>
      resolve(
        rows,
        savingContext({ candidates: [typed()], transferLegs: [credit()], ...overrides })
      )

    const ruleTyped = merchantRule({
      pattern: 'monthly saving',
      categoryId: null,
      transferAccountId: SAVINGS,
      createdBy: 'user',
      origin: 'user',
    })
    for (const [label, overrides] of [
      ['a learned rule', {}],
      ['no rule', { rules: [] }],
      ['a rule a person typed', { rules: [ruleTyped] }],
      // The typed expense may have gone to savings or not: nothing tells, so a person decides.
      [
        'its row matched an expense',
        { candidates: [typed({ transferLeg: false, payee: 'Monthly saving' })] },
      ],
    ] as Array<[string, Partial<ResolverContext>]>) {
      const [asks, matched] = await run([first, second], overrides)
      assert.include(matched, { resolution: 'auto_matched', matchTransactionId: 400 }, label)
      assert.equal(asks.resolution, 'needs_confirmation', label)
      assert.include(asks.reasons, 'transfer_rule_unproven', label)
      assert.equal(asks.transfer?.counterpartAccountId, SAVINGS, label)
      assert.equal(asks.transfer?.oppositeLeg?.transactionId, 77, label)
    }

    // A rule a claim moved keeps its two accounts beside the leg.
    const moved = { ...ruleTyped, createdBy: 'system', origin: 'learned' } as const
    const [both] = await run([first, second], {
      rules: [{ ...moved, retargetedFromAccountId: HNRY }],
    })
    assert.deepEqual(both.transfer?.candidateAccountIds, [SAVINGS, HNRY])
    assert.equal(both.transfer?.oppositeLeg?.transactionId, 77)

    // One leg answers for one row: the next equal debit is its own transfer.
    const next = savingDebit({ date: '2026-04-16', transferReference: 'T0000000003' })
    const [, asksOnce, alone] = await run([second, first, next])
    assert.equal(asksOnce.resolution, 'needs_confirmation')
    assert.equal(alone.resolution, 'transfer_leg')
    assert.isNull(alone.transfer?.oppositeLeg ?? null)

    const files: Array<[string, Partial<ResolverContext>]> = [
      ['more than two days away', { transferLegs: [credit({ date: '2026-04-12' })] }],
      // The other account's batch decides its own rows.
      [
        'a row still staged',
        { transferLegs: [credit({ transactionId: null, externalHash: 'r2' })] },
      ],
    ]
    for (const [label, overrides] of files) {
      const [own, matched] = await run([first, second], overrides)
      assert.equal(matched.matchTransactionId, 400, label)
      assert.equal(own.resolution, 'transfer_leg', label)
    }
  })

  /**
   * Equal debits within two weeks, some typed in the app up to two days
   * before the bank dated them. The person answers what is asked from the
   * truth: a typed debit is one of the typed transfers still free (equal
   * amounts: any of them), any other is a new transfer.
   *
   * Left out, because staging alone cannot settle it: a leg with no
   * reference (a typed one never has it) proposed for a debit nobody typed.
   * The person turns it down, and an equal debit that lost that leg already
   * files alone; the confirm gives it the leg (`crossed_pairs.spec.ts`).
   */
  test('test_equal_transfers_typed_and_imported_never_outnumber_the_banks_debits', async ({
    assert,
  }) => {
    const seeds = 600
    let checked = 0
    for (let seed = 1; seed <= seeds; seed++) {
      const random = seeded(seed)
      const day = (number: number) => `2026-04-${String(number).padStart(2, '0')}`
      const referenced = random() < 0.5
      const debits = Array.from({ length: 2 + Math.floor(random() * 4) }, (_, index) => {
        const posted = 3 + Math.floor(random() * 14)
        const typedOn = random() < 0.6 ? posted - Math.floor(random() * 3) : null
        return { index, posted, typedOn }
      }).sort((a, b) => b.posted - a.posted)
      const typed = debits
        .filter((debit) => debit.typedOn !== null)
        .map((debit) => ({ debit, order: random() }))
        .sort((a, b) => a.order - b.order)
        .map(({ debit }, position) =>
          candidate({
            id: 900 + position,
            accountId: EVERYDAY,
            amountCents: -2500,
            date: day(debit.typedOn!),
            payee: null,
            transferLeg: true,
            provenReference: null,
          })
        )
      const rows = debits.map((debit) =>
        savingDebit({
          date: day(debit.posted),
          ...(referenced ? { transferReference: `C${String(debit.index).padStart(10, '0')}` } : {}),
        })
      )

      const resolved = await resolve(rows, savingContext({ candidates: typed }))

      const turnedDown = resolved.some(
        (row, index) => row.resolution === 'needs_confirmation' && debits[index].typedOn === null
      )
      if (turnedDown) continue
      checked++

      const free = new Set(typed.map((leg) => leg.id))
      for (const row of resolved) {
        if (row.resolution === 'auto_matched') free.delete(row.matchTransactionId!)
      }
      let transfers = typed.length
      resolved.forEach((row, index) => {
        if (row.resolution === 'auto_matched') return
        const [pick] = free
        const answer = row.resolution === 'needs_confirmation' && debits[index].typedOn !== null
        if (answer && pick !== undefined) free.delete(pick)
        else transfers++
      })
      assert.isAtMost(transfers, debits.length, `seed ${seed}: ${JSON.stringify(debits)}`)
    }
    assert.isAbove(checked, seeds * 0.9, 'the ambiguous cases are the exception')
  })

  test('test_two_staged_rows_file_only_as_each_others_leg', ({ assert }) => {
    const leg = (
      accountId: number,
      hash: string,
      otherAccount: number,
      otherHash: string | null
    ) => ({
      ...draftFor(
        stagedRow({ accountId, externalHash: hash, amountCents: accountId === 1 ? -100 : 100 })
      ),
      resolution: 'transfer_leg' as const,
      transfer: {
        signal: 'bank_category' as const,
        direction: accountId === 1 ? ('out' as const) : ('in' as const),
        counterpartAccountId: otherAccount,
        oppositeLeg:
          otherHash === null
            ? null
            : transferLeg({
                accountId: otherAccount,
                transactionId: null,
                externalHash: otherHash,
              }),
        ruleId: null,
        guessed: false,
      },
    })
    const a = leg(EVERYDAY, 'a', SAVINGS, 'b')
    const b = leg(SAVINGS, 'b', EVERYDAY, 'a')

    const [[paidA], [paidB]] = unpairedStagedLegs([[a], [b]])
    assert.equal(paidA.resolution, 'transfer_leg')
    assert.equal(paidB.resolution, 'transfer_leg')

    // B asks: A, pointing at it, asks too.
    const [[askedA]] = unpairedStagedLegs([[a], [{ ...b, resolution: 'needs_confirmation' }]])
    assert.equal(askedA.resolution, 'needs_confirmation')
    assert.include(askedA.reasons, 'transfer_rule_unproven')

    // B points at A, A creates its own transfer: both ask.
    const lone = leg(EVERYDAY, 'a', SAVINGS, null)
    const [[askedLone], [askedB]] = unpairedStagedLegs([[lone], [b]])
    assert.equal(askedLone.resolution, 'needs_confirmation')
    assert.equal(askedB.resolution, 'needs_confirmation')
  })
})
