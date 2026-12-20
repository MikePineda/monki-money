import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import type { Mock } from 'vitest'
import { aLinkedHolder, aRule } from '../../../../testing/import-fixtures'
import { importTestingProviders, importsApiMock } from '../../../../testing/import-testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { httpError } from '../../../../testing/session-fixtures'
import type { LinkedHolder, MerchantRule } from '../../../core/api/api-types'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import { RulesApi } from '../data-access/rules.api'
import RulesPage from './rules.page'

describe('RulesPage', () => {
  let api: Record<
    'list' | 'create' | 'update' | 'remove' | 'apply' | 'linkedHolders' | 'forgetLinkedHolder',
    Mock
  >

  async function open(
    rules: MerchantRule[],
    list: Mock = vi.fn(async () => rules),
    linkedHolders: Mock = vi.fn(async (): Promise<LinkedHolder[]> => [])
  ) {
    api = {
      list,
      create: vi.fn(async (body: Record<string, unknown>) =>
        aRule({ id: 50, origin: 'user', hitCount: 0, ...body })
      ),
      update: vi.fn(async (id: number, body: Record<string, unknown>) => ({
        ...(rules.find((rule) => rule.id === id) as MerchantRule),
        ...body,
        origin: 'user',
      })),
      remove: vi.fn(async () => undefined),
      apply: vi.fn(async () => 2),
      linkedHolders,
      forgetLinkedHolder: vi.fn(async () => undefined),
    }
    TestBed.configureTestingModule({
      imports: [i18nTesting()],
      providers: [
        i18nTestingProviders(),
        provideRouter([{ path: 'settings/rules', component: RulesPage }]),
        ...importTestingProviders({ api: importsApiMock() }),
        { provide: RulesApi, useValue: api },
      ],
    })
    const harness = await RouterTestingHarness.create()
    await harness.navigateByUrl('/settings/rules')
    const root = harness.fixture.nativeElement as HTMLElement
    await vi.waitFor(() => expect(text(root, 'h1')).toBe('Merchant rules'))
    await harness.fixture.whenStable()
    return { root, settle: () => harness.fixture.whenStable() }
  }

  function text(root: ParentNode, selector: string): string {
    return root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  }

  async function chooseAction(name: string): Promise<void> {
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull())
    ;[...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((item) => item.textContent?.includes(name))
      ?.click()
  }

  function inSheet(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(`app-rule-sheet ${selector}`)
    if (!element) {
      throw new Error(`Nothing in the rule sheet matches ${selector}`)
    }
    return element
  }

  function sheetText(selector: string): string {
    return text(document, `app-rule-sheet ${selector}`)
  }

  /** The rule sheet is open and translated. */
  async function formShown(): Promise<void> {
    await vi.waitFor(() => expect(sheetText('[data-testid="rules.form.save"]')).toBe('Save rule'))
  }

  async function openForm(root: HTMLElement, settle: () => Promise<unknown>): Promise<void> {
    root.querySelector<HTMLButtonElement>('[data-testid="rules.new"]')?.click()
    await settle()
    await formShown()
  }

  function typeInto(selector: string, value: string): void {
    const input = inSheet(`${selector} input`) as HTMLInputElement
    input.value = value
    input.dispatchEvent(new Event('input'))
  }

  function pick(selector: string, label: string): void {
    const radio = [...inSheet(selector).querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (item) => item.textContent?.trim() === label
    )
    if (!radio) {
      throw new Error(`No option ${label} in ${selector}`)
    }
    radio.click()
  }

  async function choose(chip: string, label: string): Promise<void> {
    inSheet(chip).click()
    await chooseAction(label)
    await vi.waitFor(() => expect(sheetText(chip)).toContain(label))
  }

  async function save(settle: () => Promise<unknown>): Promise<void> {
    inSheet('[data-testid="rules.form.save"]').click()
    await settle()
  }

  afterEach(() => TestBed.inject(BottomSheetService).closeAll())

  it('test_each_rule_shows_its_pattern_target_matches_and_origin', async () => {
    const { root } = await open([
      aRule({ id: 1, pattern: 'corner grocer', categoryId: 20, hitCount: 3, origin: 'learned' }),
      aRule({
        id: 2,
        matchType: 'contains',
        pattern: 'Linked Acc Trns',
        categoryId: null,
        transferAccountId: 2,
        hitCount: 0,
        origin: 'system',
      }),
    ])
    await vi.waitFor(() => expect(text(root, '[data-testid="rules.row"]')).toContain('Groceries'))

    const rows = [...root.querySelectorAll('[data-testid="rules.row"]')].map((row) =>
      [...row.querySelectorAll('span.truncate')].map((line) => line.textContent?.trim())
    )
    expect(rows).toEqual([
      ['corner grocer', 'Groceries', 'Merchant · 3 matches · Learned'],
      ['Linked Acc Trns', 'Transfer to NAB Savings', 'Contains · No matches yet · Bank default'],
    ])
  })

  it('test_deleting_a_rule_asks_first', async () => {
    const { root, settle } = await open([aRule({ id: 1 })])

    root.querySelector<HTMLButtonElement>('[data-testid="rules.row"]')?.click()
    await settle()
    await chooseAction('Delete rule')
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="confirm.yes"]')).not.toBeNull()
    )
    expect(api.remove).not.toHaveBeenCalled()
    document.querySelector<HTMLButtonElement>('[data-testid="confirm.yes"]')?.click()

    await vi.waitFor(() => expect(api.remove).toHaveBeenCalledWith(1))
    await vi.waitFor(() => expect(root.querySelector('[data-testid="rules.empty"]')).not.toBeNull())
    // Not one of Eme's moments: the empty rules list keeps its icon.
    expect(root.querySelector('[data-testid="rules.empty"] app-mascot')).toBeNull()
  })

  it('test_applying_a_rule_goes_through_its_actions', async () => {
    const { root, settle } = await open([aRule({ id: 4 })])

    root.querySelector<HTMLButtonElement>('[data-testid="rules.row"]')?.click()
    await settle()
    await chooseAction('Apply to movements in review')

    await vi.waitFor(() => expect(api.apply).toHaveBeenCalledWith(4))
  })

  it('test_a_server_error_says_it_is_on_our_side_not_the_connection', async () => {
    const { root } = await open([], vi.fn().mockRejectedValue(httpError(500)))

    await vi.waitFor(() => expect(root.querySelector('[data-testid="rules.error"]')).not.toBeNull())
    expect(text(root, '[data-testid="rules.error"] p')).toBe(
      'Something went wrong on our side. Try again in a moment.'
    )
    expect(
      root.querySelector('[data-testid="rules.error"] app-mascot svg')?.getAttribute('data-pose')
    ).toBe('oops')
  })

  it('test_a_list_that_did_not_load_offers_to_try_again_not_a_new_rule', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue([aRule({ id: 7 })])
    const { root, settle } = await open([], list)

    await vi.waitFor(() => expect(root.querySelector('[data-testid="rules.error"]')).not.toBeNull())
    expect(root.querySelector('[data-testid="rules.empty"]')).toBeNull()
    expect(
      root.querySelector('[data-testid="rules.error"] app-mascot svg')?.getAttribute('data-pose')
    ).toBe('sleeping')
    expect(root.querySelector('[data-testid="rules.new"]')).toBeNull()

    root.querySelector<HTMLButtonElement>('[data-testid="rules.error"] button')?.click()
    await settle()

    await vi.waitFor(() => expect(root.querySelector('[data-testid="rules.error"]')).toBeNull())
    expect(list).toHaveBeenCalledTimes(2)
    expect(root.querySelector('[data-testid="rules.new"]')).not.toBeNull()
  })

  it('test_no_rules_yet_says_where_they_come_from', async () => {
    const { root } = await open([])

    await vi.waitFor(() =>
      expect(text(root, '[data-testid="rules.empty"]')).toContain(
        'They appear as you confirm imports, or write one yourself.'
      )
    )
  })

  it('test_a_new_rule_requires_a_category_or_a_transfer_account', async () => {
    const { root, settle } = await open([aRule({ id: 1 })])
    await openForm(root, settle)

    typeInto('[data-testid="rules.form.pattern"]', 'FRESHCO')
    await settle()
    await save(settle)

    await vi.waitFor(() =>
      expect(sheetText('[data-testid="rules.form.targetError"]')).toBe(
        'Choose a category or a transfer account.'
      )
    )
    expect(api.create).not.toHaveBeenCalled()
  })

  it('test_creating_a_rule_from_the_screen_lists_it_first', async () => {
    const { root, settle } = await open([aRule({ id: 1 })])
    await openForm(root, settle)
    expect(sheetText('[data-testid="rules.form.matchHelp"]')).toContain('merchant name')

    pick('[data-testid="rules.form.matchType"]', 'Contains')
    await settle()
    expect(sheetText('[data-testid="rules.form.matchHelp"]')).toContain('contains')
    typeInto('[data-testid="rules.form.pattern"]', ' FRESHCO ')
    await choose('[data-testid="rules.form.category"]', 'Groceries')
    await save(settle)

    await vi.waitFor(() =>
      expect(api.create).toHaveBeenCalledWith({
        matchType: 'contains',
        pattern: 'FRESHCO',
        categoryId: 20,
        transferAccountId: null,
        paidByUserId: null,
        payeeOverride: null,
        priority: 0,
      })
    )
    await vi.waitFor(() => expect(document.querySelector('app-rule-sheet')).toBeNull())
    await vi.waitFor(() =>
      expect(text(root, '[data-testid="rules.row"] [data-testid="rules.pattern"]')).toBe('FRESHCO')
    )
  })

  it('test_a_regex_that_does_not_compile_shows_the_error_on_the_pattern_field', async () => {
    const { root, settle } = await open([])
    api.create.mockRejectedValueOnce(
      httpError(422, {
        errors: [
          {
            field: 'pattern',
            rule: 'regex',
            message: 'This is not a valid regular expression',
          },
        ],
      })
    )
    await openForm(root, settle)

    pick('[data-testid="rules.form.matchType"]', 'Pattern')
    typeInto('[data-testid="rules.form.pattern"]', '(unclosed')
    await choose('[data-testid="rules.form.category"]', 'Groceries')
    await save(settle)

    await vi.waitFor(() =>
      expect(sheetText('[data-testid="rules.form.pattern"]')).toContain(
        'This is not a valid regular expression'
      )
    )
    expect(document.querySelector('app-rule-sheet')).not.toBeNull()
    expect(root.querySelector('[data-testid="rules.row"]')).toBeNull()
  })

  it('test_a_transfer_rule_points_at_an_account_with_its_payer_name_and_priority', async () => {
    const { root, settle } = await open([])
    await openForm(root, settle)

    typeInto('[data-testid="rules.form.pattern"]', 'NAB transfer')
    await choose('[data-testid="rules.form.category"]', 'Groceries')
    pick('[data-testid="rules.form.target"]', 'Transfer')
    await settle()
    await choose('[data-testid="rules.form.account"]', 'NAB Savings')
    await choose('[data-testid="rules.form.paidBy"]', 'Alex')
    typeInto('[data-testid="rules.form.payee"]', 'Savings')
    inSheet('[data-testid="rules.form.more"]').click()
    await settle()
    inSheet('[data-testid="rules.form.priorityUp"]').click()
    inSheet('[data-testid="rules.form.priorityUp"]').click()
    await settle()
    expect(sheetText('[data-testid="rules.form.priority"]')).toBe('2')
    await save(settle)

    await vi.waitFor(() =>
      expect(api.create).toHaveBeenCalledWith({
        matchType: 'merchant',
        pattern: 'NAB transfer',
        categoryId: null,
        transferAccountId: 2,
        paidByUserId: 2,
        payeeOverride: 'Savings',
        priority: 2,
      })
    )
  })

  it('test_editing_a_rule_opens_the_form_filled_in_and_saves_only_the_changes', async () => {
    const { root, settle } = await open([
      aRule({ id: 1, pattern: 'corner grocer', categoryId: 20 }),
      aRule({ id: 2, pattern: 'bean there cafe', categoryId: 20 }),
    ])

    root.querySelector<HTMLButtonElement>('[data-testid="rules.row"]')?.click()
    await settle()
    await chooseAction('Edit rule')
    await formShown()
    expect((inSheet('[data-testid="rules.form.pattern"] input') as HTMLInputElement).value).toBe(
      'corner grocer'
    )
    expect(sheetText('[data-testid="rules.form.category"]')).toBe('Groceries')
    expect(inSheet('[data-testid="rules.form.save"]').hasAttribute('disabled')).toBe(true)

    await choose('[data-testid="rules.form.category"]', 'Rent')
    await save(settle)

    await vi.waitFor(() => expect(api.update).toHaveBeenCalledWith(1, { categoryId: 10 }))
    await vi.waitFor(() =>
      expect(
        [...root.querySelectorAll('[data-testid="rules.row"]')].map((row) =>
          [...row.querySelectorAll('span.truncate')].map((line) => line.textContent?.trim())
        )
      ).toEqual([
        ['corner grocer', 'Rent', 'Merchant · 3 matches · Yours'],
        ['bean there cafe', 'Groceries', 'Merchant · 3 matches · Learned'],
      ])
    )
  })

  it('test_a_bank_default_keeps_its_pattern_and_changes_its_target', async () => {
    const { root, settle } = await open([
      aRule({
        id: 9,
        origin: 'system',
        matchType: 'contains',
        pattern: 'Linked Acc Trns',
        categoryId: null,
        transferAccountId: 2,
      }),
    ])

    root.querySelector<HTMLButtonElement>('[data-testid="rules.row"]')?.click()
    await settle()
    await chooseAction('Edit rule')
    await formShown()

    expect(document.querySelector('app-rule-sheet [data-testid="rules.form.pattern"]')).toBeNull()
    expect(sheetText('[data-testid="rules.form.locked"]')).toContain('Linked Acc Trns')
    await choose('[data-testid="rules.form.account"]', 'NAB Everyday')
    await save(settle)

    await vi.waitFor(() => expect(api.update).toHaveBeenCalledWith(9, { transferAccountId: 1 }))
  })

  describe('linked holders', () => {
    const HOLDERS = (): LinkedHolder[] => [
      aLinkedHolder({
        confirmedCount: 5,
        accounts: [
          { id: 31, accountId: 2, confirmedCount: 4, lastConfirmedAt: '2026-10-22T10:00:00.000Z' },
          { id: 32, accountId: 1, confirmedCount: 1, lastConfirmedAt: '2026-09-02T10:00:00.000Z' },
        ],
      }),
    ]

    function holderRows(root: ParentNode): string[] {
      return [...root.querySelectorAll('[data-testid="rules.holders.account"]')].map(
        (row) => row.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      )
    }

    it('test_each_holder_lists_its_accounts_by_name', async () => {
      const { root } = await open(
        [aRule({ id: 1 })],
        undefined,
        vi.fn(async () => HOLDERS())
      )

      await vi.waitFor(() => expect(holderRows(root)).toHaveLength(2))
      expect(text(root, '[data-testid="rules.holders"] h2')).toBe('Transfers by holder')
      expect(text(root, '[data-testid="rules.holder"]')).toContain('MORROW AJ')
      expect(holderRows(root)[0]).toContain('NAB Savings')
      expect(holderRows(root)[0]).toContain('Confirmed 4 times')
      expect(holderRows(root)[1]).toContain('NAB Everyday')
      expect(holderRows(root)[1]).toContain('Confirmed once')
    })

    it('test_holders_show_even_with_no_rules', async () => {
      const { root } = await open(
        [],
        undefined,
        vi.fn(async () => HOLDERS())
      )

      await vi.waitFor(() => expect(holderRows(root)).toHaveLength(2))
      expect(root.querySelector('[data-testid="rules.empty"]')).not.toBeNull()
    })

    it('test_no_holders_yet_says_where_they_come_from', async () => {
      const { root } = await open([aRule({ id: 1 })])

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="rules.holders.empty"]')).toContain(
          'They appear when you confirm a transfer between your accounts in an import.'
        )
      )
    })

    it('test_holders_that_did_not_load_keep_the_rules_and_offer_to_try_again', async () => {
      const linkedHolders = vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValue(HOLDERS())
      const { root, settle } = await open([aRule({ id: 1 })], undefined, linkedHolders)

      await vi.waitFor(() =>
        expect(root.querySelector('[data-testid="rules.holders.error"]')).not.toBeNull()
      )
      expect(root.querySelectorAll('[data-testid="rules.row"]')).toHaveLength(1)
      expect(root.querySelector('[data-testid="rules.error"]')).toBeNull()

      root.querySelector<HTMLButtonElement>('[data-testid="rules.holders.error"] button')?.click()
      await settle()

      await vi.waitFor(() => expect(holderRows(root)).toHaveLength(2))
      expect(linkedHolders).toHaveBeenCalledTimes(2)
    })

    it('test_forgetting_an_account_asks_first_and_says_what_happens_next', async () => {
      const { root, settle } = await open(
        [],
        undefined,
        vi.fn(async () => HOLDERS())
      )
      await vi.waitFor(() => expect(holderRows(root)).toHaveLength(2))

      const forget = root.querySelectorAll<HTMLButtonElement>(
        '[data-testid="rules.holders.forget"]'
      )[1]
      expect(forget.getAttribute('aria-label')).toBe('Forget NAB Everyday for MORROW AJ')
      forget.click()
      await settle()
      await vi.waitFor(() =>
        expect(document.querySelector('[data-testid="confirm.yes"]')).not.toBeNull()
      )
      const sheet = document.querySelector('app-confirm-sheet')?.textContent ?? ''
      // NAB Savings is still there: the next transfer does not ask, it just skips this one.
      expect(sheet).toContain('Transfers from MORROW AJ stop counting NAB Everyday')
      expect(sheet).not.toContain('will ask')
      expect(sheet).toContain('A merchant rule that already names NAB Everyday stays')
      expect(api.forgetLinkedHolder).not.toHaveBeenCalled()

      document.querySelector<HTMLButtonElement>('[data-testid="confirm.yes"]')?.click()

      await vi.waitFor(() => expect(api.forgetLinkedHolder).toHaveBeenCalledWith(32))
      await vi.waitFor(() => expect(holderRows(root)).toHaveLength(1))
    })

    it('test_forgetting_the_last_account_says_the_next_transfer_will_ask', async () => {
      const { root, settle } = await open(
        [],
        undefined,
        vi.fn(async () => [aLinkedHolder()])
      )
      await vi.waitFor(() => expect(holderRows(root)).toHaveLength(1))

      root.querySelector<HTMLButtonElement>('[data-testid="rules.holders.forget"]')?.click()
      await settle()
      await vi.waitFor(() =>
        expect(document.querySelector('[data-testid="confirm.yes"]')).not.toBeNull()
      )
      const sheet = document.querySelector('app-confirm-sheet')?.textContent ?? ''
      expect(sheet).toContain('The next transfer from MORROW AJ will ask where it goes.')
      expect(sheet).toContain('A merchant rule that already names NAB Savings stays')

      document.querySelector<HTMLButtonElement>('[data-testid="confirm.yes"]')?.click()
      await vi.waitFor(() => expect(api.forgetLinkedHolder).toHaveBeenCalledWith(31))
      await vi.waitFor(() =>
        expect(root.querySelector('[data-testid="rules.holders.empty"]')).not.toBeNull()
      )
    })
  })
})
