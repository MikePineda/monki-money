import db from '@adonisjs/lucid/services/db'
import emitter from '@adonisjs/core/services/emitter'

/**
 * The SQL statements `run` sends through the default connection, in order.
 * Functional specs run inside a global transaction, so every query of the
 * request (middleware included) goes through that one client: turning its
 * `debug` flag on makes Lucid emit `db:query` for each of them.
 */
export async function recordQueries(run: () => Promise<unknown>): Promise<string[]> {
  const client = db.connection() as unknown as { debug: boolean }
  const previous = client.debug
  const statements: string[] = []
  const listener = (query: { sql: string }) => {
    statements.push(query.sql)
  }

  client.debug = true
  emitter.on('db:query', listener)
  try {
    await run()
  } finally {
    emitter.off('db:query', listener)
    client.debug = previous
  }
  return statements
}

/**
 * Counts the SQL statements `run` sends (`recordQueries`). Compare two
 * counts to prove a code path does not grow with the number of rows (N+1).
 */
export async function countQueries(run: () => Promise<unknown>): Promise<number> {
  const statements = await recordQueries(run)
  return statements.length
}
