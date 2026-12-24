import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed'
import { Router, provideRouter, withComponentInputBinding } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { i18nTesting, i18nTestingProviders } from '../../../testing/i18n-testing'
import {
  aCategoryTree,
  aMonthReport,
  aTopExpense,
  aTrendReport,
} from '../../../testing/ledger-fixtures'
import { aMerchantTotal } from '../../../testing/merchant-fixtures'
import { anAccount, aSessionStub } from '../../../testing/session-fixtures'
import type { MonthReport, TrendReport } from '../../core/ledger/reports.api'
import { SessionStore } from '../../core/auth/session.store'
import { AccountsApi } from '../../core/household/accounts.api'
import { CategoriesApi } from '../../core/household/categories.api'
import { RecurringApi } from '../../core/ledger/recurring.api'
import { ReportsApi } from '../../core/ledger/reports.api'
import { HOUSEHOLD_TIME_ZONE } from '../../core/platform/time-zone.token'
import { InstallService } from '../../core/pwa/install.service'
import { addMonths, currentMonthIn, type YearMonth } from '../../domain/month'
import { BarListHarness } from '../../shared/charts/bar-list/bar-list.harness'
import { APP_LOCALE } from '../../shared/ui/app-locale.token'
import { MonthPickerHarness } from '../../shared/ui/month-picker/month-picker.harness'
import { InsightsApi } from './data-access/insights.api'
import MonthPage from './month.page'

const TZ = 'Australia/Brisbane'
const NOW = currentMonthIn(TZ)
const PREVIOUS = addMonths(NOW, -1)

/** A month like the design's: housing (1), food (2), an uncategorised and a private bucket. */
function busyMonth(month: YearMonth): MonthReport {
  return aMonthReport(month, {
    incomeCents: 645_000,
    expenseCents: 328_450,
    netCents: 316_550,
    transactionCount: 42,
    previous: { incomeCents: 600_000, expenseCents: 357_120, netCents: 242_880 },
    topExpenses: [
      aTopExpense({
        id: 1,
        payee: 'Landlord Pty',
        categoryId: 10,
        amountCents: -162_000,
        date: `${month}-01`,
      }),
      aTopExpense({
        id: 2,
        payee: null,
        categoryId: null,
        isMasked: true,
        paidByUserId: 2,
        amountCents: -6_000,
        date: `${month}-03`,
      }),
    ],
    byGroup: [
      { bucket: 'group', groupId: 1, kind: 'expense', amountCents: 162_000, count: 1 },
      { bucket: 'group', groupId: 2, kind: 'expense', amountCents: 150_450, count: 30 },
      { bucket: 'uncategorized', groupId: null, kind: 'expense', amountCents: 10_000, count: 2 },
      { bucket: 'private', groupId: null, kind: 'expense', amountCents: 6_000, count: 1 },
      { bucket: 'group', groupId: 3, kind: 'income', amountCents: 645_000, count: 2 },
    ],
    byCategory: [
      {
        bucket: 'category',
        categoryId: 10,
        groupId: 1,
        kind: 'expense',
        amountCents: 162_000,
        count: 1,
      },
      {
        bucket: 'category',
        categoryId: 20,
        groupId: 2,
        kind: 'expense',
        amountCents: 150_450,
        count: 30,
      },
    ],
    byPerson: [
      { bucket: 'member', userId: 1, incomeCents: 0, expenseCents: 151_000, netCents: -151_000 },
      { bucket: 'member', userId: 2, incomeCents: 0, expenseCents: 101_800, netCents: -101_800 },
      { bucket: 'joint', userId: null, incomeCents: 0, expenseCents: 75_650, netCents: -75_650 },
    ],
  } as Partial<MonthReport>)
}

