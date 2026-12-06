/**
 * NAB writes both sides of a movement between the customer's own accounts
 * with one bank reference: `ONLINE <one letter><ten digits> <free memo>` on
 * the debit of one account and on the credit of the other. Equal references
 * prove two rows are the same transfer; a different one proves they are not.
 */
const INTERNAL_TRANSFER_REFERENCE = /^\s*online\s+([a-z]\d{10})(?=\s|$)/i

/** The bank reference of an internal transfer's details (upper case), or null when it has none. */
export function internalTransferReference(details: string | null | undefined): string | null {
  const match = INTERNAL_TRANSFER_REFERENCE.exec(details ?? '')
  return match ? match[1].toUpperCase() : null
}
