import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { FieldError } from '#exceptions/field_error'
import GrantService from '#services/oauth/grant_service'
import { oauthConnectionParamsValidator, updateOauthConnectionValidator } from '#validators/oauth'
import OauthConnectionTransformer from '#transformers/oauth_connection_transformer'

/** Settings > Connections: the person's own OAuth grants (MCP connectors). */
@inject()
export default class OauthConnectionsController {
  constructor(protected grants: GrantService) {}

  /** GET /oauth/connections: active grants, newest first. */
  async index(ctx: HttpContext) {
    const grants = await this.grants.connections(ctx.auth.getUserOrFail())
    return ctx.serialize(OauthConnectionTransformer.transform(grants))
  }

  /**
   * PATCH /oauth/connections/:id `{ write?, import? }` (at least one, 422
   * otherwise): switches the named scopes on or off for one of the person's
   * own active grants, keeps the others, and answers the row as `index`
   * lists it; anyone else's (partner included), a revoked or a missing id is
   * 404. The next /mcp call already acts with the new scopes.
   */
  async update(ctx: HttpContext) {
    const { params, ...switches } = await ctx.request.validateUsing(updateOauthConnectionValidator)
    if (switches.write === undefined && switches.import === undefined) {
      throw new FieldError('write', 'required')
    }
    const grant = await this.grants.setScopes(ctx.auth.getUserOrFail(), params.id, switches)
    return ctx.serialize(OauthConnectionTransformer.transform(grant))
  }

  /** DELETE /oauth/connections/:id: 204; anyone else's grant (partner included) is 404. */
  async destroy(ctx: HttpContext) {
    const { params } = await ctx.request.validateUsing(oauthConnectionParamsValidator)
    await this.grants.revokeConnection(ctx.auth.getUserOrFail(), params.id)
    return ctx.response.noContent()
  }
}
