import { test } from '@japa/runner'
import { createHash } from 'node:crypto'
import { isCodeChallenge, isCodeVerifier, pkceS256Matches } from '#domain/oauth/pkce'
import { hashSecret, newSecret, SECRET_PREFIXES } from '#domain/oauth/secrets'
import { sameResource } from '#domain/oauth/resource'

const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

test.group('OAuth secrets', () => {
  test('test_every_kind_of_secret_has_its_own_recognisable_prefix', ({ assert }) => {
    const prefixes = Object.values(SECRET_PREFIXES)
    assert.lengthOf(new Set(prefixes), prefixes.length)
    const access = newSecret('access')
    assert.match(access, /^mm_at_[\w-]{43}$/)
    assert.match(newSecret('refresh'), /^mm_rt_[\w-]{43}$/)
    assert.match(newSecret('code'), /^mm_ac_[\w-]{43}$/)
    assert.match(newSecret('request'), /^mm_rq_[\w-]{43}$/)
    assert.notEqual(newSecret('access'), access)
  })

  test('test_secrets_are_stored_as_their_sha256', ({ assert }) => {
    assert.equal(hashSecret('mm_at_x'), createHash('sha256').update('mm_at_x').digest('hex'))
    assert.lengthOf(hashSecret('anything'), 64)
  })
})

test.group('PKCE S256', () => {
  test('test_the_verifier_must_hash_to_the_challenge', ({ assert }) => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    assert.isTrue(pkceS256Matches(verifier, challengeOf(verifier)))
    assert.isFalse(pkceS256Matches(`${verifier}x`, challengeOf(verifier)))
    // A "plain" client sends the verifier as the challenge: never accepted.
    assert.isFalse(pkceS256Matches(verifier, verifier))
  })

  test('test_challenge_and_verifier_shapes_follow_rfc_7636', ({ assert }) => {
    assert.isTrue(isCodeChallenge(challengeOf('x'.repeat(43))))
    assert.isFalse(isCodeChallenge('short'))
    assert.isFalse(isCodeChallenge('a'.repeat(129)))
    assert.isTrue(isCodeVerifier('a'.repeat(43)))
    assert.isTrue(isCodeVerifier('A-._~'.repeat(20)))
    assert.isFalse(isCodeVerifier('a'.repeat(42)))
    assert.isFalse(isCodeVerifier('a'.repeat(129)))
    assert.isFalse(isCodeVerifier(`${'a'.repeat(43)}/`))
  })
})

test.group('RFC 8707 resource', () => {
  test('test_the_resource_must_be_the_mcp_url_give_or_take_one_trailing_slash', ({ assert }) => {
    const mcp = 'https://app.example.com/mcp'
    assert.isTrue(sameResource('https://app.example.com/mcp', mcp))
    assert.isTrue(sameResource('https://app.example.com/mcp/', mcp))
    assert.isFalse(sameResource('https://app.example.com/mcp//', mcp))
    assert.isFalse(sameResource('https://app.example.com/', mcp))
    assert.isFalse(sameResource('https://other.example.com/mcp', mcp))
    assert.isFalse(sameResource('https://app.example.com/mcp?x=1', mcp))
    assert.isFalse(sameResource('https://app.example.com/mcp#x', mcp))
  })
})