/** Weekly rent paid twice this month and due twice more. */
const COMMITTED: MonthReport['committed'] = {
  paidCents: 100_000,
  upcomingCents: 100_000,
  recurringCount: 1,
  items: [
    {
      id: 1,
      payee: 'Harbour Lettings',
      amountCents: 50_000,
      dueDate: `${NOW}-06`,
      paid: true,
      overdue: false,
      categoryId: 10,
    },
    {
      id: 1,
      payee: 'Harbour Lettings',
      amountCents: 50_000,
      dueDate: `${NOW}-20`,
      paid: false,
      overdue: false,
      categoryId: 10,
    },
  ],
}

describe('MonthPage', () => {
  let reports: {
    month: ReturnType<typeof vi.fn>
    trend: ReturnType<typeof vi.fn>
    merchants: ReturnType<typeof vi.fn>
  }
  let recurring: { detect: ReturnType<typeof vi.fn> }
  let insights: { show: ReturnType<typeof vi.fn>; generate: ReturnType<typeof vi.fn> }

  async function open(
    url = '/month',
    options: {
      report?: (month: YearMonth) => MonthReport
      trend?: (month: YearMonth) => TrendReport
      lang?: 'en' | 'es'
      /** The browser offers to install the app (beforeinstallprompt was caught). */
      installable?: boolean
      /** The month report fails to load (wait for the error banner instead of the content). */
      failing?: boolean
    } = {}
  ) {
    const lang = options.lang ?? 'en'
    recurring = { detect: vi.fn(async () => ({ created: 1, updated: 0 })) }
    insights = { show: vi.fn(async () => null), generate: vi.fn() }
    reports = {
      month: vi.fn(async (month: YearMonth) => {
        if (options.failing) {
          throw new Error('offline')
        }
        return (options.report ?? busyMonth)(month)
      }),
      trend: vi.fn(async (month: YearMonth) => {
        if (options.trend) {
          return options.trend(month)
        }
        const trend = aTrendReport(month, [300_000, 320_000, 310_000, 300_000, 357_120, 328_450])
        return {
          ...trend,
          totals: trend.totals.map((total, index) =>
            index === 5 ? { ...total, incomeCents: 645_000, netCents: 316_550 } : total
          ),
          series: [
            {
              bucket: 'group',
              id: 2,
              kind: 'expense',
              totalCents: 0,
              points: [0, 0, 100_000, 100_000, 100_000, 150_450].map((amountCents, index) => ({
                month: trend.months[index],
                amountCents,
              })),
            },
          ],
        }
      }),
      merchants: vi.fn(async () => [aMerchantTotal()]),
    }
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang })],
      providers: [
        i18nTestingProviders(),
        provideRouter(
          [
            { path: 'month', component: MonthPage },
            { path: 'month/:ym', component: MonthPage },
          ],
          withComponentInputBinding()
        ),
        { provide: ReportsApi, useValue: reports },
        { provide: RecurringApi, useValue: recurring },
        { provide: InsightsApi, useValue: insights },
        { provide: AccountsApi, useValue: { list: async () => [anAccount()] } },
        { provide: CategoriesApi, useValue: { tree: async () => aCategoryTree() } },
        { provide: SessionStore, useValue: aSessionStub() },
        { provide: HOUSEHOLD_TIME_ZONE, useValue: () => TZ },
        { provide: APP_LOCALE, useValue: signal(lang === 'es' ? 'es-MX' : 'en-AU') },
        {
          provide: InstallService,
          useValue: {
            canPrompt: signal(options.installable ?? false),
            installed: signal(false),
            showIosHint: signal(false),
            prompt: vi.fn(async () => 'accepted'),
          },
        },
      ],
    })
    const harness = await RouterTestingHarness.create()
    await harness.navigateByUrl(url)
    const root = harness.fixture.nativeElement as HTMLElement
    // Wait for the scope catalogue: until it loads, keys render as themselves.
    await vi.waitFor(() => {
      if (options.failing) {
        expect(root.querySelector('[data-testid="month.error"]')).not.toBeNull()
      } else {
        expect(root.querySelector('[data-testid="month.content"]')).not.toBeNull()
        expect(text(root, 'app-month-hero p')).not.toMatch(/^month\./)
      }
      expect(text(root, 'h1')).toMatch(/^(Month|Mes)$/)
    })
    await harness.fixture.whenStable()
    return { harness, root, loader: TestbedHarnessEnvironment.loader(harness.fixture) }
  }

  function text(root: ParentNode, selector: string): string {
    return root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  }

  it('test_the_hero_is_money_spent_with_the_change_against_last_month', async () => {
    const { root } = await open()

    expect(text(root, '[data-testid="month.hero"]')).toBe('$3,284.50')
    expect(text(root, '[data-testid="month.delta"]')).toMatch(/^8% less than \w+ \(\$3,571\.20\)$/)
    expect(root.querySelector('[data-testid="month.delta"] app-icon')?.className).toContain(
      'text-status-good'
    )
  })

  it('test_the_delta_comes_from_the_month_report_not_the_trend', async () => {
    // A trend with nothing before this month: the report still knows last month.
    const { root } = await open('/month', {
      trend: (month) => aTrendReport(month, [328_450]),
    })

    expect(text(root, '[data-testid="month.delta"]')).toMatch(/^8% less than \w+ \(\$3,571\.20\)$/)
  })

  /** The running month on the 16th: September up to the 16th, and the same days of July to September. */
  function runningMonth(month: YearMonth, throughDay = 16): MonthReport {
    const food = (amountCents: number) => [
      { bucket: 'group', groupId: 2, kind: 'expense' as const, amountCents, count: 3 },
    ]
    return {
      ...busyMonth(month),
      previousToDate: {
        throughDay,
        incomeCents: 600_000,
        expenseCents: 300_000,
        netCents: 300_000,
      },
      previousMonthsToDate: [-3, -2, -1].map((delta) => ({
        month: addMonths(month, delta),
        throughDay,
        expenseCents: 300_000,
        byGroup: food(75_000),
      })),
    } as MonthReport
  }

  it('test_the_running_month_compares_with_the_same_point_of_last_month', async () => {
    const { root } = await open('/month', { report: (month) => runningMonth(month) })

    // 3,284.50 so far against 3,000.00 by the 16th of last month (not its 3,571.20 in full).
    expect(text(root, '[data-testid="month.delta"]')).toMatch(
      /^9% more than at the same point in \w+ \(\$3,000\.00\)$/
    )
    expect(root.querySelector('[data-testid="month.delta"] app-icon')?.className).toContain(
      'text-status-serious'
    )
  })

  it('test_running_month_insights_use_the_same_days_of_the_previous_three_months', async () => {
    const { root } = await open('/month', { report: (month) => runningMonth(month) })
    const cards = [...root.querySelectorAll('[data-testid="month.insight"]')].map((card) =>
      card.textContent?.replace(/\s+/g, ' ').trim()
    )

    // Food: 1,504.50 so far against 750.00 on average by the same day (the trend's full months say 50%).
    expect(cards[0]).toContain('Food is 101% above your 3-month average for the same days.')
  })

  it('test_running_month_averages_wait_for_the_first_week', async () => {
    const { root } = await open('/month', { report: (month) => runningMonth(month, 5) })
    const cards = [...root.querySelectorAll('[data-testid="month.insight"]')].map((card) =>
      card.textContent?.replace(/\s+/g, ' ').trim()
    )

    expect(cards.some((card) => card?.includes('average'))).toBe(false)
    expect(cards[0]).toContain('You saved 49% of your income this month.')
  })

  it('test_the_running_month_comparison_switches_to_spanish', async () => {
    const { root } = await open('/month', { lang: 'es', report: (month) => runningMonth(month) })

    expect(text(root, '[data-testid="month.delta"]')).toMatch(
      /^9% más que a estas alturas de [a-z]+ \(\$3,000\.00\)$/
    )
  })

  it('test_the_month_view_needs_only_the_report_and_the_trend', async () => {
    const { harness } = await open()
    await harness.fixture.whenStable()

    expect(reports.month).toHaveBeenCalledExactlyOnceWith(NOW)
    expect(reports.trend).toHaveBeenCalledTimes(1)
    // The top five come with the report, and it says no summary is stored yet.
    expect(insights.show).not.toHaveBeenCalled()
  })

  it('test_a_stored_summary_is_read_when_the_report_says_there_is_one', async () => {
    const { harness } = await open(`/month/${PREVIOUS}`, {
      report: (month) => ({
        ...busyMonth(month),
        insight: { available: true, generatedAt: '2026-10-01T08:00:00.000Z', locale: 'en' },
      }),
    })
    await harness.fixture.whenStable()

    expect(insights.show).toHaveBeenCalledExactlyOnceWith(PREVIOUS)
  })

  it('test_stat_tiles_show_income_spent_and_net_saved', async () => {
    const { root } = await open()

    expect(text(root, '[data-testid="month.stats.income"]')).toContain('$6,450')
    expect(text(root, '[data-testid="month.stats.spent"]')).toContain('$3,285')
    expect(text(root, '[data-testid="month.stats.saved"]')).toContain('$3,166')
  })

  it('test_spending_by_category_comes_from_the_month_report_with_other_buckets_last', async () => {
    const { loader } = await open()
    const bars = await loader.getHarness(BarListHarness)

    expect((await bars.getRows()).map((row) => row.label)).toEqual([
      'Housing',
      'Food',
      'Uncategorised',
      'Private',
    ])
  })

  it('test_top_transactions_mask_the_partners_private_rows', async () => {
    const { root } = await open()
    const rows = [...root.querySelectorAll('[data-testid="month.top"] app-list-row')]

    expect(rows.map((row) => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringContaining('Landlord Pty'),
      expect.stringContaining('Private'),
    ])
    expect(rows[0]?.textContent).toContain('Rent')
  })

  it('test_the_months_top_merchants_follow_the_top_transactions', async () => {
    const { root } = await open()

    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="month.merchants"]')?.textContent).toContain(
        'Corner Grocer'
      )
    )
    expect(reports.merchants).toHaveBeenCalledWith(NOW, expect.anything())
  })

  it('test_a_split_top_expense_says_split_instead_of_a_category', async () => {
    const { root } = await open('/month', {
      report: (month) => ({
        ...busyMonth(month),
        topExpenses: [
          aTopExpense({
            id: 7,
            payee: 'Big W',
            categoryId: null,
            isSplit: true,
            amountCents: -9_000,
          }),
        ],
      }),
    })

    const row = root.querySelector('[data-testid="month.top"] app-list-row')
    expect(row?.textContent).toContain('Big W')
    expect(row?.textContent).toContain('Split')
    expect(row?.textContent).not.toContain('Uncategorised')
  })

  it('test_two_deterministic_insights', async () => {
    const { root } = await open()
    const cards = [...root.querySelectorAll('[data-testid="month.insight"]')].map((card) =>
      card.textContent?.replace(/\s+/g, ' ').trim()
    )

    expect(cards).toEqual([
      expect.stringContaining('Food is 50% above your 3-month average.'),
      expect.stringContaining('You saved 49% of your income this month.'),
    ])
  })

  it('test_the_ai_summary_card_leads_the_insights_for_the_month_on_screen', async () => {
    const { root } = await open(`/month/${PREVIOUS}`)

    const section = root.querySelector('[data-testid="month.insights"]')
    expect(section?.firstElementChild?.nextElementSibling?.tagName).toBe('APP-INSIGHT-SUMMARY-CARD')
    await vi.waitFor(() =>
      expect(text(root, '[data-testid="month.summary.missing"]')).toMatch(/^Get your summary for/)
    )
  })

  it('test_a_month_without_transactions_shows_the_empty_state', async () => {
    const { root } = await open('/month', { report: (month) => aMonthReport(month) })

    expect(text(root, '[data-testid="month.hero"]')).toBe('$0.00')
    expect(text(root, '[data-testid="month.empty"] h2')).toMatch(/^Nothing in [A-Z][a-z]+ yet\.$/)
    expect(
      root.querySelector('[data-testid="month.empty"] app-mascot svg')?.getAttribute('data-pose')
    ).toBe('searching')
    expect(root.querySelectorAll('app-mascot')).toHaveLength(1)
    expect(root.querySelector('[data-testid="month.empty"] a[href="/add"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="month.empty.import"]')?.getAttribute('href')).toBe(
      '/import'
    )
    expect(root.querySelector('[data-testid="month.spend"]')).toBeNull()
  })

  it('test_the_url_month_is_shown_and_the_strip_changes_it', async () => {
    const { loader, harness } = await open(`/month/${PREVIOUS}`)
    const picker = await loader.getHarness(MonthPickerHarness)

    expect(await picker.getSelectedValue()).toBe(PREVIOUS)
    expect(reports.month).toHaveBeenCalledWith(PREVIOUS)

    await picker.select(addMonths(NOW, -2))
    await harness.fixture.whenStable()
    expect(TestBed.inject(Router).url).toBe(`/month/${addMonths(NOW, -2)}`)
  })

  it('test_an_installable_app_offers_the_install_card_on_top', async () => {
    const { root } = await open('/month', { installable: true })

    await vi.waitFor(() =>
      expect(text(root, '[data-testid="month.install"] h2')).toBe(
        'Put monkimoney on your home screen'
      )
    )
    // First in the column, before the hero.
    expect(
      root.querySelector('[data-testid="month.install"]')?.closest('app-install-card')
        ?.previousElementSibling
    ).toBeNull()
  })

  it('test_the_install_card_comes_before_the_hero_and_an_empty_month_eme', async () => {
    const { root } = await open('/month', {
      installable: true,
      report: (month) => aMonthReport(month),
    })
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="month.install"]')).not.toBeNull()
    )

    const install = root.querySelector('[data-testid="month.install"]')
    const hero = root.querySelector('app-month-hero')
    const empty = root.querySelector('[data-testid="month.empty"]')
    const follows = (a: Element | null, b: Element | null) =>
      !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    expect(follows(install, hero)).toBe(true)
    expect(follows(hero, empty)).toBe(true)
    // The install card stays an icon card: the empty month's Eme is the only one.
    expect(root.querySelectorAll('app-mascot')).toHaveLength(1)
    expect(empty?.querySelector('app-mascot')).not.toBeNull()
  })

  it('test_on_a_month_with_activity_the_install_card_carries_the_only_eme', async () => {
    const { root } = await open('/month', { installable: true })
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="month.install"]')).not.toBeNull()
    )

    const eme = root.querySelectorAll('app-mascot')
    expect(eme).toHaveLength(1)
    expect(eme[0].closest('[data-testid="month.install"]')).not.toBeNull()
    expect(eme[0].querySelector('svg')?.getAttribute('data-pose')).toBe('hello')
  })

  it('test_while_the_summary_is_being_written_the_install_card_has_no_eme', async () => {
    const { root, harness } = await open('/month', { installable: true })
    insights.generate.mockImplementationOnce(() => new Promise(() => undefined))
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="month.summary.generate"]')).not.toBeNull()
    )

    root.querySelector<HTMLButtonElement>('[data-testid="month.summary.generate"]')?.click()
    await harness.fixture.whenStable()

    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="month.summary.generating"]')).not.toBeNull()
    )
    expect(root.querySelector('[data-testid="month.install"]')).not.toBeNull()
    const eme = root.querySelectorAll('app-mascot')
    expect(eme).toHaveLength(1)
    expect(eme[0].closest('[data-testid="month.summary.generating"]')).not.toBeNull()
  })

  it('test_when_the_month_fails_to_load_the_install_card_has_no_eme', async () => {
    const { root } = await open('/month', { installable: true, failing: true })
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="month.install"]')).not.toBeNull()
    )

    expect(root.querySelector('[data-testid="month.error"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="month.install"] app-mascot')).toBeNull()
  })

  it('test_without_an_install_offer_the_month_has_no_install_card', async () => {
    const { root } = await open('/month')

    expect(root.querySelector('[data-testid="month.install"]')).toBeNull()
  })

  it('test_the_strip_ends_at_the_current_month', async () => {
    const { root } = await open('/month')

    const months = [
      ...root.querySelectorAll('[data-testid="month.picker"] button[data-month]'),
    ].map((button) => button.getAttribute('data-month'))
    expect(months.at(-1)).toBe(NOW)
    expect(months.filter((month) => month !== null && month > NOW)).toEqual([])
  })

  it('test_a_future_or_invalid_month_falls_back_to_the_current_one', async () => {
    const { loader } = await open(`/month/${addMonths(NOW, 3)}`)

    expect(await (await loader.getHarness(MonthPickerHarness)).getSelectedValue()).toBe(NOW)
  })

  it('test_the_current_month_shows_what_the_recurring_payments_commit', async () => {
    const { root } = await open('/month', {
      report: (month) => ({ ...busyMonth(month), committed: COMMITTED }),
    })

    const card = root.querySelector('app-committed-card')
    expect(card?.previousElementSibling?.getAttribute('data-testid')).toBe('month.stats')
    expect(text(root, '[data-testid="month.committed.due"]')).toBe('Still due $1,000.00')
    // 6,450 earned − 3,284.50 spent − 1,000 still due.
    expect(text(root, '[data-testid="month.committed.free"]')).toBe('Free after bills $2,165.50')
    expect(root.querySelectorAll('[data-testid="month.committed.item"]')).toHaveLength(2)
  })

  it('test_a_past_month_shows_what_its_recurring_payments_took', async () => {
    const { root } = await open(`/month/${PREVIOUS}`, {
      report: (month) => ({
        ...busyMonth(month),
        committed: { ...COMMITTED, upcomingCents: 0, items: COMMITTED.items.slice(0, 1) },
      }),
    })

    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="month.committed"]')).not.toBeNull()
    )
    expect(root.querySelector('[data-testid="month.committed"]')?.getAttribute('data-past')).toBe(
      'true'
    )
    expect(text(root, '[data-testid="month.committed.paid"]')).toBe('Paid $1,000.00')
    expect(root.querySelector('[data-testid="month.committed.due"]')).toBeNull()
    expect(root.querySelector('[data-testid="month.committed.hint"]')).toBeNull()
  })

  it('test_detecting_recurring_payments_from_the_hint_reloads_the_month', async () => {
    let detected = false
    const { harness, root } = await open('/month', {
      report: (month) => ({
        ...aMonthReport(month),
        ...(detected ? { committed: COMMITTED } : {}),
      }),
    })
    expect(root.querySelector('[data-testid="month.empty"]')).not.toBeNull()
    recurring.detect.mockImplementation(async () => {
      detected = true
      return { created: 1, updated: 0 }
    })
    const calls = reports.month.mock.calls.length

    root.querySelector<HTMLButtonElement>('[data-testid="month.committed.detect"]')?.click()

    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="month.committed"]')).not.toBeNull()
    )
    await harness.fixture.whenStable()
    expect(recurring.detect).toHaveBeenCalledTimes(1)
    expect(reports.month.mock.calls.length).toBeGreaterThan(calls)
    expect(root.querySelector('[data-testid="month.committed.hint"]')).toBeNull()
  })

  it('test_copy_switches_to_spanish', async () => {
    const { root } = await open('/month', { lang: 'es' })

    expect(text(root, 'h1')).toBe('Mes')
    expect(text(root, '[data-testid="month.delta"]')).toMatch(
      /^8% menos que [a-z]+ \(\$3,571\.20\)$/
    )
  })
})
