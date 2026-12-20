import { toYearMonth } from '../../domain/month'
import {
  TAG_PERIODS,
  sameTagPeriod,
  tagPeriodKey,
  tagPeriodOf,
  tagPeriodParams,
  tagRangeOf,
  tagRangeProblems,
} from './tag-period'

const OCTOBER = toYearMonth(2026, 10)
const JANUARY = toYearMonth(2026, 1)

describe('tag periods', () => {
  it('test_all_time_reads_every_date', () => {
    expect(tagRangeOf({ period: 'all' }, OCTOBER)).toEqual({})
  })

  it('test_the_last_twelve_months_start_eleven_months_before_this_one', () => {
    expect(tagRangeOf({ period: 'last12' }, OCTOBER)).toEqual({ from: '2025-11-01' })
    expect(tagRangeOf({ period: 'last12' }, JANUARY)).toEqual({ from: '2025-02-01' })
  })

  it('test_this_year_and_last_year_are_whole_calendar_years', () => {
    expect(tagRangeOf({ period: 'thisYear' }, OCTOBER)).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    })
    expect(tagRangeOf({ period: 'lastYear' }, OCTOBER)).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
    })
  })

  it('test_a_custom_range_reads_its_own_two_dates', () => {
    expect(tagRangeOf({ period: 'custom', from: '2025-12-20', to: '2026-01-10' }, OCTOBER)).toEqual(
      { from: '2025-12-20', to: '2026-01-10' }
    )
  })

  it('test_a_period_is_read_from_the_url_and_anything_else_is_all_time', () => {
    for (const period of TAG_PERIODS) {
      expect(tagPeriodOf({ period })).toEqual({ period })
    }
    expect(tagPeriodOf({ period: undefined })).toEqual({ period: 'all' })
    expect(tagPeriodOf({ period: '' })).toEqual({ period: 'all' })
    expect(tagPeriodOf({ period: 'forever' })).toEqual({ period: 'all' })
  })

  it('test_a_custom_range_is_read_from_the_url_with_its_dates', () => {
    expect(tagPeriodOf({ period: 'custom', from: '2026-03-01', to: '2026-03-31' })).toEqual({
      period: 'custom',
      from: '2026-03-01',
      to: '2026-03-31',
    })
    expect(tagPeriodOf({ period: 'custom', from: '2026-03-01', to: '2026-03-01' })).toEqual({
      period: 'custom',
      from: '2026-03-01',
      to: '2026-03-01',
    })
  })

  it('test_a_custom_range_without_two_real_dates_in_order_is_all_time', () => {
    const allTime = { period: 'all' }
    expect(tagPeriodOf({ period: 'custom' })).toEqual(allTime)
    expect(tagPeriodOf({ period: 'custom', from: '2026-03-01' })).toEqual(allTime)
    expect(tagPeriodOf({ period: 'custom', from: '2026-03-01', to: 'soon' })).toEqual(allTime)
    expect(tagPeriodOf({ period: 'custom', from: '2026-02-30', to: '2026-03-31' })).toEqual(allTime)
    expect(tagPeriodOf({ period: 'custom', from: '2026-04-01', to: '2026-03-31' })).toEqual(allTime)
  })

  it('test_a_preset_ignores_dates_in_the_url', () => {
    expect(tagPeriodOf({ period: 'thisYear', from: '2026-03-01', to: '2026-03-31' })).toEqual({
      period: 'thisYear',
    })
  })

  it('test_a_preset_clears_the_dates_from_the_url_and_all_time_clears_everything', () => {
    expect(tagPeriodParams({ period: 'lastYear' })).toEqual({
      period: 'lastYear',
      from: null,
      to: null,
    })
    expect(tagPeriodParams({ period: 'all' })).toEqual({ period: null, from: null, to: null })
    expect(tagPeriodParams({ period: 'custom', from: '2026-03-01', to: '2026-03-31' })).toEqual({
      period: 'custom',
      from: '2026-03-01',
      to: '2026-03-31',
    })
  })

  it('test_two_custom_ranges_are_different_periods_unless_their_dates_match', () => {
    const march = { period: 'custom', from: '2026-03-01', to: '2026-03-31' } as const
    const april = { period: 'custom', from: '2026-04-01', to: '2026-04-30' } as const
    expect(sameTagPeriod(march, april)).toBe(false)
    expect(sameTagPeriod(march, { ...march })).toBe(true)
    expect(sameTagPeriod({ period: 'all' }, { period: 'all' })).toBe(true)
    expect(tagPeriodKey(march)).not.toBe(tagPeriodKey(april))
  })

  it('test_a_custom_range_needs_both_dates', () => {
    expect(tagRangeProblems({ from: '', to: '' })).toEqual({ from: 'missing', to: 'missing' })
    expect(tagRangeProblems({ from: '2026-03-01', to: '' })).toEqual({ to: 'missing' })
    expect(tagRangeProblems({ from: '', to: '2026-03-01' })).toEqual({ from: 'missing' })
  })

  it('test_a_custom_range_cannot_end_before_it_starts_but_may_be_one_day', () => {
    expect(tagRangeProblems({ from: '2026-03-10', to: '2026-03-09' })).toEqual({ to: 'order' })
    expect(tagRangeProblems({ from: '2026-03-10', to: '2026-03-10' })).toEqual({})
    expect(tagRangeProblems({ from: '2025-12-20', to: '2026-01-10' })).toEqual({})
  })
})
