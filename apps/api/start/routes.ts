/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| Every route has a name (`.as()`): the names are the Tuyau contract the web
| app is typed against (see docs/CONTRACTS.md). After changing a route, run
| `npm run codegen` and commit `apps/api/.adonisjs`.
|
| Middleware chains:
| - authenticated: auth -> sessionVersion (revocation) -> per-user throttle
| - household:     authenticated -> verified email -> household context
|                  (ctx.household / ctx.membership)
|
| Routes with `:id` must load rows through `findInHousehold` (404 across
| households); tests/functional/tenant_isolation.spec.ts fails when a new
| `:id` route is not covered.
|
*/

import router from '@adonisjs/core/services/router'
import { apiThrottle, receiptScansThrottle, uploadsThrottle } from '#start/limiter'
import { middleware } from '#start/kernel'
import { controllers } from '#generated/controllers'
import { registerE2eRoutes } from '#start/routes/e2e'
import { testSupportEnabled } from '#services/e2e/test_support'

const id = router.matchers.number()
/** A calendar month, 'YYYY-MM'. */
const month = /^\d{4}-(0[1-9]|1[0-2])$/

const authenticated = () => [middleware.auth(), middleware.sessionVersion(), apiThrottle]
const inHousehold = () => [...authenticated(), middleware.verified(), middleware.household()]

