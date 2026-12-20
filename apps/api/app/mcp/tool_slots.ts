import { ToolError } from '#mcp/tool_errors'

/** Tool calls one grant may have running at once. */
export const MAX_RUNNING_PER_GRANT = 3

/** Calls of one grant that may wait for a slot; one more is told to try again. */
export const MAX_WAITING_PER_GRANT = 10

/**
 * Tool calls the whole process runs at once, whatever the grant. Below the
 * database pool (10 connections, config/database.ts) on purpose: a write
 * holds one connection for its transaction while its checks ask for another,
 * so with every connection held by a tool none could finish. The other two
 * are for those checks; the rest of the API shares them, so they are not
 * guaranteed to be free.
 */
export const MAX_RUNNING_GLOBAL = 8

/** Calls the whole process lets wait; one more is told to try again. */
export const MAX_WAITING_GLOBAL = 200

interface Slots {
  running: number
  waiting: Array<() => void>
}

/**
 * Bounds what the connections can make the process hold in memory: a report
 * loads the household's rows, and the rate limit counts calls per minute,
 * not calls at the same time. Two bounds apply: MAX_RUNNING_PER_GRANT per
 * grant and MAX_RUNNING_GLOBAL for the process. Assistants do send a few
 * calls together, so the extra ones wait their turn instead of failing,
 * up to MAX_WAITING_PER_GRANT per grant and MAX_WAITING_GLOBAL in all.
 *
 * Fair: a freed slot goes to the grants with waiting calls in turn
 * (round-robin), one call each, so a grant with many waiting calls cannot
 * starve another. Within a grant, calls start in the order they came.
 * Counted around the work itself: a client that hangs up does not free the
 * slot early.
 */
export class ToolSlots {
  readonly #byGrant = new Map<number, Slots>()
  /** Grants with waiting calls, the next to be served first. */
  #turns: number[] = []
  #running = 0
  #waiting = 0

  /** Grants with a call running or waiting (nothing is kept for the others). */
  get grants() {
    return this.#byGrant.size
  }

  /** Calls running in the process. */
  get running() {
    return this.#running
  }

  /** Calls waiting in the process. */
  get waiting() {
    return this.#waiting
  }

  async run<T>(grantId: number, work: () => Promise<T>): Promise<T> {
    const slots = this.#byGrant.get(grantId) ?? { running: 0, waiting: [] }

    if (slots.running < MAX_RUNNING_PER_GRANT && this.#running < MAX_RUNNING_GLOBAL) {
      this.#byGrant.set(grantId, slots)
      this.#start(slots)
    } else {
      if (slots.waiting.length >= MAX_WAITING_PER_GRANT) throw ToolError.busy()
      if (this.#waiting >= MAX_WAITING_GLOBAL) throw ToolError.busy()
      this.#byGrant.set(grantId, slots)
      // `#dispatch` counts the call as running before it resolves this.
      await new Promise<void>((resolve) => {
        slots.waiting.push(resolve)
        this.#waiting += 1
        if (!this.#turns.includes(grantId)) this.#turns.push(grantId)
      })
    }

    try {
      return await work()
    } finally {
      slots.running -= 1
      this.#running -= 1
      if (slots.running === 0 && slots.waiting.length === 0) this.#byGrant.delete(grantId)
      this.#dispatch()
    }
  }

  #start(slots: Slots) {
    slots.running += 1
    this.#running += 1
  }

  /**
   * Hands free slots to waiting calls: the first grant in turn that is under
   * its own cap gets one, then goes to the back of the line.
   */
  #dispatch() {
    while (this.#running < MAX_RUNNING_GLOBAL) {
      const index = this.#turns.findIndex(
        (grantId) => this.#byGrant.get(grantId)!.running < MAX_RUNNING_PER_GRANT
      )
      if (index === -1) return

      const [grantId] = this.#turns.splice(index, 1)
      const slots = this.#byGrant.get(grantId)!
      const next = slots.waiting.shift()!
      this.#waiting -= 1
      if (slots.waiting.length > 0) this.#turns.push(grantId)
      this.#start(slots)
      next()
    }
  }
}

/** The slots of this process (production runs one replica). */
export const toolSlots = new ToolSlots()
