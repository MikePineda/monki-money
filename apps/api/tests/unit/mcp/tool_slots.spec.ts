import { test } from '@japa/runner'
import { ToolError } from '#mcp/tool_errors'
import { MAX_RUNNING_PER_GRANT, MAX_WAITING_PER_GRANT, ToolSlots } from '#mcp/tool_slots'

/** A call that runs until told to finish. */
function heldCall() {
  let finish: () => void = () => undefined
  const held = new Promise<void>((resolve) => (finish = resolve))
  return { held, finish }
}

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
})
