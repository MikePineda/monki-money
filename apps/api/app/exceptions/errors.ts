import { Exception } from '@adonisjs/core/exceptions'

/**
 * Domain errors raised by services. None of them renders itself: the
 * global handler (app/exceptions/handler.ts) answers `{ message, code }`
 * with the message translated from `resources/lang/<locale>/errors.json`
 * (key = code). Services never see the HTTP context.
 */
function domainError(code: string, status: number, message: string) {
  return class extends Exception {
    static override status = status
    static override code = code
    static override message = message
  }
}

/** Sign-up attempted while REGISTRATION_OPEN=false. */
export const RegistrationClosed = domainError('E_REGISTRATION_CLOSED', 403, 'Sign-up is closed')

/** The user must verify their email before touching household resources. */
export const EmailNotVerified = domainError('E_EMAIL_NOT_VERIFIED', 403, 'Email not verified')

/** The user has no current household (or is no longer a member of it). */
export const NoHousehold = domainError('E_NO_HOUSEHOLD', 403, 'No household')

/** The household was suspended (billing, abuse): nothing is reachable. */
export const HouseholdSuspended = domainError('E_HOUSEHOLD_SUSPENDED', 403, 'Household suspended')

/** The household's plan does not allow another member. */
export const MemberLimitReached = domainError(
  'E_MEMBER_LIMIT_REACHED',
  402,
  'Plan member limit reached'
)

/** The household's plan does not allow another account. */
export const AccountLimitReached = domainError(
  'E_ACCOUNT_LIMIT_REACHED',
  402,
  'Plan account limit reached'
)

/** The household is scheduled for deletion; only restore is allowed. */
export const HouseholdPendingDeletion = domainError(
  'E_HOUSEHOLD_PENDING_DELETION',
  403,
  'Household pending deletion'
)

export const HouseholdNotPendingDeletion = domainError(
  'E_HOUSEHOLD_NOT_PENDING_DELETION',
  409,
  'Household is not pending deletion'
)

export const RestoreWindowExpired = domainError(
  'E_RESTORE_WINDOW_EXPIRED',
  410,
  'Restore window expired'
)

/** A signed/encrypted token (verify email, reset password) is invalid or expired. */
export const InvalidToken = domainError('E_INVALID_TOKEN', 400, 'Invalid or expired token')

/** The invitation expired or was already accepted. */
export const InvitationExpired = domainError('E_INVITATION_EXPIRED', 410, 'Invitation expired')

/** MVP rule: one user belongs to one household. */
export const AlreadyInHousehold = domainError(
  'E_ALREADY_IN_HOUSEHOLD',
  409,
  'User already belongs to a household'
)

/** Owners cannot leave their household: they transfer ownership first, or delete it. */
export const OwnerCannotLeave = domainError(
  'E_OWNER_CANNOT_LEAVE',
  422,
  'Owners cannot leave their household'
)
/** The account still has transactions. */
export const AccountInUse = domainError('E_ACCOUNT_IN_USE', 409, 'Account has transactions')

/** A goal that tracks an account saves through that account, not through contributions. */
export const GoalTracksAccount = domainError(
  'E_GOAL_TRACKS_ACCOUNT',
  409,
  'This goal tracks an account'
)

/** The category is referenced and no replacement was given. */
export const CategoryInUse = domainError('E_CATEGORY_IN_USE', 409, 'Category is in use')

/** The group still has categories. */
export const GroupNotEmpty = domainError('E_GROUP_NOT_EMPTY', 409, 'Group is not empty')

/** Transfer legs are edited (or deleted) through their transfer, never alone. */
export const TransferLegReadOnly = domainError(
  'E_TRANSFER_LEG',
  409,
  'Edit this movement from its transfer'
)

/**
 * The amount, kind, account, date and existence of a payslip's rows belong
 * to the payslip (gross - deductions = net): delete it and record it again.
 */
export const PayslipLineReadOnly = domainError(
  'E_PAYSLIP_LINE',
  409,
  'Edit this movement from its payslip'
)

/**
 * `PATCH /transactions/:id` with `splits` only splits a row that is not
 * split yet (a scanned receipt applied to it); changing existing lines is
 * `PUT /transactions/:id/splits`, so a partner's lines are never replaced
 * by a receipt offered before they split the row.
 */
export const AlreadySplit = domainError('E_ALREADY_SPLIT', 409, 'This movement is already split')

/**
 * A domain error that carries extra fields for the client (rendered next
 * to `message` and `code`, e.g. the account numbers to map). Only plain,
 * non-sensitive values go in `details`.
 */
function detailedError<Details extends Record<string, unknown>>(
  code: string,
  status: number,
  message: string
) {
  return class extends Exception {
    static override status = status
    static override code = code
    static override message = message

    constructor(readonly details: Details) {
      super()
    }
  }
}

/** The upload has `Account Number` values no account of the household carries. */
export const ImportUnknownAccounts = detailedError<{ accountNumbers: string[] }>(
  'E_IMPORT_UNKNOWN_ACCOUNTS',
  422,
  'Map these account numbers to an account first'
)

/** The account already has a batch waiting for review (confirm or cancel it first). */
export const ImportBatchOpen = detailedError<{ batchId: number; accountId: number }>(
  'E_IMPORT_BATCH_OPEN',
  409,
  'This account has an import waiting for review'
)

