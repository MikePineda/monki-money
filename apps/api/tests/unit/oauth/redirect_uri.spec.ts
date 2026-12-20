import { test } from '@japa/runner'
import {
  clientTrust,
  redirectUriMatches,
  redirectUriProblem,
  withQuery,
} from '#domain/oauth/redirect_uri'

test.group('OAuth redirect URIs: registration', () => {
  test('test_https_on_any_host_is_accepted', ({ assert }) => {
    assert.isNull(redirectUriProblem('https://claude.ai/api/mcp/auth_callback'))
    assert.isNull(redirectUriProblem('https://app.example.com/callback?x=1'))
  })

  test('test_http_is_accepted_only_on_loopback', ({ assert }) => {
    assert.isNull(redirectUriProblem('http://127.0.0.1:33418/callback'))
    assert.isNull(redirectUriProblem('http://[::1]:8080/cb'))
    assert.isNull(redirectUriProblem('http://localhost/cb'))
    assert.equal(redirectUriProblem('http://example.com/cb'), 'insecure')
    assert.equal(redirectUriProblem('http://127.0.0.1.example.com/cb'), 'insecure')
  })

  test('test_fragments_userinfo_and_other_schemes_are_refused', ({ assert }) => {
    assert.equal(redirectUriProblem('https://example.com/cb#frag'), 'fragment')
    assert.equal(redirectUriProblem('https://user:pass@example.com/cb'), 'userinfo')
    assert.equal(redirectUriProblem('https://user@example.com/cb'), 'userinfo')
    assert.equal(redirectUriProblem('javascript:alert(1)'), 'scheme')
    assert.equal(redirectUriProblem('com.example.app:/callback'), 'scheme')
    assert.equal(redirectUriProblem('not a url'), 'invalid')
    assert.equal(redirectUriProblem(`https://example.com/${'a'.repeat(2100)}`), 'invalid')
  })
})

test.group('OAuth redirect URIs: matching at authorize', () => {
  test('test_https_uris_match_exactly', ({ assert }) => {
    const registered = ['https://claude.ai/api/mcp/auth_callback']
    assert.isTrue(redirectUriMatches(registered, 'https://claude.ai/api/mcp/auth_callback'))
    assert.isFalse(redirectUriMatches(registered, 'https://claude.ai/api/mcp/auth_callback/'))
    assert.isFalse(redirectUriMatches(registered, 'https://claude.ai/api/mcp/auth_callback?x=1'))
    assert.isFalse(redirectUriMatches(registered, 'https://CLAUDE.ai/api/mcp/auth_callback'))
    assert.isFalse(redirectUriMatches(registered, 'https://evil.example/api/mcp/auth_callback'))
  })

  test('test_loopback_uris_match_on_any_port', ({ assert }) => {
    const registered = ['http://127.0.0.1/callback', 'http://localhost:3000/cb']
    assert.isTrue(redirectUriMatches(registered, 'http://127.0.0.1:51234/callback'))
    assert.isTrue(redirectUriMatches(registered, 'http://127.0.0.1/callback'))
    assert.isTrue(redirectUriMatches(registered, 'http://localhost:9999/cb'))
    assert.isFalse(redirectUriMatches(registered, 'http://127.0.0.1:51234/other'))
    assert.isFalse(redirectUriMatches(registered, 'http://localhost:9999/callback'))
    assert.isFalse(redirectUriMatches(registered, 'https://127.0.0.1:51234/callback'))
  })

  test('test_a_presented_uri_with_a_fragment_or_userinfo_never_matches', ({ assert }) => {
    assert.isFalse(redirectUriMatches(['http://127.0.0.1/cb'], 'http://u:p@127.0.0.1:1234/cb'))
    assert.isFalse(redirectUriMatches(['https://example.com/cb'], 'https://example.com/cb#x'))
  })
})

test.group('OAuth redirect URIs: trust shown on the consent screen', () => {
  test('test_only_claudes_exact_callbacks_are_known', ({ assert }) => {
    assert.deepEqual(clientTrust('https://claude.ai/api/mcp/auth_callback', 'Anything'), {
      trust: 'known',
      host: 'claude.ai',
      displayName: 'Claude',
    })
    assert.deepEqual(clientTrust('https://claude.com/api/mcp/auth_callback', null), {
      trust: 'known',
      host: 'claude.com',
      displayName: 'Claude',
    })
  })

  test('test_any_other_address_on_claudes_hosts_is_unknown ({$self})')
    .with([
      'https://claude.ai/',
      'https://claude.ai/cb',
      'https://claude.ai/api/mcp/auth_callback/',
      'https://claude.ai/api/mcp/auth_callback?next=x',
      'https://claude.com/api/mcp/auth_callback2',
      'https://evil.claude.ai/api/mcp/auth_callback',
      'https://claude.ai.example.com/api/mcp/auth_callback',
    ])
    .run(({ assert }, uri) => {
      const { trust, displayName } = clientTrust(uri, 'Claude')
      assert.equal(trust, 'unknown')
      assert.notEqual(displayName, 'Claude')
    })

  test('test_an_unknown_host_is_shown_with_its_port', ({ assert }) => {
    assert.deepEqual(clientTrust('https://claude.ai:8443/api/mcp/auth_callback', 'Claude'), {
      trust: 'unknown',
      host: 'claude.ai:8443',
      displayName: 'claude.ai:8443',
    })
  })

  test('test_a_host_named_like_an_object_property_is_unknown ({$self})')
    .with(['constructor', '__proto__', 'tostring', 'hasownproperty'])
    .run(({ assert }, host) => {
      assert.deepEqual(clientTrust(`https://${host}/cb`, 'Claude'), {
        trust: 'unknown',
        host,
        displayName: host,
      })
    })

  test('test_loopback_is_a_program_on_this_device', ({ assert }) => {
    assert.deepEqual(clientTrust('http://127.0.0.1:4545/cb', 'Inspector'), {
      trust: 'local',
      host: '127.0.0.1',
      displayName: 'Inspector',
    })
    assert.equal(clientTrust('http://localhost/cb', null).displayName, 'localhost')
  })

  test('test_any_other_host_is_unknown_and_named_by_its_host_never_by_its_self_chosen_name', ({
    assert,
  }) => {
    assert.deepEqual(clientTrust('https://tools.example.com/cb', 'Claude'), {
      trust: 'unknown',
      host: 'tools.example.com',
      displayName: 'tools.example.com',
    })
    assert.equal(clientTrust('https://tools.example.com/cb', null).displayName, 'tools.example.com')
  })
})

test.group('OAuth redirect URIs: responses', () => {
  test('test_parameters_are_added_to_an_existing_query', ({ assert }) => {
    assert.equal(
      withQuery('https://example.com/cb?keep=1', { code: 'a b', state: undefined, iss: 'x' }),
      'https://example.com/cb?keep=1&code=a+b&iss=x'
    )
  })
})
