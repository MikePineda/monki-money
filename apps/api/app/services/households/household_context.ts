import type User from '#models/user'
import type Household from '#models/household'
import HouseholdMember from '#models/household_member'
import { HouseholdPendingDeletion, HouseholdSuspended, NoHousehold } from '#exceptions/errors'

export interface HouseholdContext {
  household: Household
  membership: HouseholdMember
}

export interface HouseholdContextOptions {
  /** Let a household scheduled for deletion through (restore, leave). */
  allowPendingDeletion?: boolean
}

/**
 * The one set of rules that decides which household a person is acting in,
 * shared by household_context_middleware (the cookie API) and the MCP door
 * (app/mcp/http): the membership of the user's current household, which
 * must be neither suspended nor scheduled for deletion.
 *
 * Throws NoHousehold (no current household, or no longer a member of it),
 * HouseholdSuspended or HouseholdPendingDeletion (403 each).
 */
export async function resolveHouseholdContext(
  user: User,
  options: HouseholdContextOptions = {}
): Promise<HouseholdContext> {
  if (!user.currentHouseholdId) throw new NoHousehold()

  const membership = await HouseholdMember.query()
    .where('household_id', user.currentHouseholdId)
    .where('user_id', user.id)
    .preload('household')
    .first()
  if (!membership) throw new NoHousehold()

  const { status } = membership.household
  if (status === 'suspended') throw new HouseholdSuspended()
  if (status === 'pending_deletion' && !options.allowPendingDeletion) {
    throw new HouseholdPendingDeletion()
  }

  return { household: membership.household, membership }
}
