import type { Routes } from '@angular/router'
import { isDevMode } from '@angular/core'
import {
  authGuard,
  flagGuard,
  guestGuard,
  householdGuard,
  noHouseholdGuard,
  onboardedGuard,
  onboardingPendingGuard,
  pendingDeletionGuard,
  registrationOpenGuard,
  verifiedGuard,
} from './core/auth/guards'
import { KIT_ROUTES } from './kit/kit.routes'
import { connectGuard } from './core/oauth/connect.guard'

/** Signed in, email confirmed, in an active household that finished onboarding. */
const inTheApp = [authGuard, verifiedGuard, householdGuard, onboardedGuard]

/**
 * Top-level routes.
 * - The shell (tab bar) wraps the main tabs and settings. It comes first so
 *   `/` redirects to `/month` (an empty-path layout with children would
 *   otherwise match `/` with an empty outlet).
 * - Onboarding, quick add, the bank import and the receipt scanner are full
 *   screen.
 * - The auth layout frames everything outside the app proper: login,
 *   sign-up, verification, password reset, invitations, "create your
 *   household" (signed in without one), "scheduled for deletion", the
 *   connector consent screen (`/connect`) and the legal texts.
 * `/__kit` is the ui-kit gallery, development builds only.
 */
export const routes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./layouts/app-shell/app-shell.component').then((m) => m.AppShellComponent),
    canActivate: inTheApp,
    // Re-check the session on every move between tabs: a session that ended
    // while a request was in flight must not leave the next tab half-loaded.
    runGuardsAndResolvers: 'always',
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'month' },
      { path: 'month', loadChildren: () => import('./features/month/month.routes') },
      {
        path: 'transactions',
        loadComponent: () => import('./features/transactions/feature/list.page'),
        // The transaction sheet opens over the list, which keeps its state.
        children: [
          {
            path: ':id',
            loadComponent: () => import('./features/transactions/feature/transaction.route'),
          },
        ],
      },
      {
        path: 'categories',
        loadComponent: () => import('./features/categories/feature/categories.page'),
      },
      {
        path: 'recurring',
        loadComponent: () => import('./features/recurring/feature/recurring.page'),
      },
      // One lazy entry per feature with several screens keeps the initial bundle small.
      { path: 'goals', loadChildren: () => import('./features/goals/goals.routes') },
      { path: 'tags', loadChildren: () => import('./features/tags/tags.routes') },
      { path: 'merchants', loadChildren: () => import('./features/merchants/merchants.routes') },
      {
        path: 'settings',
        loadComponent: () => import('./features/settings/feature/settings.page'),
      },
      {
        path: 'settings/password',
        loadComponent: () => import('./features/settings/feature/password.page'),
      },
      {
        // The accounts list and each account's payslips.
        path: 'settings/accounts',
        loadChildren: () => import('./routes/accounts.routes'),
      },
      {
        path: 'settings/rules',
        loadComponent: () => import('./features/rules/feature/rules.page'),
      },
      {
        path: 'upgrade',
        canActivate: [flagGuard('billing')],
        loadComponent: () => import('./features/settings/feature/upgrade.page'),
      },
      { path: 'more', redirectTo: 'settings' },
    ],
  },
  {
    path: 'onboarding',
    canActivate: [authGuard, verifiedGuard, householdGuard, onboardingPendingGuard],
    loadComponent: () => import('./features/onboarding/feature/onboarding.page'),
  },
  {
    path: 'add',
    canActivate: inTheApp,
    loadComponent: () => import('./features/quick-add/quick-add.page'),
  },
  // Bank import (upload, review, result): full screen, its own bottom actions.
  {
    path: 'import',
    canActivate: inTheApp,
    loadChildren: () => import('./features/import/import.routes'),
  },
  // Receipt scanner (capture, then review): full screen, its own bottom actions.
  {
    path: 'scan',
    canActivate: inTheApp,
    loadComponent: () => import('./features/scan/scan.page'),
  },
  {
    path: '',
    loadComponent: () =>
      import('./layouts/auth-layout/auth-layout.component').then((m) => m.AuthLayoutComponent),
    children: [
      {
        path: 'login',
        canActivate: [guestGuard],
        loadComponent: () => import('./features/auth/feature/login.page'),
      },
      {
        path: 'signup',
        canMatch: [registrationOpenGuard],
        canActivate: [guestGuard],
        loadComponent: () => import('./features/auth/feature/signup.page'),
      },
      {
        path: 'forgot-password',
        canActivate: [guestGuard],
        loadComponent: () => import('./features/auth/feature/forgot-password.page'),
      },
      {
        path: 'reset-password/:token',
        loadComponent: () => import('./features/auth/feature/reset-password.page'),
      },
      {
        path: 'verify-email',
        loadComponent: () => import('./features/auth/feature/verify-email.page'),
      },
      {
        path: 'invite/:token',
        loadComponent: () => import('./features/auth/feature/invite.page'),
      },
      {
        path: 'household/new',
        canActivate: [authGuard, verifiedGuard, noHouseholdGuard],
        // Its form asks for the language: no second switch in the header.
        data: { languageSwitch: false },
        loadComponent: () => import('./features/onboarding/feature/create-household.page'),
      },
      // The old "no household" screen: links and installed apps may still open it.
      { path: 'no-household', redirectTo: 'household/new' },
      {
        path: 'household-deleted',
        canActivate: [authGuard, verifiedGuard, pendingDeletionGuard],
        loadComponent: () => import('./features/auth/feature/household-deleted.page'),
      },
      {
        // The MCP connector's consent screen (the OAuth authorize endpoint sends
        // the browser here). Needs a session, not a finished household: the
        // page itself offers the way forward and comes back.
        path: 'connect',
        canActivate: [connectGuard],
        loadComponent: () => import('./features/connect/connect.page'),
      },
      {
        path: 'legal/terms',
        data: { document: 'terms' },
        loadComponent: () => import('./features/legal/legal.page'),
      },
      {
        path: 'legal/privacy',
        data: { document: 'privacy' },
        loadComponent: () => import('./features/legal/legal.page'),
      },
    ],
  },
  ...(isDevMode() ? KIT_ROUTES : []),
  { path: '**', redirectTo: 'month' },
]
