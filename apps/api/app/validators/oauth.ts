import vine from '@vinejs/vine'
import { idParams } from '#validators/rules'

/** `DELETE /oauth/connections/:id`. */
export const oauthConnectionParamsValidator = vine.create({
  params: idParams(),
})

/**
 * `POST /oauth/requests/:requestId/approve`: the consent screen's switch.
 * A strict boolean (never `"true"` or `1`), off when left out.
 */
export const oauthApproveValidator = vine.create({
  write: vine.boolean({ strict: true }).optional(),
})

/** `PATCH /oauth/connections/:id`: the Settings switch, a strict boolean. */
export const updateOauthConnectionValidator = vine.create({
  params: idParams(),
  write: vine.boolean({ strict: true }),
})
