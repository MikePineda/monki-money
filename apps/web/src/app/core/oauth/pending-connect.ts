/**
 * A connector request (`/connect?request=`) that had to wait while the
 * person signed up, verified their email or created their household. The
 * opaque request id waits in sessionStorage (this tab only, gone when it
 * closes or on logout) and those screens come back to the consent screen
 * instead of their usual next step. Approving, cancelling or finding the
 * request gone forgets it.
 */
export const PENDING_CONNECT_KEY = 'mm:connect'

/** The consent screen's URL for a request id. */
export function connectUrl(requestId: string): string {
  return `/connect?request=${encodeURIComponent(requestId)}`
}

export function savePendingConnect(view: Window, requestId: string): void {
  try {
    view.sessionStorage.setItem(PENDING_CONNECT_KEY, requestId)
  } catch {
    // Storage blocked: the person can start again from the assistant.
  }
}

export function clearPendingConnect(view: Window): void {
  try {
    view.sessionStorage.removeItem(PENDING_CONNECT_KEY)
  } catch {
    // Nothing stored.
  }
}

/** Where to go next: back to a waiting connector request, else `fallback`. */
export function resumeConnectOr(view: Window, fallback: string): string {
  try {
    const requestId = view.sessionStorage.getItem(PENDING_CONNECT_KEY)
    return requestId ? connectUrl(requestId) : fallback
  } catch {
    return fallback
  }
}
