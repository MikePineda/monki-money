import vine from '@vinejs/vine'
import { amount, isoDate } from '#validators/rules'

/**
 * `POST /receipts/scan`. Only the shape is checked here; whether the key
 * belongs to the household (else 404) is the scanner's job.
 */
export const scanReceiptValidator = vine.create({
  key: vine.string().trim().minLength(1).maxLength(200),
})

/**
 * `GET /receipts/matches`: the receipt's total (cents, > 0), date and,
 * when the photo shows it, its currency (ISO 4217, e.g. `AUD`).
 */
export const receiptMatchesValidator = vine.create({
  totalCents: amount(),
  date: isoDate(),
  currencyCode: vine
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/)
    .optional(),
})