/** Confirm needs a decision on these rows (possible matches, unknown transfer accounts). */
export const ImportRowsUndecided = detailedError<{ rowIds: number[] }>(
  'E_IMPORT_ROWS_UNDECIDED',
  422,
  'Some rows still need a decision'
)

/**
 * Confirm meets a row whose match is no longer there to take: the transfer
 * leg it claims was moved by another import, edited or deleted. Names the
 * row (`row` is 1-based, as in the file); nothing of the batch is applied.
 */
export const ImportMatchUnavailable = detailedError<{
  rowId: number
  row: number
  date: string
  amountCents: number
}>('E_IMPORT_MATCH_UNAVAILABLE', 422, 'A row is linked to a movement that is no longer available')

/**
 * Confirm would file a transfer whose other side, as the bank showed it,
 * is already filed (or decided) another way: its money would count twice.
 * Names the refused row like `ImportMatchUnavailable` and the movement that
 * blocks it (`other*`). When that one is the partner's private transaction
 * only its account shows, the one this row names itself (`isPrivate`).
 */
export const ImportTransferClaimed = detailedError<{
  rowId: number
  row: number
  date: string
  amountCents: number
  otherAccountId: number
  otherAccount: string
  otherRow: number | null
  otherDate: string | null
  isPrivate: boolean
}>(
  'E_IMPORT_TRANSFER_CLAIMED',
  422,
  'The other side of this transfer is already filed as something else'
)

/** The batch (or row) was already confirmed or cancelled. */
export const ImportBatchClosed = domainError(
  'E_IMPORT_BATCH_CLOSED',
  409,
  'This import is already closed'
)

/** A classify run of the batch is still going (or crashed less than 10 minutes ago). */
export const ImportClassifyRunning = domainError(
  'E_IMPORT_CLASSIFY_RUNNING',
  409,
  'This import is already being classified'
)

/** The household's plan does not allow another import this month. */
export const ImportLimitReached = domainError(
  'E_IMPORT_LIMIT_REACHED',
  402,
  'Plan import limit reached'
)

/**
 * A private transaction of the partner: its amount counts in the household
 * totals but only its owner (the payer, or the creator of a joint one) may
 * see or change its details.
 */
export const PrivateTransaction = domainError(
  'E_TRANSACTION_PRIVATE',
  403,
  'This transaction is private'
)

/**
 * Monthly insights are written by a model: without a live one (no
 * LLM_API_KEY) the API answers 503 instead of ever serving fake content.
 */
export const InsightsUnavailable = domainError(
  'E_INSIGHTS_UNAVAILABLE',
  503,
  'Monthly summaries are not available'
)

/**
 * Object storage (R2/S3) is not configured (`DRIVE_DISK` is not `s3`) or
 * did not answer: direct uploads and receipt scans cannot run right now.
 */
export const StorageUnavailable = domainError(
  'E_STORAGE_UNAVAILABLE',
  503,
  'File storage is unavailable'
)

/**
 * An uploaded object that is not there for this household: another
 * household's key, a malformed one, or one already gone. Same answer as
 * any other missing row (404, never 403).
 */
export const UploadNotFound = domainError('E_ROW_NOT_FOUND', 404, 'Not found')

/**
 * A tag no transaction of the household carries (or only the partner's
 * private ones, whose tags the reader cannot see): 404 like any missing row.
 */
export const TagNotFound = domainError('E_ROW_NOT_FOUND', 404, 'Not found')

/**
 * A push subscription endpoint the current person did not register in this
 * household: a partner's device, another household's, or none at all. Same
 * answer as any other missing row (404, never 403).
 */
export const PushSubscriptionNotFound = domainError('E_ROW_NOT_FOUND', 404, 'Not found')

/**
 * A user who is not a member of the current household (another
 * household's, or nobody's): 404 like any missing row, never 403.
 */
export const MemberNotFound = domainError('E_ROW_NOT_FOUND', 404, 'Not found')

/**
 * `GET /api/oauth/authorize` with a missing or unknown `client_id`. Never
 * redirects (the redirect URI cannot be trusted): the browser gets a 400.
 */
export const OAuthInvalidClient = domainError('E_OAUTH_INVALID_CLIENT', 400, 'Unknown OAuth client')

/** `GET /api/oauth/authorize` with a redirect URI the client did not register: 400, no redirect. */
export const OAuthInvalidRedirectUri = domainError(
  'E_OAUTH_INVALID_REDIRECT_URI',
  400,
  'Redirect URI not registered for this client'
)

/**
 * A malformed `GET /api/oauth/authorize` of a client nobody can vouch for:
 * 400 here, because anyone can register a client and the usual error
 * redirect would send the browser from our domain to wherever they chose.
 */
export const OAuthInvalidRequest = domainError(
  'E_OAUTH_INVALID_REQUEST',
  400,
  'Invalid authorization request'
)

/**
 * A consent request that does not exist, expired or was already decided.
 * One 404 for every miss, so the answer never tells them apart.
 */
export const OAuthRequestNotFound = domainError(
  'E_OAUTH_REQUEST_NOT_FOUND',
  404,
  'Connection request not found'
)

/** Someone else's connection (partner included), a revoked one or a missing id. */
export const OAuthConnectionNotFound = domainError(
  'E_OAUTH_CONNECTION_NOT_FOUND',
  404,
  'Connection not found'
)

/** `/mcp` called from a web page of another origin (DNS rebinding, cross-site). */
export const ForbiddenOrigin = domainError('E_FORBIDDEN_ORIGIN', 403, 'Origin not allowed')
