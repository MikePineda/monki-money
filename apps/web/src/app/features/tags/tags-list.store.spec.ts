import { ApplicationRef, computed, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { httpError, networkError } from '../../../testing/session-fixtures'
import { aTagSummary } from '../../../testing/tag-fixtures'
import { TagsApi, type TagSummary } from '../../core/ledger/tags.api'
import { TagsStore, type TagsStatus } from '../../core/ledger/tags.store'
import { MonthStore } from '../../core/month/month.store'
import { TagsListStore } from './tags-list.store'

describe('TagsListStore', () => {
  let api: { list: ReturnType<typeof vi.fn> }
  let shared: {
    tags: ReturnType<typeof signal<TagSummary[]>>
    status: ReturnType<typeof signal<TagsStatus>>
    error: ReturnType<typeof signal<unknown>>
    load: ReturnType<typeof vi.fn>
    refresh: ReturnType<typeof vi.fn>
  }
  let ledgerRevision: ReturnType<typeof signal<number>>

  function setup() {
    api = { list: vi.fn(async () => [aTagSummary({ tag: 'This year', expenseCents: 500 })]) }
    shared = {
      tags: signal([aTagSummary()]),
      status: signal<TagsStatus>('ready'),
      error: signal<unknown>(null),
      load: vi.fn(async () => undefined),
      refresh: vi.fn(async () => undefined),
    }
    ledgerRevision = signal(0)
    TestBed.configureTestingModule({
      providers: [
        TagsListStore,
        { provide: TagsApi, useValue: api },
        { provide: TagsStore, useValue: shared },
        {
          provide: MonthStore,
          useValue: { ledgerRevision, current: computed(() => '2026-10') },
        },
      ],
    })
    return TestBed.inject(TagsListStore)
  }

  async function settle(): Promise<void> {
    TestBed.tick()
    await TestBed.inject(ApplicationRef).whenStable()
  }

  it('test_every_date_is_the_shared_list_with_no_extra_request', async () => {
    const store = setup()
    store.load()
    await settle()

    expect(store.period()).toEqual({ period: 'all' })
    expect(store.tags().map((tag) => tag.tag)).toEqual(['Bali 2027'])
    expect(store.status()).toBe('ready')
    expect(shared.load).toHaveBeenCalled()
    expect(api.list).not.toHaveBeenCalled()
  })

  it('test_a_period_reads_the_tags_of_its_dates', async () => {
    const store = setup()

    store.setPeriod({ period: 'thisYear' })
    expect(store.status()).toBe('loading')
    await settle()

    expect(api.list).toHaveBeenCalledWith({ from: '2026-01-01', to: '2026-12-31' })
    expect(store.tags().map((tag) => tag.tag)).toEqual(['This year'])
    expect(store.status()).toBe('ready')
  })

  it('test_a_change_in_the_ledger_reads_the_period_again', async () => {
    const store = setup()
    store.setPeriod({ period: 'last12' })
    await settle()

    ledgerRevision.set(1)
    await settle()

    expect(api.list).toHaveBeenCalledTimes(2)
    expect(api.list).toHaveBeenLastCalledWith({ from: '2025-11-01' })
  })

  it('test_a_server_error_is_told_apart_from_no_connection', async () => {
    const store = setup()
    api.list.mockRejectedValueOnce(httpError(500))
    store.setPeriod({ period: 'lastYear' })
    await settle()
    expect(store.failure()).toBe('server')

    store.setPeriod({ period: 'all' })
    shared.status.set('error')
    shared.error.set(networkError())
    expect(store.failure()).toBe('offline')
  })

  it('test_a_failed_period_is_an_error_that_retry_fixes', async () => {
    const store = setup()
    api.list.mockRejectedValueOnce(networkError())
    store.setPeriod({ period: 'lastYear' })
    await settle()
    expect(store.status()).toBe('error')
    expect(store.failure()).toBe('offline')

    store.retry()
    await settle()

    expect(store.status()).toBe('ready')
  })

  it('test_a_custom_range_reads_the_tags_of_its_dates', async () => {
    const store = setup()

    store.setPeriod({ period: 'custom', from: '2026-03-01', to: '2026-03-31' })
    await settle()

    expect(api.list).toHaveBeenCalledWith({ from: '2026-03-01', to: '2026-03-31' })
    expect(store.status()).toBe('ready')
  })

  it('test_another_custom_range_never_shows_the_list_of_the_first_one', async () => {
    const store = setup()
    api.list.mockResolvedValueOnce([aTagSummary({ tag: 'March' })])
    store.setPeriod({ period: 'custom', from: '2026-03-01', to: '2026-03-31' })
    await settle()
    expect(store.tags().map((tag) => tag.tag)).toEqual(['March'])

    let release: (tags: TagSummary[]) => void = () => undefined
    api.list.mockReturnValueOnce(new Promise<TagSummary[]>((resolve) => (release = resolve)))
    store.setPeriod({ period: 'custom', from: '2026-04-01', to: '2026-04-30' })
    TestBed.tick()

    expect(store.status()).toBe('loading')
    expect(store.tags()).toEqual([])
    release([aTagSummary({ tag: 'April' })])
    await settle()
    expect(api.list).toHaveBeenLastCalledWith({ from: '2026-04-01', to: '2026-04-30' })
    expect(store.tags().map((tag) => tag.tag)).toEqual(['April'])
  })

  it('test_the_same_custom_range_again_does_not_read_it_twice', async () => {
    const store = setup()
    store.setPeriod({ period: 'custom', from: '2026-03-01', to: '2026-03-31' })
    await settle()

    store.setPeriod({ period: 'custom', from: '2026-03-01', to: '2026-03-31' })
    await settle()

    expect(api.list).toHaveBeenCalledTimes(1)
  })
})