router
  .group(() => {
    // Probes live outside /v1 on purpose: infrastructure depends on them.
    router.get('health', [controllers.HealthChecks, 'ready']).as('health.ready')
    router.get('health/live', [controllers.HealthChecks, 'live']).as('health.live')

    router
      .group(() => {
        router.get('config', [controllers.PublicConfig, 'show']).as('config.show')

        /*
         * Public auth endpoints (CSRF still applies to every POST).
         */
        router
          .group(() => {
            router.post('signup', [controllers.Signup, 'store']).as('signup')
            router.post('login', [controllers.Sessions, 'store']).as('login')
            router.post('email/verify', [controllers.EmailVerification, 'store']).as('email.verify')
            router
              .post('password/forgot', [controllers.PasswordReset, 'store'])
              .as('password.forgot')
            router
              .post('password/reset', [controllers.PasswordReset, 'update'])
              .as('password.reset')
            router
              .get('invitations/:token', [controllers.InvitationAcceptance, 'show'])
              .as('invitations.show')
            router
              .post('invitations/:token/accept', [controllers.InvitationAcceptance, 'store'])
              .as('invitations.accept')
          })
          .prefix('auth')
          .as('auth')

        /*
         * Logged in, email not necessarily verified.
         */
        router
          .group(() => {
            router
              .group(() => {
                router.get('me', [controllers.Sessions, 'show']).as('me')
                router.post('logout', [controllers.Sessions, 'destroy']).as('logout')
                router.post('logout-all', [controllers.Sessions, 'destroyAll']).as('logout_all')
                router
                  .post('email/resend', [controllers.EmailVerification, 'resend'])
                  .as('email.resend')
                router
                  .post('email/verify-code', [controllers.EmailVerification, 'verifyCode'])
                  .as('email.verifyCode')
              })
              .prefix('auth')
              .as('auth')

            router.patch('me', [controllers.Profile, 'update']).as('me.update')
            router
              .get('me/notifications', [controllers.NotificationSettings, 'show'])
              .as('me.notifications.show')
            router
              .patch('me/notifications', [controllers.NotificationSettings, 'update'])
              .as('me.notifications.update')
          })
          .use(authenticated())

        /*
         * Verified users without a household (never had one, or left it).
         */
        router
          .post('households', [controllers.Households, 'store'])
          .as('households.store')
          .use([...authenticated(), middleware.verified()])

        /*
         * The only household routes open while the household is scheduled
         * for deletion: the owner restores it, a member leaves it.
         */
        router
          .group(() => {
            router.post('restore', [controllers.Household, 'restore']).as('restore')
            router.post('leave', [controllers.Household, 'leave']).as('leave')
          })
          .prefix('household')
          .as('household')
          .use([
            ...authenticated(),
            middleware.verified(),
            middleware.household({ allowPendingDeletion: true }),
          ])

        /*
         * Household resources.
         */
        router
          .group(() => {
            router
              .group(() => {
                router.get('/', [controllers.Household, 'show']).as('show')
                router.patch('/', [controllers.Household, 'update']).as('update')
                router.get('members', [controllers.Household, 'members']).as('members')
                router.get('export', [controllers.Household, 'export']).as('export')
                router.post('delete', [controllers.Household, 'destroy']).as('delete')
                router
                  .post('onboarding/complete', [controllers.Household, 'completeOnboarding'])
                  .as('onboarding.complete')
                router
                  .post('transfer-ownership', [controllers.Household, 'transferOwnership'])
                  .as('transferOwnership')

                router
                  .get('invitations', [controllers.HouseholdInvitations, 'index'])
                  .as('invitations.index')
                router
                  .post('invitations', [controllers.HouseholdInvitations, 'store'])
                  .as('invitations.store')
                router
                  .delete('invitations/:id', [controllers.HouseholdInvitations, 'destroy'])
                  .where('id', id)
                  .as('invitations.destroy')
                router
                  .post('invitations/:id/resend', [controllers.HouseholdInvitations, 'resend'])
                  .where('id', id)
                  .as('invitations.resend')

                router
                  .get('linked-holders', [controllers.LinkedHolders, 'index'])
                  .as('linkedHolders.index')
                router
                  .delete('linked-holders/:id', [controllers.LinkedHolders, 'destroy'])
                  .where('id', id)
                  .as('linkedHolders.destroy')
              })
              .prefix('household')
              .as('household')

            router
              .group(() => {
                router.get('/', [controllers.Accounts, 'index']).as('index')
                router.post('/', [controllers.Accounts, 'store']).as('store')
                router.put('reorder', [controllers.Accounts, 'reorder']).as('reorder')
                router.get(':id', [controllers.Accounts, 'show']).where('id', id).as('show')
                router.patch(':id', [controllers.Accounts, 'update']).where('id', id).as('update')
                router
                  .delete(':id', [controllers.Accounts, 'destroy'])
                  .where('id', id)
                  .as('destroy')
                router
                  .post(':id/cards', [controllers.AccountCards, 'store'])
                  .where('id', id)
                  .as('cards.store')
                router
                  .delete(':id/cards/:cardId', [controllers.AccountCards, 'destroy'])
                  .where('id', id)
                  .where('cardId', id)
                  .as('cards.destroy')
              })
              .prefix('accounts')
              .as('accounts')

            router
              .group(() => {
                router.get('/', [controllers.CategoryGroups, 'index']).as('index')
                router.post('/', [controllers.CategoryGroups, 'store']).as('store')
                router.put('reorder', [controllers.CategoryGroups, 'reorder']).as('reorder')
                router
                  .patch(':id', [controllers.CategoryGroups, 'update'])
                  .where('id', id)
                  .as('update')
                router
                  .delete(':id', [controllers.CategoryGroups, 'destroy'])
                  .where('id', id)
                  .as('destroy')
              })
              .prefix('category-groups')
              .as('category_groups')

            router
              .group(() => {
                router.get('/', [controllers.Categories, 'index']).as('index')
                router.post('/', [controllers.Categories, 'store']).as('store')
                router.put('reorder', [controllers.Categories, 'reorder']).as('reorder')
                router.patch(':id', [controllers.Categories, 'update']).where('id', id).as('update')
                router
                  .delete(':id', [controllers.Categories, 'destroy'])
                  .where('id', id)
                  .as('destroy')
              })
              .prefix('categories')
              .as('categories')

            router
              .group(() => {
                router.get('/', [controllers.Transactions, 'index']).as('index')
                router.post('/', [controllers.Transactions, 'store']).as('store')
                router.post('quick', [controllers.Transactions, 'quick']).as('quick')
                router
                  .get('suggestions', [controllers.Transactions, 'suggestions'])
                  .as('suggestions')
                router.get('ids', [controllers.Transactions, 'ids']).as('ids')
                router
                  .post('bulk-categorize', [controllers.Transactions, 'bulkCategorize'])
                  .as('bulkCategorize')
                router.post('bulk-tags', [controllers.Transactions, 'bulkTags']).as('bulkTags')
                router.get(':id', [controllers.Transactions, 'show']).where('id', id).as('show')
                router
                  .patch(':id', [controllers.Transactions, 'update'])
                  .where('id', id)
                  .as('update')
                router
                  .delete(':id', [controllers.Transactions, 'destroy'])
                  .where('id', id)
                  .as('destroy')
                router
                  .put(':id/splits', [controllers.TransactionSplits, 'update'])
                  .where('id', id)
                  .as('splits.update')
              })
              .prefix('transactions')
              .as('transactions')

            router
              .group(() => {
                router.post('/', [controllers.Transfers, 'store']).as('store')
                router.get(':id', [controllers.Transfers, 'show']).where('id', id).as('show')
                router.patch(':id', [controllers.Transfers, 'update']).where('id', id).as('update')
                router
                  .delete(':id', [controllers.Transfers, 'destroy'])
                  .where('id', id)
                  .as('destroy')
              })
              .prefix('transfers')
              .as('transfers')

            /*
             * Payslips: a payout's gross and deductions in the account it
             * arrived in, linked to the transfer of the net. No update.
             */
            router
              .group(() => {
                router.get('/', [controllers.Payslips, 'index']).as('index')
                router.post('/', [controllers.Payslips, 'store']).as('store')
                router.get('candidates', [controllers.Payslips, 'candidates']).as('candidates')
                router
                  .delete(':id', [controllers.Payslips, 'destroy'])
                  .where('id', id)
                  .as('destroy')
              })
              .prefix('payslips')
              .as('payslips')

            router
              .group(() => {
                router.get('month', [controllers.Reports, 'month']).as('month')
                router.get('trend', [controllers.Reports, 'trend']).as('trend')
                router
                  .get('category/:id', [controllers.Reports, 'category'])
                  .where('id', id)
                  .as('category')
                router.get('balances', [controllers.Reports, 'balances']).as('balances')
              })
              .prefix('reports')
              .as('reports')

            /*
             * Tags: `:tag` is the URL-encoded label, validated like the
             * transaction form's tags (unknown in the household: 404).
             * PATCH renames it everywhere (merging into an existing name).
             */
            router
              .group(() => {
                router.get('/', [controllers.Tags, 'index']).as('index')
                router.get(':tag', [controllers.Tags, 'show']).as('show')
                router.patch(':tag', [controllers.Tags, 'update']).as('update')
              })
              .prefix('tags')
              .as('tags')

            router
              .group(() => {
                router.get('/', [controllers.Goals, 'index']).as('index')
                router.post('/', [controllers.Goals, 'store']).as('store')
                router.put('reorder', [controllers.Goals, 'reorder']).as('reorder')
                router.get(':id', [controllers.Goals, 'show']).where('id', id).as('show')
                router.patch(':id', [controllers.Goals, 'update']).where('id', id).as('update')
                router.delete(':id', [controllers.Goals, 'destroy']).where('id', id).as('destroy')
                router
                  .get(':id/projection', [controllers.Goals, 'projection'])
                  .where('id', id)
                  .as('projection')
                router
                  .get(':id/contributions', [controllers.Goals, 'contributions'])
                  .where('id', id)
                  .as('contributions.index')
                router
                  .post(':id/contributions', [controllers.Goals, 'contribute'])
                  .where('id', id)
                  .as('contributions.store')
                router
                  .delete(':id/contributions/:contributionId', [
                    controllers.Goals,
                    'removeContribution',
                  ])
                  .where('id', id)
                  .where('contributionId', id)
                  .as('contributions.destroy')
              })
              .prefix('goals')
              .as('goals')

            router
              .group(() => {
                router
                  .get(':month', [controllers.Insights, 'show'])
                  .where('month', month)
                  .as('show')
                router
                  .post(':month/generate', [controllers.Insights, 'generate'])
                  .where('month', month)
                  .as('generate')
              })
              .prefix('insights')
              .as('insights')
            /*
             * Bank imports. `POST /imports` reads its multipart body by hand
             * (config/bodyparser.ts `processManually`).
             */
            router
              .group(() => {
                router.get('/', [controllers.Imports, 'index']).as('index')
                router.post('/', [controllers.Imports, 'store']).as('store')
                router.get(':id', [controllers.Imports, 'show']).where('id', id).as('show')
                router
                  .post(':id/classify', [controllers.Imports, 'classify'])
                  .where('id', id)
                  .as('classify')
                router
                  .post(':id/confirm', [controllers.Imports, 'confirm'])
                  .where('id', id)
                  .as('confirm')
                router
                  .post(':id/cancel', [controllers.Imports, 'cancel'])
                  .where('id', id)
                  .as('cancel')
                router
                  .patch(':id/rows', [controllers.ImportRows, 'updateMany'])
                  .where('id', id)
                  .as('rows.bulk')
                router
                  .patch(':id/rows/:rowId', [controllers.ImportRows, 'update'])
                  .where('id', id)
                  .where('rowId', id)
                  .as('rows.update')
              })
              .prefix('imports')
              .as('imports')

            router
              .group(() => {
                router.get('/', [controllers.Rules, 'index']).as('index')
                router.post('/', [controllers.Rules, 'store']).as('store')
                router.patch(':id', [controllers.Rules, 'update']).where('id', id).as('update')
                router.delete(':id', [controllers.Rules, 'destroy']).where('id', id).as('destroy')
                router.post(':id/apply', [controllers.Rules, 'apply']).where('id', id).as('apply')
              })
              .prefix('rules')
              .as('rules')

            /*
             * Recurring payments (rent, phone, gym, subscriptions): detected
             * from the ledger or typed by hand.
             */
            router
              .group(() => {
                router.get('/', [controllers.Recurring, 'index']).as('index')
                router.get('merchants', [controllers.Recurring, 'merchants']).as('merchants')
                router.post('/', [controllers.Recurring, 'store']).as('store')
                router.post('detect', [controllers.Recurring, 'detect']).as('detect')
                router.patch(':id', [controllers.Recurring, 'update']).where('id', id).as('update')
                router
                  .delete(':id', [controllers.Recurring, 'destroy'])
                  .where('id', id)
                  .as('destroy')
              })
              .prefix('recurring')
              .as('recurring')

            /*
             * Direct uploads: the browser PUTs the file to the bucket with a
             * presigned URL; the API never receives the bytes.
             */
            router
              .post('uploads/presign', [controllers.Uploads, 'presign'])
              .as('uploads.presign')
              .use(uploadsThrottle)

            /*
             * Receipt scanning: the key of an uploaded photo in the body
             * (another household's key answers 404, like an `:id`).
             */
            router
              .post('receipts/scan', [controllers.Receipts, 'scan'])
              .as('receipts.scan')
              .use(receiptScansThrottle)
            /*
             * Expenses already in the ledger a scanned receipt probably
             * belongs to (same total, a few days around its date).
             */
            router
              .get('receipts/matches', [controllers.Receipts, 'matching'])
              .as('receipts.matches')

            /*
             * Web Push: this device's subscription, by endpoint in the body
             * (a capability URL: never in the path). Someone else's endpoint
             * answers 404, like an `:id`. The person's devices are listed and
             * removed by id (Settings), never by endpoint.
             */
            router
              .group(() => {
                router
                  .get('subscriptions', [controllers.PushSubscriptions, 'index'])
                  .as('subscriptions.index')
                router
                  .post('subscriptions', [controllers.PushSubscriptions, 'store'])
                  .as('subscriptions.store')
                router
                  .delete('subscriptions', [controllers.PushSubscriptions, 'destroy'])
                  .as('subscriptions.destroy')
                router
                  .delete('subscriptions/:id', [controllers.PushSubscriptions, 'remove'])
                  .as('subscriptions.remove')
              })
              .prefix('push')
              .as('push')
          })
          .use(inHousehold())
      })
      .prefix('v1')
  })
  .prefix('/api')

/**
 * Test-only routes (`/api/test/reset`, `/api/test/outbox`), registered only
 * under NODE_ENV=test or E2E_MODE. Never in production.
 */
if (testSupportEnabled()) {
  registerE2eRoutes(router)
}

/**
 * SPA fallback. MUST stay the last route: anything that is not an API route
 * or a static file gets index.html. Excluded from the Tuyau registry.
 */
router.get('*', [controllers.Spa, 'show']).as('spa.fallback')
