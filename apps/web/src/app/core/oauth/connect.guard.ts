import { inject } from '@angular/core'
import type { CanActivateFn } from '@angular/router'
import { authGuard } from '../auth/guards'
import { SessionStore } from '../auth/session.store'
import { WINDOW } from '../platform/window.token'
import { savePendingConnect } from './pending-connect'

/**
 * The consent screen (`/connect?request=`) needs a session. A guest goes
 * through the login like any deep link (`returnUrl` keeps the request id);
 * the id also waits in this tab, so creating an account instead (sign-up,
 * then email verification) comes back here as well.
 */
export const connectGuard: CanActivateFn = (route, state) => {
  const requestId = route.queryParamMap.get('request')
  if (requestId && !inject(SessionStore).isAuthenticated()) {
    savePendingConnect(inject(WINDOW), requestId)
  }
  return authGuard(route, state)
}
