import type { ClientTrust } from '../../core/oauth/oauth.api'

/** A translatable line: a `connect` scope key and its parameters. */
export interface CopyLine {
  key: string
  params: Record<string, string>
}

/**
 * Who is asking, in words the consent screen can show. Trust comes from
 * the redirect URI (never the name a client gives itself):
 * - known: the assistant by name ("Claude wants to read…");
 * - local: a program on this device;
 * - unknown: the app cannot confirm who it is, and says where the answer
 *   goes instead of repeating a name anyone could pick (`caution`).
 * Scoped keys, declared for transloco-keys-manager:
 * t(connect.who.known, connect.who.local, connect.who.unknown)
 */
export function whoIsAsking(request: {
  trust: ClientTrust
  displayName: string
  redirectHost: string
}): CopyLine & { caution: boolean } {
  switch (request.trust) {
    case 'known':
      return { key: 'connect.who.known', params: { name: request.displayName }, caution: false }
    case 'local':
      return { key: 'connect.who.local', params: {}, caution: false }
    default:
      return { key: 'connect.who.unknown', params: { host: request.redirectHost }, caution: true }
  }
}

/** The consent screen's wording that follows the "add and categorise" switch. */
export interface ConsentAccess {
  /** The last "it will be able to" line: read only, or read and add. */
  line: string
  /** The approve button: what the tap allows, exactly. */
  approve: string
}

/**
 * The lines that change with the switch, so each one stays true: off, the
 * assistant can only read; on, it can also add and categorise but never
 * delete or move money.
 * Scoped keys, declared for transloco-keys-manager:
 * t(connect.canSee.readOnly, connect.canSee.readAndAdd)
 * t(connect.approve, connect.approveWrite)
 */
export function consentAccess(write: boolean): ConsentAccess {
  return write
    ? { line: 'connect.canSee.readAndAdd', approve: 'connect.approveWrite' }
    : { line: 'connect.canSee.readOnly', approve: 'connect.approve' }
}
