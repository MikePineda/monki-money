import {
  PENDING_CONNECT_KEY,
  clearPendingConnect,
  connectUrl,
  resumeConnectOr,
  savePendingConnect,
} from './pending-connect'

describe('pending connector request', () => {
  afterEach(() => sessionStorage.clear())

  it('test_the_consent_url_carries_the_request_id_encoded', () => {
    expect(connectUrl('mm_rq_a-b_c')).toBe('/connect?request=mm_rq_a-b_c')
    expect(connectUrl('a&b')).toBe('/connect?request=a%26b')
  })

  it('test_a_waiting_request_wins_over_the_usual_next_step', () => {
    savePendingConnect(window, 'mm_rq_abc')

    expect(sessionStorage.getItem(PENDING_CONNECT_KEY)).toBe('mm_rq_abc')
    expect(resumeConnectOr(window, '/onboarding')).toBe('/connect?request=mm_rq_abc')
  })

  it('test_without_a_waiting_request_the_usual_next_step_stays', () => {
    expect(resumeConnectOr(window, '/onboarding')).toBe('/onboarding')

    savePendingConnect(window, 'mm_rq_abc')
    clearPendingConnect(window)
    expect(resumeConnectOr(window, '/month')).toBe('/month')
  })

  it('test_blocked_storage_never_breaks_the_way_on', () => {
    const blocked = {
      get sessionStorage(): Storage {
        throw new Error('SecurityError')
      },
    } as unknown as Window

    expect(() => savePendingConnect(blocked, 'mm_rq_abc')).not.toThrow()
    expect(() => clearPendingConnect(blocked)).not.toThrow()
    expect(resumeConnectOr(blocked, '/month')).toBe('/month')
  })
})
