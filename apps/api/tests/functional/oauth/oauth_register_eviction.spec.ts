import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import OauthClient from '#models/oauth_client'
import ClientRegistry, { EVICTION_LOCK } from '#services/oauth/client_registry'
import { MAX_UNGRANTED_CLIENTS } from '#services/oauth/oauth_config'
import { withoutGlobalTransaction } from '#tests/helpers/committed'
import { CLAUDE_CALLBACK } from '#tests/helpers/oauth'

/** A registry whose eviction fails like a deadlocked DELETE would. */
class FailingEviction extends ClientRegistry {
  protected override async evictOldestUngranted(): Promise<void> {
    throw Object.assign(new Error('deadlock detected'), { code: '40P01' })
  }
}

/** Records `logger.warn` calls until the test ends. */
function spyOnWarnings(cleanup: (callback: () => void) => void) {
  const calls: unknown[][] = []
  const original = logger.warn
  logger.warn = ((...args: unknown[]) => {
    calls.push(args)
  }) as typeof logger.warn
  cleanup(() => {
    logger.warn = original
  })
  return calls
}

const registration = {
  client_name: 'Claude',
  redirect_uris: [CLAUDE_CALLBACK],
  token_endpoint_auth_method: 'none',
}

test.group('OAuth register: eviction is best effort', () => {
  test('test_a_failed_eviction_still_registers_the_client_and_logs_a_warning', async ({
    client,
    assert,
    cleanup,
  }) => {
    app.container.swap(ClientRegistry, () => new FailingEviction())
    cleanup(() => app.container.restore(ClientRegistry))
    const warnings = spyOnWarnings(cleanup)

    const response = await client.post('/api/oauth/register').json(registration)

    response.assertStatus(201)
    assert.isNotNull(await OauthClient.findBy('client_id', response.body().client_id))
    assert.lengthOf(warnings, 1)
    const [context, message] = warnings[0] as [{ err: Error }, string]
    assert.equal(context.err.message, 'deadlock detected')
    assert.include(message, 'evict')
  })

  test('test_a_registration_skips_the_eviction_another_one_is_running', async ({
    client,
    assert,
    cleanup,
  }) => {
    await withoutGlobalTransaction(cleanup)
    const tenMinutesAgo = DateTime.now().minus({ minutes: 10 }).toJSDate()
    await db.table('oauth_clients').multiInsert(
      Array.from({ length: MAX_UNGRANTED_CLIENTS }, (_, n) => ({
        client_id: `mm_client_skip_${n}`,
        client_name: null,
        redirect_uris: JSON.stringify([CLAUDE_CALLBACK]),
        last_granted_at: null,
        created_at: tenMinutesAgo,
        updated_at: tenMinutesAgo,
      }))
    )
    const registered: string[] = []
    cleanup(async () => {
      await db
        .from('oauth_clients')
        .where('client_id', 'like', 'mm_client_skip_%')
        .orWhereIn('client_id', registered)
        .delete()
    })

    // Another registration is evicting: it holds the lock until it commits.
    const other = await db.transaction()
    try {
      await other.rawQuery('SELECT pg_advisory_xact_lock(?, ?)', [...EVICTION_LOCK])

      const response = await client.post('/api/oauth/register').json(registration)

      response.assertStatus(201)
      registered.push(response.body().client_id)
    } finally {
      await other.rollback()
    }
    // Nothing evicted by this one: the lock holder does that job.
    const kept = await db.from('oauth_clients').where('client_id', 'like', 'mm_client_skip_%')
    assert.lengthOf(kept, MAX_UNGRANTED_CLIENTS)
  })
})
