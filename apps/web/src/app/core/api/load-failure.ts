import { toApiError } from './http-errors'

/**
 * Why a screen's data did not load, as its error state tells it:
 * - `offline`: the request never reached the API ("Check your connection");
 * - `server`: the API answered with a failure, a 5xx above all ("Something
 *   went wrong on our side", global `errors.server`).
 * A 5xx is never shown as a connection problem: the person cannot fix it.
 */
export type LoadFailure = 'offline' | 'server'

export function loadFailureOf(error: unknown): LoadFailure {
  return toApiError(error).kind === 'offline' ? 'offline' : 'server'
}

/** The error state's icon: no connection, or something broken on the server. */
export function loadFailureIcon(failure: LoadFailure): 'wifi-off' | 'triangle-alert' {
  return failure === 'offline' ? 'wifi-off' : 'triangle-alert'
}

/**
 * Eme on a full-screen error state that already shows it (DESIGN.md, Mascot:
 * Eme): `sleeping` for the offline state, `oops` for a server error.
 */
export function loadFailureMascot(failure: LoadFailure): 'sleeping' | 'oops' {
  return failure === 'offline' ? 'sleeping' : 'oops'
}
