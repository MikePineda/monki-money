import vine from '@vinejs/vine'
import { idParams } from '#validators/rules'

/** `DELETE /oauth/connections/:id`. */
export const oauthConnectionParamsValidator = vine.create({
  params: idParams(),
})
