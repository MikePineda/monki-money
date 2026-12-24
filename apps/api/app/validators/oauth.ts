import vine from '@vinejs/vine'
import { idParams } from '#validators/rules'

/** `DELETE /oauth/connections/:id`. */
export const oauthConnectionParamsValidator = vine.create({
  params: idParams(),
})

/**
 * `POST /oauth/requests/:requestId/approve`: the consent screen's switches
 * (`write`: add and categorise; `import`: run bank imports). Strict
 * booleans (never `"true"` or `1`), off when left out.
 */
export const oauthApproveValidator = vine.create({
  write: vine.boolean({ strict: true }).optional(),
  import: vine.boolean({ strict: true }).optional(),
})

/**
 * `PATCH /oauth/connections/:id`: the Settings switches, strict booleans;
 * a switch left out keeps its value, and at least one must be there (the
 * controller answers 422 otherwise).
 */
export const updateOauthConnectionValidator = vine.create({
  params: idParams(),
  write: vine.boolean({ strict: true }).optional(),
  import: vine.boolean({ strict: true }).optional(),
})
