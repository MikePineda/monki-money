import { TestBed } from '@angular/core/testing'
import { API, type ApiClient } from '../../../core/api/api'
import { aTransaction } from '../../../../testing/ledger-fixtures'
import { ReceiptsApi } from './receipts.api'

describe('ReceiptsApi', () => {
  function setup(answer: unknown) {
    const request = vi.fn(async () => answer)
    TestBed.configureTestingModule({
      providers: [{ provide: API, useValue: async () => ({ request }) as unknown as ApiClient }],
    })
    return TestBed.inject(ReceiptsApi)
  }

  it('test_matches_carry_the_banks_reach_and_whether_a_match_is_already_split', async () => {
    const api = setup({ data: [], meta: { bankThrough: '2026-09-10', alreadySplit: true } })

    await expect(api.matches(2345, '2026-09-14', 'AUD')).resolves.toEqual({
      rows: [],
      bankThrough: '2026-09-10',
      alreadySplit: true,
    })
  })

  it('test_an_older_api_without_meta_still_offers_its_rows', async () => {
    // During a deploy or after a rollback this build can talk to the previous API.
    const row = aTransaction({ id: 77 })

    await expect(setup({ data: [row] }).matches(2345, '2026-09-14', null)).resolves.toEqual({
      rows: [row],
      bankThrough: null,
      alreadySplit: false,
    })
  })

  it('test_an_older_api_without_already_split_reads_as_false', async () => {
    const api = setup({ data: [], meta: { bankThrough: '2026-09-10' } })

    await expect(api.matches(2345, '2026-09-14', null)).resolves.toEqual({
      rows: [],
      bankThrough: '2026-09-10',
      alreadySplit: false,
    })
  })
})
