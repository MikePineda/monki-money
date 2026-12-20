import { SECRET_PREFIXES } from '#domain/oauth/secrets'

/**
 * Keeps OAuth secrets (access and refresh tokens, codes, request ids) out of
 * the logs. Wired into the pino logger (config/logger.ts `hooks.logMethod`),
 * so it applies to every log call: messages, merged objects, nested values
 * and errors (their message and stack, which may quote a URL). The values
 * are recognised by their prefixes (app/domain/oauth/secrets.ts);
 * `authorization` headers are masked whatever they carry.
 */

const PREFIXES = Object.values(SECRET_PREFIXES).join('|')
const SECRET = new RegExp(`(${PREFIXES})[A-Za-z0-9_-]+`, 'g')
const MAX_DEPTH = 8

function redactString(value: string): string {
  return value.replace(SECRET, '$1[redacted]')
}

function redactError(error: Error, depth: number): Error {
  const copy = Object.create(Object.getPrototypeOf(error)) as Error
  for (const key of Object.getOwnPropertyNames(error)) {
    ;(copy as unknown as Record<string, unknown>)[key] = redact(
      (error as unknown as Record<string, unknown>)[key],
      depth + 1
    )
  }
  return copy
}

function redact(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return redactString(value)
  if (value === null || typeof value !== 'object' || depth > MAX_DEPTH) return value
  if (value instanceof Error) return redactError(value, depth)
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1))
  if (Object.getPrototypeOf(value) !== Object.prototype) return value

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key.toLowerCase() === 'authorization' ? '[redacted]' : redact(item, depth + 1),
    ])
  )
}

/** A copy of `value` without OAuth secrets (the same value when there are none). */
export function redactSecrets(value: unknown): unknown {
  if (typeof value === 'string') return redactString(value)
  if (value === null || typeof value !== 'object') return value
  return redact(value, 0)
}

/**
 * pino `hooks.logMethod`: redacts every argument before pino formats it.
 * Typed loosely on purpose (pino's own signature is generic).
 */
export function redactLogArguments(
  this: unknown,
  args: unknown[],
  method: (...args: unknown[]) => void
) {
  return method.apply(this, args.map(redactSecrets))
}
