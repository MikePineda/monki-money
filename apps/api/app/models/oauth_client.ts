import { OauthClientSchema } from '#database/schema'

/**
 * A public OAuth client registered through `POST /api/oauth/register`
 * (RFC 7591), such as Claude's connector. `clientId` is public; the client
 * has no secret. `clientName` is what the client calls itself, never proof
 * of who it is (the consent screen judges by the redirect host).
 */
export default class OauthClient extends OauthClientSchema {}
