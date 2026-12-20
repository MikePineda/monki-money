import type { ClientTrust } from '../../core/oauth/oauth.api'
import type { IconName } from '../../shared/icons/icon-names'

/** A translatable line: a `connect` scope key and its parameters. */
export interface CopyLine {
  key: string
  params: Record<string, string>
}

/**
 * Who is asking, in words the consent screen can show. Trust comes from
 * the redirect URI (never the name a client gives itself):
 * - known: the assistant by name ("Claude wants to read…", or "…to read
 *   and add to…" while the add-and-categorise switch is on);
 * - local: a program on this device, worded the same way;
 * - unknown: the app cannot confirm who it is, and says where the answer
 *   goes instead of repeating a name anyone could pick (`caution`). It
 *   names no access, so it reads the same either way.
 * Scoped keys, declared for transloco-keys-manager:
 * t(connect.who.known, connect.who.local, connect.who.unknown)
 * t(connect.who.knownWrite, connect.who.localWrite)
 */
export function whoIsAsking(
  request: {
    trust: ClientTrust
    displayName: string
    redirectHost: string
  },
  write = false
): CopyLine & { caution: boolean } {
  const suffix = write ? 'Write' : ''
  switch (request.trust) {
    case 'known':
      return {
        key: `connect.who.known${suffix}`,
        params: { name: request.displayName },
        caution: false,
      }
    case 'local':
      return { key: `connect.who.local${suffix}`, params: {}, caution: false }
    default:
      return { key: 'connect.who.unknown', params: { host: request.redirectHost }, caution: true }
  }
}

/** The consent screen's wording that follows the "add and categorise" switch. */
export interface ConsentAccess {
  /** The heading over what it will be able to do: see, or see and add. */
  heading: string
  /** The last "it will be able to" line: read only, or read and add. */
  line: string
  /** That line's icon: a lock while it can only read, a pencil once it can add. */
  icon: IconName
  /** Where what it reads (and adds) goes. */
  provider: string
  /** The approve button: what the tap allows, exactly. */
  approve: string
}

/**
 * The lines that change with the switch, so each one stays true: off, the
 * assistant can only read; on, it can also add and categorise but never
 * delete or move money.
 * Scoped keys, declared for transloco-keys-manager:
 * t(connect.canSee.title, connect.canSee.titleWrite)
 * t(connect.canSee.readOnly, connect.canSee.readAndAdd)
 * t(connect.provider, connect.providerWrite)
 * t(connect.approve, connect.approveWrite)
 */
export function consentAccess(write: boolean): ConsentAccess {
  return write
    ? {
        heading: 'connect.canSee.titleWrite',
        line: 'connect.canSee.readAndAdd',
        icon: 'pencil',
        provider: 'connect.providerWrite',
        approve: 'connect.approveWrite',
      }
    : {
        heading: 'connect.canSee.title',
        line: 'connect.canSee.readOnly',
        icon: 'lock',
        provider: 'connect.provider',
        approve: 'connect.approve',
      }
}
