import { ApplicationRef } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { aMerchantDetail, anUnknownMerchant } from '../../../testing/merchant-fixtures'
import { networkError } from '../../../testing/session-fixtures'
import { ReportsApi } from '../../core/ledger/reports.api'
import { MerchantDetailStore } from './merchant-detail.store'

describe('MerchantDetailStore', () => {
  let reports: { merchantDetail: ReturnType<typeof vi.fn> }

  function setup() {
    reports = { merchantDetail: vi.fn(async () => aMerchantDetail()) }
    TestBed.configureTestingModule({
      providers: [MerchantDetailStore, { provide: ReportsApi, useValue: reports }],
    })
    return TestBed.inject(MerchantDetailStore)
  }

  async function settle(): Promise<void> {
    TestBed.tick()
    await TestBed.inject(ApplicationRef).whenStable()
  }

  it('test_loads_the_merchant_by_its_key', async () => {
    const store = setup()
    store.open('corner grocer')
    expect(store.status()).toBe('loading')

    await settle()

    expect(reports.merchantDetail).toHaveBeenCalledWith('corner grocer', expect.anything())
    expect(store.status()).toBe('ready')
    expect(store.detail()?.name).toBe('Corner Grocer')
  })

  it('test_the_coverage_says_how_many_purchases_were_itemised', async () => {
    const store = setup()
    store.open('corner grocer')
    await settle()

    expect(store.coverage()).toEqual({
      kind: 'some',
      itemised: 3,
      purchases: 9,
      itemisedCents: 12_000,
      totalCents: 41_000,
    })
  })

  it('test_a_merchant_with_nothing_in_the_window_is_empty', async () => {
    const store = setup()
    reports.merchantDetail.mockResolvedValueOnce(anUnknownMerchant())
    store.open('nobody')

    await settle()

    expect(store.status()).toBe('empty')
  })

  it('test_a_failed_load_is_an_error_and_retry_reads_it_again', async () => {
    const store = setup()
    reports.merchantDetail.mockRejectedValueOnce(networkError())
    store.open('corner grocer')
    await settle()
    expect(store.status()).toBe('error')

    store.retry()
    await settle()

    expect(reports.merchantDetail).toHaveBeenCalledTimes(2)
    expect(store.status()).toBe('ready')
  })
})
