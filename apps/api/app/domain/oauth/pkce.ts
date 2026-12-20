import { createHash, timingSafeEqual } from 'node:crypto'

/** RFC 7636 §4.1: 43 to 128 unreserved characters. */
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/

/** An S256 challenge is base64url of a SHA-256: 43 characters (any 43-128 accepted). */
const CHALLENGE = /^[A-Za-z0-9\-._~]{43,128}$/

export function isCodeVerifier(value: unknown): value is string {
  return typeof value === 'string' && VERIFIER.test(value)
}

export function isCodeChallenge(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE.test(value)
}

/** Whether BASE64URL(SHA256(verifier)) equals the challenge (constant time). */
export function pkceS256Matches(verifier: string, challenge: string): boolean {
  const expected = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const given = Buffer.from(challenge)
  return expected.length === given.length && timingSafeEqual(expected, given)
}
