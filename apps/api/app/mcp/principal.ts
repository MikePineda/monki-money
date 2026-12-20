import type Household from '#models/household'
import type HouseholdMember from '#models/household_member'
import type User from '#models/user'

/**
 * Who is calling /mcp, resolved again on every request from a verified
 * Bearer access token (the door, `app/mcp/http`). Tools read only through
 * this principal: the same user, household and membership the API's
 * household middleware would put on `ctx`.
 */
export interface McpPrincipal {
  user: User
  household: Household
  membership: HouseholdMember
  /** Scopes granted to the token. Only `read` exists in phase 1. */
  scopes: readonly string[]
  /** The OAuth grant behind the token (for logs, never shown to the model). */
  grantId: number
}

/** Scopes the authorization server knows. `write` is reserved for phase 2. */
export const MCP_SCOPES = ['read'] as const
export type McpScope = (typeof MCP_SCOPES)[number]
