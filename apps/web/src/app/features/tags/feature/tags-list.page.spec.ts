import { Component, computed, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Router, provideRouter } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { httpError, networkError } from '../../../../testing/session-fixtures'
import { aTagSummary } from '../../../../testing/tag-fixtures'
import { TagsApi, type TagSummary } from '../../../core/ledger/tags.api'
import { TagsStore, type TagsStatus } from '../../../core/ledger/tags.store'
import { MonthStore } from '../../../core/month/month.store'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import TagsListPage from './tags-list.page'

@Component({ template: '<p data-testid="stub">elsewhere</p>' })
class Stub {}

describe('TagsListPage', () => {
  afterEach(() => TestBed.inject(BottomSheetService).closeAll())

  let store: {
    tags: ReturnType<typeof signal<TagSummary[]>>
    status: ReturnType<typeof signal<TagsStatus>>
    error: ReturnType<typeof signal<unknown>>
    load: ReturnType<typeof vi.fn>
    refresh: ReturnType<typeof vi.fn>
  }
  let api: { list: ReturnType<typeof vi.fn> }

  async function open(
    tags: TagSummary[],
    status: TagsStatus = 'ready',
    url = '/tags',
    ranged: TagSummary[] = [aTagSummary({ tag: 'This year only', count: 2, expenseCents: 900 })]
  ) {
    api = { list: vi.fn(async () => ranged) }
    store = {
      tags: signal(tags),
      status: signal(status),
      error: signal<unknown>(status === 'error' ? networkError() : null),
      load: vi.fn(async () => undefined),
      refresh: vi.fn(async () => undefined),
    }
    TestBed.configureTestingModule({
      imports: [i18nTesting()],
      providers: [
        i18nTestingProviders(),
        provideRouter([
          { path: 'tags', component: TagsListPage },
          { path: 'tags/:tag', component: Stub },
          { path: 'transactions', component: Stub },
          { path: 'settings', component: Stub },
        ]),
        { provide: TagsStore, useValue: store },
        { provide: TagsApi, useValue: api },
        {
          provide: MonthStore,
          useValue: { ledgerRevision: signal(0), current: computed(() => '2026-10') },
        },
        { provide: APP_LOCALE, useValue: signal('en-AU') },
      ],
    })
    const harness = await RouterTestingHarness.create()
    await harness.navigateByUrl(url)
    const root = harness.fixture.nativeElement as HTMLElement
    await vi.waitFor(() => expect(root.textContent).toContain('Tags'))
    await harness.fixture.whenStable()
    return { harness, root }
  }

  function texts(root: ParentNode, selector: string): string[] {
    return [...root.querySelectorAll(selector)].map(
      (element) => element.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    )
  }

  it('test_lists_each_tag_with_its_count_months_and_totals', async () => {
    const { root } = await open([
      aTagSummary(),
      aTagSummary({
        tag: 'camping',
        count: 1,
        expenseCents: 3_000,
        setAsideCents: 0,
        firstDate: '2026-10-20',
        lastDate: '2026-10-20',
      }),
    ])

    expect(store.load).toHaveBeenCalled()
    expect(texts(root, '[data-testid="tags.row.name"]')).toEqual(['Bali 2027', 'camping'])
    const [bali, camping] = texts(root, '[data-testid="tags.row"]')
    // en-AU writes July in full even in its short month format.
    expect(bali).toContain('4 transactions · July 2026 – Jan 2027')
    expect(camping).toContain('1 transaction · Oct 2026')
    expect(texts(root, '[data-testid="tags.row.totals"]')).toEqual([
      'Spent $130.00 · Set aside $800.00',
      'Spent $30.00',
    ])
  })

  it('test_a_row_opens_its_tag_with_the_tag_encoded_in_the_url', async () => {
    const { root } = await open([aTagSummary({ tag: 'Bali / Lombok' })])

    const row = root.querySelector('[data-testid="tags.row"]') as HTMLAnchorElement

    expect(row.getAttribute('href')).toBe('/tags/Bali%20%2F%20Lombok')
  })

  it('test_without_tags_the_empty_state_says_how_to_add_one', async () => {
    const { root } = await open([])

    const empty = root.querySelector('[data-testid="tags.empty"]')
    expect(empty?.querySelector('app-mascot')).toBeNull()
    expect(empty?.textContent).toContain('No tags yet')
    expect(empty?.textContent).toContain('add a tag')
    expect(empty?.querySelector('a')?.getAttribute('href')).toBe('/transactions')
  })

  it('test_a_server_error_says_it_is_on_our_side_not_the_connection', async () => {
    const { root, harness } = await open([], 'error')

    store.error.set(httpError(500))
    await harness.fixture.whenStable()

    expect(root.querySelector('[data-testid="tags.error"] p')?.textContent?.trim()).toBe(
      'Something went wrong on our side. Try again in a moment.'
    )
    expect(
      root.querySelector('[data-testid="tags.error"] app-mascot svg')?.getAttribute('data-pose')
    ).toBe('oops')
  })

  it('test_a_failed_load_offers_to_try_again', async () => {
    const { root, harness } = await open([], 'error')
    expect(
      root.querySelector('[data-testid="tags.error"] app-mascot svg')?.getAttribute('data-pose')
    ).toBe('sleeping')

    ;(root.querySelector('[data-testid="tags.error"] button') as HTMLElement).click()
    await harness.fixture.whenStable()

    expect(store.refresh).toHaveBeenCalled()
  })

  it('test_every_date_is_the_default_period', async () => {
    const { root } = await open([aTagSummary()])

    expect(texts(root, '[data-testid="tags.period"]')).toEqual(['All time'])
    expect(api.list).not.toHaveBeenCalled()
  })

  it('test_a_period_in_the_url_lists_the_tags_of_those_dates', async () => {
    const { root } = await open([aTagSummary()], 'ready', '/tags?period=thisYear')
    await vi.waitFor(() =>
      expect(texts(root, '[data-testid="tags.row.name"]')).toEqual(['This year only'])
    )

    expect(api.list).toHaveBeenCalledWith({ from: '2026-01-01', to: '2026-12-31' })
    expect(texts(root, '[data-testid="tags.period"]')).toEqual(['This year'])
    // The tag keeps the period when it opens.
    const row = root.querySelector('[data-testid="tags.row"]') as HTMLAnchorElement
    expect(row.getAttribute('href')).toBe('/tags/This%20year%20only?period=thisYear')
  })

  it('test_a_period_without_tags_offers_every_date', async () => {
    const { root } = await open([aTagSummary()], 'ready', '/tags?period=lastYear', [])
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="tags.emptyPeriod"]')).not.toBeNull()
    )

    const empty = root.querySelector('[data-testid="tags.emptyPeriod"]')
    expect(empty?.textContent).toContain('No tags in this period')
    ;(empty?.querySelector('button') as HTMLElement).click()
    await vi.waitFor(() =>
      expect(texts(root, '[data-testid="tags.row.name"]')).toEqual(['Bali 2027'])
    )

    expect(TestBed.inject(Router).url).toBe('/tags')
  })

  const MARCH_2025 = '/tags?period=custom&from=2025-03-03&to=2025-03-20'

  async function pickOption(harness: RouterTestingHarness, name: string) {
    const root = harness.fixture.nativeElement as HTMLElement
    ;(root.querySelector('[data-testid="tags.period"]') as HTMLElement).click()
    await harness.fixture.whenStable()
    const option = await vi.waitFor(() => {
      const found = [...document.querySelectorAll('[role="option"]')].find(
        (element) => element.textContent?.trim() === name
      )
      expect(found).toBeDefined()
      return found as HTMLElement
    })
    option.click()
    await harness.fixture.whenStable()
  }

  async function typeRange(harness: RouterTestingHarness, from: string, to: string) {
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="tags.range"]')).not.toBeNull()
    )
    for (const [field, value] of [
      ['from', from],
      ['to', to],
    ] as const) {
      const input = document.querySelector(
        `[data-testid="tags.range.${field}"]`
      ) as HTMLInputElement
      input.value = value
      input.dispatchEvent(new Event('change'))
    }
    ;(document.querySelector('[data-testid="tags.range.apply"]') as HTMLElement).click()
    await harness.fixture.whenStable()
  }

  it('test_a_custom_range_in_the_url_lists_the_tags_of_its_dates_with_the_range_on_the_chip', async () => {
    const { root } = await open([aTagSummary()], 'ready', MARCH_2025)
    await vi.waitFor(() =>
      expect(texts(root, '[data-testid="tags.row.name"]')).toEqual(['This year only'])
    )

    expect(api.list).toHaveBeenCalledWith({ from: '2025-03-03', to: '2025-03-20' })
    // Another year than today's: the chip names it.
    expect(texts(root, '[data-testid="tags.period"]')).toEqual(['3–20 Mar 2025'])
    const row = root.querySelector('[data-testid="tags.row"]') as HTMLAnchorElement
    expect(row.getAttribute('href')).toBe(
      '/tags/This%20year%20only?period=custom&from=2025-03-03&to=2025-03-20'
    )
  })

  it('test_a_custom_range_ending_before_it_starts_in_the_url_is_all_time', async () => {
    const { root } = await open(
      [aTagSummary()],
      'ready',
      '/tags?period=custom&from=2025-03-20&to=2025-03-03'
    )

    expect(texts(root, '[data-testid="tags.period"]')).toEqual(['All time'])
    expect(texts(root, '[data-testid="tags.row.name"]')).toEqual(['Bali 2027'])
    expect(api.list).not.toHaveBeenCalled()
  })

  it('test_a_custom_range_picked_in_its_sheet_goes_to_the_url', async () => {
    const { harness, root } = await open([aTagSummary()])

    await pickOption(harness, 'Custom range')
    await typeRange(harness, '2025-03-03', '2025-03-20')

    await vi.waitFor(() =>
      expect(TestBed.inject(Router).url).toBe('/tags?period=custom&from=2025-03-03&to=2025-03-20')
    )
    await vi.waitFor(() =>
      expect(texts(root, '[data-testid="tags.period"]')).toEqual(['3–20 Mar 2025'])
    )
    expect(api.list).toHaveBeenCalledWith({ from: '2025-03-03', to: '2025-03-20' })
  })

  it('test_the_range_sheet_opens_with_the_range_on_screen', async () => {
    const { harness } = await open([aTagSummary()], 'ready', MARCH_2025)

    await pickOption(harness, 'Custom range')

    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="tags.range"]')).not.toBeNull()
    )
    const value = (field: string) =>
      (document.querySelector(`[data-testid="tags.range.${field}"]`) as HTMLInputElement).value
    expect(value('from')).toBe('2025-03-03')
    expect(value('to')).toBe('2025-03-20')
  })

  it('test_the_range_sheet_refuses_an_end_before_the_start', async () => {
    const { harness } = await open([aTagSummary()])

    await pickOption(harness, 'Custom range')
    await typeRange(harness, '2025-03-20', '2025-03-03')

    const error = document.querySelector('[data-testid="tags.range.to.error"]')
    expect(error?.textContent).toContain('The end date is before the start date.')
    const input = document.querySelector('[data-testid="tags.range.to"]') as HTMLInputElement
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe(error?.id)
    expect(TestBed.inject(Router).url).toBe('/tags')
  })

  it('test_the_range_sheet_asks_for_both_dates', async () => {
    const { harness } = await open([aTagSummary()])

    await pickOption(harness, 'Custom range')
    await typeRange(harness, '', '')

    expect(document.querySelector('[data-testid="tags.range.from.error"]')?.textContent).toContain(
      'Pick a date.'
    )
    expect(document.querySelector('[data-testid="tags.range.to.error"]')?.textContent).toContain(
      'Pick a date.'
    )
    expect(TestBed.inject(Router).url).toBe('/tags')
  })

  it('test_choosing_a_preset_clears_the_custom_dates_from_the_url', async () => {
    const { harness } = await open([aTagSummary()], 'ready', MARCH_2025)

    await pickOption(harness, 'This year')

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/tags?period=thisYear'))
    expect(api.list).toHaveBeenLastCalledWith({ from: '2026-01-01', to: '2026-12-31' })
  })
})
