import { consentAccess, whoIsAsking } from './consent-copy'

describe('whoIsAsking', () => {
  it('test_a_known_host_is_named_as_the_assistant', () => {
    expect(
      whoIsAsking({ trust: 'known', displayName: 'Claude', redirectHost: 'claude.ai' })
    ).toEqual({ key: 'connect.who.known', params: { name: 'Claude' }, caution: false })
  })

  it('test_a_loopback_host_is_a_program_on_this_device', () => {
    expect(
      whoIsAsking({ trust: 'local', displayName: 'Inspector', redirectHost: '127.0.0.1' })
    ).toEqual({ key: 'connect.who.local', params: {}, caution: false })
  })

  it('test_an_unknown_host_is_never_named_by_what_it_calls_itself', () => {
    const copy = whoIsAsking({
      trust: 'unknown',
      displayName: 'Claude',
      redirectHost: 'assistant.example.com',
    })

    expect(copy).toEqual({
      key: 'connect.who.unknown',
      params: { host: 'assistant.example.com' },
      caution: true,
    })
    expect(JSON.stringify(copy)).not.toContain('Claude')
  })
})

describe('consentAccess', () => {
  it('test_without_the_switch_the_screen_says_read_only_and_asks_for_read_access', () => {
    expect(consentAccess(false)).toEqual({
      line: 'connect.canSee.readOnly',
      approve: 'connect.approve',
    })
  })

  it('test_with_the_switch_the_read_only_line_turns_into_read_and_add', () => {
    expect(consentAccess(true)).toEqual({
      line: 'connect.canSee.readAndAdd',
      approve: 'connect.approveWrite',
    })
  })
})
