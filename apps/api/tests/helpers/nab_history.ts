import { nabCsv } from '#tests/helpers/importing'
import { nabLine } from '#tests/helpers/imports'

/**
 * A synthetic bank account's whole history, from which exports of any date
 * range are cut the way NAB writes them: newest first, a running balance
 * that is the same in every export, and holds still pending at the top
 * (empty `Processed On`) when the export is taken before they post.
 */

export interface Movement {
  /** `Date` column once posted (`YYYY-MM-DD`). */
  date: string
  amountCents: number
  type: string
  details: string
  category?: string
  merchant?: string
  /** How the row reads while still pending (exports taken before `date`). */
  pending?: { date: string; type: string; details: string }
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'June',
  'July',
  'Aug',
  'Sept',
  'Oct',
  'Nov',
  'Dec',
]

/** `2026-09-27` -> `27 Sept 26` (NAB's format). */
export function nabDate(iso: string): string {
  const [year, month, day] = iso.split('-')
  return `${day} ${MONTHS[Number(month) - 1]} ${year.slice(2)}`
}

/** Integer cents -> NAB amount (`-1234` -> `-12.34`). */
export function nabAmount(cents: number): string {
  const abs = Math.abs(cents)
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

export class BankHistory {
  readonly movements: readonly Movement[]

  constructor(
    readonly accountNumber: string,
    /** Balance before the first movement. */
    readonly openingCents: number,
    movements: readonly Movement[]
  ) {
    // Stable: movements of one day keep the order they were given in.
    this.movements = [...movements].sort((a, b) => a.date.localeCompare(b.date))
  }

  /** Balance at the end of `date`, posted movements only. */
  balanceOn(date: string): number {
    return this.movements
      .filter((movement) => movement.date <= date)
      .reduce((total, movement) => total + movement.amountCents, this.openingCents)
  }

  /** Movements posted in `[from, to]`. */
  postedBetween(from: string, to: string): Movement[] {
    return this.movements.filter((movement) => movement.date >= from && movement.date <= to)
  }

  /** The export NAB gives on `to` for `[from, to]`. */
  exportLines(from: string, to: string): string[] {
    let balance = this.openingCents
    const posted: string[] = []
    for (const movement of this.movements) {
      if (movement.date > to) break
      balance += movement.amountCents
      if (movement.date < from) continue
      posted.push(
        nabLine({
          date: nabDate(movement.date),
          amount: nabAmount(movement.amountCents),
          account: this.accountNumber,
          type: movement.type,
          details: movement.details,
          balance: nabAmount(balance),
          category: movement.category ?? '',
          merchant: movement.merchant ?? '',
        })
      )
    }

    const holds = this.movements.filter(
      (movement) =>
        movement.pending !== undefined &&
        movement.date > to &&
        movement.pending.date >= from &&
        movement.pending.date <= to
    )
    const pending: string[] = []
    for (const hold of holds) {
      balance += hold.amountCents
      pending.push(
        nabLine({
          date: nabDate(hold.pending!.date),
          amount: nabAmount(hold.amountCents),
          account: this.accountNumber,
          type: hold.pending!.type,
          details: hold.pending!.details,
          balance: nabAmount(balance),
          category: hold.category ?? '',
          merchant: hold.merchant ?? '',
          processedOn: '',
        })
      )
    }
    return [...pending.reverse(), ...posted.reverse()]
  }

  export(from: string, to: string): Buffer {
    return nabCsv(this.exportLines(from, to))
  }
}
