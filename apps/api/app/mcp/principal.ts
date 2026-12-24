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
  /**
   * The grant's scopes as they are now (read from its row on every call,
   * never the token's copy): `read`, plus `write` and/or `import` when the
   * person switched them on, in MCP_SCOPES order.
   */
  scopes: readonly string[]
  /** The OAuth grant behind the token (for logs, never shown to the model). */
  grantId: number
}

/**
 * Scopes a grant can hold. `write` (add and categorise) and `import` (run a
 * bank import) are switched on by the person, each on its own, never asked
 * for by a client.
 */
export const MCP_SCOPES = ['read', 'write', 'import'] as const
export type McpScope = (typeof MCP_SCOPES)[number]
