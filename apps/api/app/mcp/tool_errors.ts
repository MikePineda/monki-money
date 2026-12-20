import { ValidationError } from '@vinejs/vine'
import { FieldError } from '#exceptions/field_error'
import { isUnstorableText } from '#exceptions/unstorable_text'

export type ToolErrorCode =
  'not_found' | 'invalid_input' | 'busy' | 'write_not_allowed' | 'write_rate_limited' | 'internal'

/** The one answer for an id that is missing or belongs to another household. */
export const NOT_FOUND_MESSAGE = 'Not found: nothing with that id or name in this household.'

/** A write tool called through a connection the person left read-only. */
export const WRITE_NOT_ALLOWED_MESSAGE =
  'This connection can only read. To let it add and categorise, switch on "It can also add and categorise" in monkimoney, Settings > Connections.'

const INTERNAL_MESSAGE = 'monkimoney could not answer this right now. Try again later.'

/**
 * A failure the model may read: a short code and a plain message, never an
 * internal detail (SQL, stack, class names). The real error is logged.
 */
export class ToolError extends Error {
  constructor(
    public code: ToolErrorCode,
    message: string
  ) {
    super(message)
  }

  static notFound() {
    return new ToolError('not_found', NOT_FOUND_MESSAGE)
  }

  static busy() {
    return new ToolError('busy', 'Too many calls at once. Wait for the others, then try again.')
  }

  static writeNotAllowed() {
    return new ToolError('write_not_allowed', WRITE_NOT_ALLOWED_MESSAGE)
  }

  /** The grant's write cap is spent; it frees up in `seconds`. */
  static writeRateLimited(seconds: number) {
    const minutes = Math.max(1, Math.ceil(seconds / 60))
    return new ToolError(
      'write_rate_limited',
      `Too many changes in the last hour. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
    )
  }
}

/**
 * Maps whatever a service threw to what the model reads: a row of another
 * household and a missing row answer the same `not_found` (the API's 404
 * rule), a member id outside the household too; a rule of the API's
 * validators answers its own message, text the database cannot hold (a NUL
 * byte) is invalid input; anything else is `internal`.
 */
export function toToolError(error: unknown): ToolError {
  if (error instanceof ToolError) return error
  if (error instanceof FieldError) {
    return error.rule === 'database.exists'
      ? ToolError.notFound()
      : new ToolError('invalid_input', `Invalid input: ${error.field} (${error.rule}).`)
  }
  if (error instanceof ValidationError) {
    const messages = (error.messages as Array<{ message: string }>).map((item) => item.message)
    return new ToolError('invalid_input', `Invalid input: ${messages.join('; ')}.`)
  }
  if (isRowNotFound(error)) return ToolError.notFound()
  if (isUnstorableText(error)) {
    return new ToolError('invalid_input', 'Invalid input: text with characters it cannot have.')
  }
  return new ToolError('internal', INTERNAL_MESSAGE)
}

function isRowNotFound(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code: unknown }).code === 'E_ROW_NOT_FOUND'
  )
}
