import type { Routes } from '@angular/router'

/**
 * `/merchants/:key`: one merchant over the last six months. The key is the
 * merchant key `reports.merchants` answers (and `transactions.show` carries).
 */
export default [
  { path: ':key', loadComponent: () => import('./feature/merchant.page') },
  { path: '', pathMatch: 'full', redirectTo: '/month' },
] satisfies Routes
