import { test } from '@japa/runner'
import { redactSecrets } from '#services/logging/redact_secrets'

const ACCESS = 'mm_at_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde'
const REFRESH = 'mm_rt_ZYXWVUTSRQPONMLKJIHGFEDCBA9876543210_-zyxwv'
const CODE = 'mm_ac_code0123456789code0123456789code012345678'
const REQUEST = 'mm_rq_request0123456789request0123456789requ'

test.group('Log redaction of OAuth secrets', () => {
  test('test_prefixed_secrets_are_masked_inside_strings', ({ assert }) => {
    const line = `GET /api/oauth/token?code=${CODE}&x=1 Bearer ${ACCESS} ${REFRESH} /connect?request=${REQUEST}`
    const redacted = redactSecrets(line) as string
    for (const secret of [ACCESS, REFRESH, CODE, REQUEST]) assert.notInclude(redacted, secret)
    assert.include(redacted, 'mm_at_[redacted]')
    assert.include(redacted, 'code=mm_ac_[redacted]&x=1')
  })

  test('test_nested_objects_arrays_and_errors_are_masked', ({ assert }) => {
    const error = new Error(`Cannot POST /mcp?token=${ACCESS}`)
    const value = redactSecrets({
      url: `/api/oauth/authorize?request=${REQUEST}`,
      headers: { authorization: `Bearer ${ACCESS}` },
      list: [REFRESH, 3, null],
      err: error,
    }) as Record<string, any>

    const text = JSON.stringify(value) + value.err.message + value.err.stack
    for (const secret of [ACCESS, REFRESH, REQUEST]) assert.notInclude(text, secret)
    assert.instanceOf(value.err, Error)
    assert.equal(value.list[1], 3)
    // The original error is left untouched for the code that owns it.
    assert.include(error.message, ACCESS)
  })

  test('test_authorization_headers_are_masked_whatever_the_token', ({ assert }) => {
    const value = redactSecrets({ headers: { Authorization: 'Bearer opaque-token' } }) as any
    assert.equal(value.headers.Authorization, '[redacted]')
  })

  test('test_values_without_secrets_are_returned_as_they_are', ({ assert }) => {
    const value = { a: 'plain', n: 1 }
    assert.strictEqual(redactSecrets('plain'), 'plain')
    assert.deepEqual(redactSecrets(value), value)
  })
})
