import type { ClientTrust } from '../../core/oauth/oauth.api'

/** A translatable line: a `connect` scope key and its parameters. */
export interface CopyLine {
  key: string
  params: Record<string, string>
}

/**
 * Who is asking, in words the consent screen can show. Trust comes from
 * the redirect host (never the name a client gives itself):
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
