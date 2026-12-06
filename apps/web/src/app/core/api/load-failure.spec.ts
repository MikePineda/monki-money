import { httpError, networkError } from '../../../testing/session-fixtures'
import { loadFailureIcon, loadFailureMascot, loadFailureOf } from './load-failure'

describe('loadFailureOf', () => {
  it('test_no_network_is_an_offline_failure', () => {
    expect(loadFailureOf(networkError())).toBe('offline')
    expect(loadFailureOf(new TypeError('Failed to fetch'))).toBe('offline')
  })

  it('test_a_5xx_is_a_server_failure_not_a_connection_problem', () => {
    expect(loadFailureOf(httpError(500))).toBe('server')
    expect(loadFailureOf(httpError(503))).toBe('server')
  })

  it('test_anything_else_that_answered_is_a_server_failure', () => {
    expect(loadFailureOf(httpError(404))).toBe('server')
    expect(loadFailureOf(new Error('boom'))).toBe('server')
  })
})

describe('loadFailureIcon', () => {
  it('test_offline_keeps_wifi_off_and_a_server_failure_gets_the_alert', () => {
    expect(loadFailureIcon('offline')).toBe('wifi-off')
    expect(loadFailureIcon('server')).toBe('triangle-alert')
  })
})

describe('loadFailureMascot', () => {
  it('test_offline_sleeps_and_a_server_failure_says_oops', () => {
    expect(loadFailureMascot('offline')).toBe('sleeping')
    expect(loadFailureMascot('server')).toBe('oops')
  })
})
