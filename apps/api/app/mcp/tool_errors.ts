import { ValidationError } from '@vinejs/vine'
import { Exception } from '@adonisjs/core/exceptions'
import i18nManager from '@adonisjs/i18n/services/main'
import { FieldError } from '#exceptions/field_error'
import { isUnstorableText } from '#exceptions/unstorable_text'

export type ToolErrorCode =
  | 'not_found'
  | 'invalid_input'
  | 'busy'
  | 'write_not_allowed'
  | 'import_not_allowed'
  | 'stale_state'
  | 'write_rate_limited'
  | 'internal'

/** The one answer for an id that is missing or belongs to another household. */
export const NOT_FOUND_MESSAGE = 'Not found: nothing with that id or name in this household.'

/** A write tool called through a connection the person left read-only. */
export const WRITE_NOT_ALLOWED_MESSAGE =
  'This connection can only read. To let it add and categorise, switch on "It can also add and categorise" in monkimoney, Settings > Connections.'

/** An import tool called through a connection the person did not let import. */
export const IMPORT_NOT_ALLOWED_MESSAGE =
  'This connection cannot import bank files. To let it upload, answer and confirm imports, switch on "It can also import bank files and confirm them" in monkimoney, Settings > Connections.'

/** The batch changed since the preview the confirm was asked with. */
export const STALE_STATE_MESSAGE =
  'Not confirmed: this import changed since the preview (someone answered, reset or confirmed rows). Nothing was written. Call preview_import_confirmation again, show the person the new preview and ask again.'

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

  static importNotAllowed() {
    return new ToolError('import_not_allowed', IMPORT_NOT_ALLOWED_MESSAGE)
  }

  static staleState() {
    return new ToolError('stale_state', STALE_STATE_MESSAGE)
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
 * byte) is invalid input; a domain refusal of the API (a 4xx with an `E_`
 * code: a closed import, rows still undecided, a bad bank file) answers
 * the message the app shows for it, in English; anything else is
 * `internal`.
 */
export function toToolError(error: unknown): ToolError {
  if (error instanceof ToolError) return error
  if (error instanceof FieldError) {
    const field = error.path === null ? error.field : `${error.path}.${error.field}`
    return error.rule === 'database.exists'
      ? ToolError.notFound()
      : new ToolError('invalid_input', `Invalid input: ${field} (${error.rule}).`)
  }
  if (error instanceof ValidationError) {
    const messages = (error.messages as Array<{ message: string }>).map((item) => item.message)
    return new ToolError('invalid_input', `Invalid input: ${messages.join('; ')}.`)
  }
  if (isRowNotFound(error)) return ToolError.notFound()
  if (isUnstorableText(error)) {
    return new ToolError('invalid_input', 'Invalid input: text with characters it cannot have.')
  }
  const refusal = domainRefusal(error)
  if (refusal) return refusal
  return new ToolError('internal', INTERNAL_MESSAGE)
}

/**
 * A service's domain error (`#exceptions/errors`, `#importers/errors`) as
 * the model reads it: the app's own message for its code (English
 * catalogue, with the error's details), plus the row ids a refusal names.
 * A 404 (or a partner's private row) is `not_found`; a 5xx or an error without a code is not a refusal.
 */
function domainRefusal(error: unknown): ToolError | null {
  if (!(error instanceof Exception)) return null
  const code = error.code
  if (typeof code !== 'string' || !code.startsWith('E_')) return null
  // A partner's private row answers like a missing one (the tools' rule).
  if (error.status === 404 || code === 'E_TRANSACTION_PRIVATE') return ToolError.notFound()
  if (error.status < 400 || error.status >= 500) return null

  const details = (error as { details?: Record<string, unknown> }).details ?? {}
  const i18n = i18nManager.locale('en')
  const key = `errors.${code}`
  const text = i18n.hasMessage(key) ? i18n.t(key, details) : error.message
  const { rowIds: ids, rowId: id } = details
  const rowIds = Array.isArray(ids) ? ` Row ids: ${ids.join(', ')}.` : ''
  const rowId = typeof id === 'number' ? ` Row id: ${id}.` : ''
  return new ToolError('invalid_input', `${text.replace(/\.$/, '')}.${rowIds}${rowId}`)
}

function isRowNotFound(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code: unknown }).code === 'E_ROW_NOT_FOUND'
  )
}
