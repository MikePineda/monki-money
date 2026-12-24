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
 * - known: the assistant by name ("Claude wants to read…", "…to read
 *   and edit…", "…and import bank files", following the two switches);
 * - local: a program on this device, worded the same way;
 * - unknown: the app cannot confirm who it is, and says where the answer
 *   goes instead of repeating a name anyone could pick (`caution`). It
 *   names no access, so it reads the same either way.
 * Scoped keys, declared for transloco-keys-manager:
 * t(connect.who.known, connect.who.local, connect.who.unknown)
 * t(connect.who.knownWrite, connect.who.localWrite)
 * t(connect.who.knownImport, connect.who.localImport)
 * t(connect.who.knownWriteImport, connect.who.localWriteImport)
 */
export function whoIsAsking(
  request: {
    trust: ClientTrust
    displayName: string
    redirectHost: string
  },
  write = false,
  imports = false
): CopyLine & { caution: boolean } {
  const suffix = scopeSuffix(write, imports)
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

/** The key suffix for a pair of switches: '', 'Write', 'Import' or 'WriteImport'. */
function scopeSuffix(write: boolean, imports: boolean): string {
  return `${write ? 'Write' : ''}${imports ? 'Import' : ''}`
}

/** The consent screen's wording that follows the two switches. */
export interface ConsentAccess {
  /** The heading over what it will be able to do: see, plus add and edit and/or import. */
  heading: string
  /** The last "it will be able to" line: read only, or what else and what never. */
  line: string
  /** That line's icon: a lock while it can only read, a pencil once it can add, else a file going up. */
  icon: IconName
  /** Where what it reads (adds, imports) goes. */
  provider: string
  /** The approve button: what the tap allows, exactly. */
  approve: string
}

/** The "it will be able to" line per suffix (the older keys keep their names). */
const ACCESS_LINES: Record<string, string> = {
  '': 'connect.canSee.readOnly',
  'Write': 'connect.canSee.readAndAdd',
  'Import': 'connect.canSee.readAndImport',
  'WriteImport': 'connect.canSee.readAddAndImport',
}

/**
 * The lines that change with the switches, so each one stays true for every
 * combination: both off, the assistant can only read; "add and edit" on, it
 * can also add and edit but never delete anything; "import bank files" on,
 * it can also run an import but never delete, discard or undo one; both on,
 * all of it.
 * Scoped keys, declared for transloco-keys-manager:
 * t(connect.canSee.title, connect.canSee.titleWrite)
 * t(connect.canSee.titleImport, connect.canSee.titleWriteImport)
 * t(connect.canSee.readOnly, connect.canSee.readAndAdd)
 * t(connect.canSee.readAndImport, connect.canSee.readAddAndImport)
 * t(connect.provider, connect.providerWrite)
 * t(connect.providerImport, connect.providerWriteImport)
 * t(connect.approve, connect.approveWrite)
 * t(connect.approveImport, connect.approveWriteImport)
 */
export function consentAccess(write: boolean, imports = false): ConsentAccess {
  const suffix = scopeSuffix(write, imports)
  return {
    heading: `connect.canSee.title${suffix}`,
    line: ACCESS_LINES[suffix] ?? 'connect.canSee.readOnly',
    icon: write ? 'pencil' : imports ? 'file-up' : 'lock',
    provider: `connect.provider${suffix}`,
    approve: `connect.approve${suffix}`,
  }
}
