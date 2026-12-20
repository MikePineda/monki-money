import { Injectable, inject } from '@angular/core'
import type { OauthConnection } from '../api/api-types'
import { API } from '../api/api'

/**
 * Who a connector request is judged to come from, by its redirect host:
 * Claude (`known`), a program on this device (`local`) or a host the app
 * cannot vouch for (`unknown`).
 */
export type ClientTrust = OauthConnection['trust']

/** A parked authorization request as the consent screen shows it (`GET /oauth/requests/:id`). */
export type ConsentRequest = Awaited<ReturnType<OauthApi['request']>>

/**
 * Data access for the MCP connector, cookie side: the consent screen
 * (`/connect?request=`) and Settings > Connections. Thin: every method is
 * one typed Tuyau call. Every consent miss (unknown, expired, decided) is
 * a 404.
 */
@Injectable({ providedIn: 'root' })
export class OauthApi {
  private readonly api = inject(API)

  async request(requestId: string) {
    const { data } = await (
      await this.api()
    ).request('oauth.requests.show', {
      params: { requestId },
    })
    return data
  }

  /**
   * Answers where the browser goes next: the client's redirect URI with the
   * code. `write` is the consent switch: the grant also gets `write` (add
   * and categorise) only when it is on.
   */
  async approve(requestId: string, write: boolean): Promise<string> {
    const { data } = await (
      await this.api()
    ).request('oauth.requests.approve', {
      params: { requestId },
      body: { write },
    })
    return data.redirectUrl
  }

  /** Answers the client's redirect URI with `error=access_denied`. */
  async deny(requestId: string): Promise<string> {
    const { data } = await (
      await this.api()
    ).request('oauth.requests.deny', {
      params: { requestId },
    })
    return data.redirectUrl
  }

  /** The person's own active connections, newest first. */
  async connections(): Promise<OauthConnection[]> {
    const { data } = await (await this.api()).request('oauth.connections.index', {})
    return data
  }

  /** Switches `write` on or off on one of the person's connections; answers it updated. */
  async setWrite(id: number, write: boolean): Promise<OauthConnection> {
    const { data } = await (
      await this.api()
    ).request('oauth.connections.update', { params: { id }, body: { write } })
    return data
  }

  /** Revokes one of the person's connections; its tokens stop working at once. */
  async disconnect(id: number): Promise<void> {
    await (await this.api()).request('oauth.connections.destroy', { params: { id } })
  }
}
