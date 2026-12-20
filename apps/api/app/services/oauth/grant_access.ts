import User from '#models/user'
import type OauthGrant from '#models/oauth_grant'
import { MCP_SCOPES, type McpPrincipal } from '#mcp/principal'
import GrantService from '#services/oauth/grant_service'
import { resolveHouseholdContext } from '#services/households/household_context'

/**
 * Why a grant does not open anything right now. `revoked` reasons end the
 * grant for good (the person logged out everywhere, changed or reset their
 * password, or is no longer in that household); the others are states the
 * person can fix (verify the email, restore the household), so the grant
 * survives them.
 */
export class GrantAccessDenied extends Error {
  constructor(
    readonly reason: string,
    readonly revoked: boolean
  ) {
    super(`Access denied: ${reason}`)
  }
}

/** The grant's scopes the server knows, in MCP_SCOPES order (never more than the row holds). */
export function knownScopes(scopes: readonly string[]): string[] {
  return MCP_SCOPES.filter((scope) => scopes.includes(scope))
}

/**
 * Resolves who a grant acts for, again on every use (token refresh and
 * every /mcp call): the user still exists, has the `session_version` the
 * grant was approved with, is still in the grant's household as their
 * current one, has a verified email, and that household is active
 * (`resolveHouseholdContext`, the same rules as the cookie API's household
 * middleware). The principal's scopes are the grant row's, as passed in:
 * callers hand over a row they just read, so a switch in Settings applies
 * to the next call. Throws GrantAccessDenied; a session or household change
 * also revokes the grant.
 */
export async function resolveGrantPrincipal(grant: OauthGrant): Promise<McpPrincipal> {
  if (grant.revokedAt) throw new GrantAccessDenied('grant_revoked', true)

  const user = await User.find(grant.userId)
  if (!user) throw new GrantAccessDenied('user_deleted', true)

  if (user.sessionVersion !== grant.sessionVersion) {
    await GrantService.revoke(grant.id)
    throw new GrantAccessDenied('session_revoked', true)
  }
  if (user.currentHouseholdId !== grant.householdId) {
    await GrantService.revoke(grant.id)
    throw new GrantAccessDenied('household_changed', true)
  }
  if (!user.isEmailVerified) throw new GrantAccessDenied('E_EMAIL_NOT_VERIFIED', false)

  try {
    const { household, membership } = await resolveHouseholdContext(user)
    return { user, household, membership, scopes: knownScopes(grant.scopes), grantId: grant.id }
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code.startsWith('E_')) {
      throw new GrantAccessDenied(code, false)
    }
    throw error
  }
}
