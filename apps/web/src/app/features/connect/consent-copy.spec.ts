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

  it('test_with_the_switch_on_a_known_or_local_client_asks_to_read_and_add', () => {
    expect(
      whoIsAsking({ trust: 'known', displayName: 'Claude', redirectHost: 'claude.ai' }, true)
    ).toEqual({ key: 'connect.who.knownWrite', params: { name: 'Claude' }, caution: false })
    expect(
      whoIsAsking({ trust: 'local', displayName: 'Inspector', redirectHost: '127.0.0.1' }, true)
    ).toEqual({ key: 'connect.who.localWrite', params: {}, caution: false })
  })

  it('test_the_unknown_host_warning_reads_the_same_with_the_switch_on', () => {
    const request = { trust: 'unknown', displayName: 'X', redirectHost: 'a.example.com' } as const
    expect(whoIsAsking(request, true)).toEqual(whoIsAsking(request, false))
    expect(whoIsAsking(request, false, true)).toEqual(whoIsAsking(request, false))
    expect(whoIsAsking(request, true, true)).toEqual(whoIsAsking(request, false))
  })

  it('test_with_only_the_import_switch_on_a_known_or_local_client_asks_to_read_and_import', () => {
    expect(
      whoIsAsking({ trust: 'known', displayName: 'Claude', redirectHost: 'claude.ai' }, false, true)
    ).toEqual({ key: 'connect.who.knownImport', params: { name: 'Claude' }, caution: false })
    expect(
      whoIsAsking({ trust: 'local', displayName: 'Inspector', redirectHost: '::1' }, false, true)
    ).toEqual({ key: 'connect.who.localImport', params: {}, caution: false })
  })

  it('test_with_both_switches_on_a_known_or_local_client_asks_to_read_add_and_import', () => {
    expect(
      whoIsAsking({ trust: 'known', displayName: 'Claude', redirectHost: 'claude.ai' }, true, true)
    ).toEqual({ key: 'connect.who.knownWriteImport', params: { name: 'Claude' }, caution: false })
    expect(
      whoIsAsking({ trust: 'local', displayName: 'Inspector', redirectHost: '::1' }, true, true)
    ).toEqual({ key: 'connect.who.localWriteImport', params: {}, caution: false })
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
      heading: 'connect.canSee.title',
      line: 'connect.canSee.readOnly',
      icon: 'lock',
      provider: 'connect.provider',
      approve: 'connect.approve',
    })
  })

  it('test_with_the_switch_the_read_only_line_turns_into_read_and_add', () => {
    expect(consentAccess(true)).toEqual({
      heading: 'connect.canSee.titleWrite',
      line: 'connect.canSee.readAndAdd',
      icon: 'pencil',
      provider: 'connect.providerWrite',
      approve: 'connect.approveWrite',
    })
  })

  it('test_with_only_the_import_switch_the_screen_says_read_and_import_never_add', () => {
    expect(consentAccess(false, true)).toEqual({
      heading: 'connect.canSee.titleImport',
      line: 'connect.canSee.readAndImport',
      icon: 'file-up',
      provider: 'connect.providerImport',
      approve: 'connect.approveImport',
    })
  })

  it('test_with_both_switches_the_screen_says_read_add_and_import', () => {
    expect(consentAccess(true, true)).toEqual({
      heading: 'connect.canSee.titleWriteImport',
      line: 'connect.canSee.readAddAndImport',
      icon: 'pencil',
      provider: 'connect.providerWriteImport',
      approve: 'connect.approveWriteImport',
    })
  })

  it('test_the_import_switch_alone_never_changes_the_write_only_wording', () => {
    expect(consentAccess(true, false)).toEqual(consentAccess(true))
  })
})
