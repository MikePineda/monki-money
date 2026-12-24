import { test } from '@japa/runner'
import databaseConfig from '#config/database'
import { ToolError } from '#mcp/tool_errors'
import {
  MAX_RUNNING_GLOBAL,
  MAX_RUNNING_PER_GRANT,
  MAX_WAITING_GLOBAL,
  MAX_WAITING_PER_GRANT,
  ToolSlots,
} from '#mcp/tool_slots'

/** A call that runs until told to finish. */
function heldCall() {
  let finish: () => void = () => undefined
  const held = new Promise<void>((resolve) => (finish = resolve))
  return { held, finish }
}

/** Lets finished calls run their `finally` and waiting calls start. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

test.group('MCP tool slots', () => {
  test('test_one_grant_runs_a_few_calls_at_once_and_the_rest_wait_their_turn', async ({
    assert,
  }) => {
    const slots = new ToolSlots()
    let running = 0
    let peak = 0
    const order: number[] = []

    await Promise.all(
      Array.from({ length: MAX_RUNNING_PER_GRANT * 3 }, (_, n) =>
        slots.run(1, async () => {
          running += 1
          peak = Math.max(peak, running)
          order.push(n)
          await new Promise((resolve) => setTimeout(resolve, 2))
          running -= 1
        })
      )
    )

    assert.equal(peak, MAX_RUNNING_PER_GRANT)
    assert.deepEqual(
      order,
      order.toSorted((a, b) => a - b)
    )
  })

  test('test_another_grant_is_not_held_up', async ({ assert }) => {
    const slots = new ToolSlots()
    const call = heldCall()
    const busy = Array.from({ length: MAX_RUNNING_PER_GRANT }, () => slots.run(1, () => call.held))

    assert.equal(await slots.run(2, async () => 'answered'), 'answered')

    call.finish()
    await Promise.all(busy)
  })

  test('test_a_full_queue_answers_busy', async ({ assert }) => {
    const slots = new ToolSlots()
    const call = heldCall()
    const accepted = Array.from({ length: MAX_RUNNING_PER_GRANT + MAX_WAITING_PER_GRANT }, () =>
      slots.run(1, () => call.held)
    )

    const error = await slots.run(1, async () => undefined).catch((reason) => reason)

    assert.instanceOf(error, ToolError)
    assert.equal(error.code, 'busy')
    call.finish()
    await Promise.all(accepted)
  })

  test('test_a_failed_call_gives_its_slot_back_and_nothing_is_kept', async ({ assert }) => {
    const slots = new ToolSlots()
    for (let n = 0; n < MAX_RUNNING_PER_GRANT + 1; n++) {
      await assert.rejects(() =>
        slots.run(1, async () => {
          throw new Error('boom')
        })
      )
    }

    assert.equal(await slots.run(1, async () => 'answered'), 'answered')
    assert.equal(slots.grants, 0)
  })

  test('test_the_process_runs_at_most_8_calls_whatever_the_grant', async ({ assert }) => {
    const slots = new ToolSlots()
    const call = heldCall()
    let running = 0
    let peak = 0
    const calls = Array.from({ length: MAX_RUNNING_GLOBAL + 4 }, (_, grantId) =>
      slots.run(grantId, async () => {
        running += 1
        peak = Math.max(peak, running)
        await call.held
        running -= 1
      })
    )
    await settle()

    assert.equal(MAX_RUNNING_GLOBAL, 8)
    assert.equal(slots.running, MAX_RUNNING_GLOBAL)
    assert.equal(slots.waiting, 4)
    call.finish()
    await Promise.all(calls)
    assert.equal(peak, MAX_RUNNING_GLOBAL)
  })

  test('test_the_global_cap_leaves_database_connections_free', async ({ assert }) => {
    // A write may hold one connection while it asks for another: were every
    // connection held by a tool, none of them could finish.
    const pool = databaseConfig.connections.postgres.pool
    assert.isAtMost(MAX_RUNNING_GLOBAL, (pool?.max ?? 0) - 2)
  })

  test('test_the_per_grant_cap_still_holds_under_the_global_one', async ({ assert }) => {
    const slots = new ToolSlots()
    const call = heldCall()
    const calls = Array.from({ length: 8 }, () => slots.run(1, () => call.held))
    await settle()

    assert.equal(MAX_RUNNING_PER_GRANT, 3)
    assert.equal(slots.running, MAX_RUNNING_PER_GRANT)
    assert.equal(slots.waiting, 5)
    call.finish()
    await Promise.all(calls)
  })

  test('test_freed_slots_go_round_robin_so_a_busy_grant_cannot_starve_another', async ({
    assert,
  }) => {
    const slots = new ToolSlots()
    const fillers = Array.from({ length: MAX_RUNNING_GLOBAL }, () => heldCall())
    // Grants 1 to 16 take every slot of the process, one call each.
    const running = fillers.map((call, n) => slots.run(n + 1, () => call.held))
    await settle()

    const started: number[] = []
    const queued = [
      ...Array.from({ length: 5 }, () => slots.run(100, async () => void started.push(100))),
      ...Array.from({ length: 2 }, () => slots.run(200, async () => void started.push(200))),
      slots.run(300, async () => void started.push(300)),
    ]
    await settle()
    assert.equal(slots.waiting, 8)

    // One slot at a time: each grant with waiting calls gets a turn.
    for (const call of fillers) {
      call.finish()
      await settle()
    }
    await Promise.all([...running, ...queued])

    assert.deepEqual(started, [100, 200, 300, 100, 200, 100, 100, 100])
  })

  test('test_a_full_process_queue_answers_busy', async ({ assert }) => {
    const slots = new ToolSlots()
    const call = heldCall()
    const accepted = [
      ...Array.from({ length: MAX_RUNNING_GLOBAL }, (_, n) => slots.run(n, () => call.held)),
      // Waiting grants, each at most MAX_WAITING_PER_GRANT deep.
      ...Array.from({ length: MAX_WAITING_GLOBAL }, (_, n) =>
        slots.run(1000 + Math.floor(n / MAX_WAITING_PER_GRANT), () => call.held)
      ),
    ]
    await settle()
    assert.equal(slots.waiting, MAX_WAITING_GLOBAL)

    const error = await slots.run(9999, async () => undefined).catch((reason) => reason)

    assert.equal(MAX_WAITING_GLOBAL, 200)
    assert.instanceOf(error, ToolError)
    assert.equal(error.code, 'busy')
    call.finish()
    await Promise.all(accepted)
    assert.equal(slots.grants, 0)
  })

  test('test_failed_calls_across_grants_free_every_slot_and_keep_nothing', async ({ assert }) => {
    const slots = new ToolSlots()
    const call = heldCall()
    const failing = Array.from({ length: MAX_RUNNING_GLOBAL * 3 }, (_, n) =>
      slots
        .run(n % 7, async () => {
          await call.held
          throw new Error('boom')
        })
        .catch((reason) => reason)
    )
    await settle()
    call.finish()
    const errors = await Promise.all(failing)

    assert.lengthOf(
      errors.filter((error) => error instanceof Error && error.message === 'boom'),
      MAX_RUNNING_GLOBAL * 3 - errors.filter((error) => error instanceof ToolError).length
    )
    assert.equal(slots.running, 0)
    assert.equal(slots.waiting, 0)
    assert.equal(slots.grants, 0)
    assert.equal(await slots.run(1, async () => 'answered'), 'answered')
    assert.equal(slots.grants, 0)
  })
})
