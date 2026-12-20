import { ToolError } from '#mcp/tool_errors'

/** Tool calls one grant may have running at once. */
export const MAX_RUNNING_PER_GRANT = 3

/** Calls that may wait for one of those slots; one more is told to try again. */
export const MAX_WAITING_PER_GRANT = 10

interface Slots {
  running: number
  waiting: Array<() => void>
}

/**
 * Bounds what one connection can make the process hold in memory: a report
 * loads the household's rows, and the rate limit counts calls per minute,
 * not calls at the same time. Assistants do send a few calls together, so
 * the extra ones wait their turn instead of failing. Counted around the
 * work itself: a client that hangs up does not free the slot early.
 */
export class ToolSlots {
  readonly #byGrant = new Map<number, Slots>()

  /** Grants with a call running or waiting (nothing is kept for the others). */
  get grants() {
    return this.#byGrant.size
  }

  async run<T>(grantId: number, work: () => Promise<T>): Promise<T> {
    const slots = this.#byGrant.get(grantId) ?? { running: 0, waiting: [] }
    this.#byGrant.set(grantId, slots)

    if (slots.running < MAX_RUNNING_PER_GRANT) {
      slots.running += 1
    } else {
      if (slots.waiting.length >= MAX_WAITING_PER_GRANT) throw ToolError.busy()
      // Whoever finishes hands its slot over, so `running` stays as it is.
      await new Promise<void>((resolve) => slots.waiting.push(resolve))
    }

    try {
      return await work()
    } finally {
      const next = slots.waiting.shift()
      if (next) next()
      else slots.running -= 1
      if (slots.running === 0) this.#byGrant.delete(grantId)
    }
  }
}

/** The slots of this process (production runs one replica). */
export const toolSlots = new ToolSlots()
