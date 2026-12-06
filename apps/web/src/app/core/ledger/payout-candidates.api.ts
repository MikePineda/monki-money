import { Injectable, inject } from '@angular/core'
import type { PayoutCandidate } from '../../domain/payslip-draft'
import { API } from '../api/api'

/**
 * Payouts that no payslip explains yet: transfers leaving a wallet account
 * (an umbrella service's), newest first, at most 50
 * (`GET /payslips/candidates?accountId=`). Shared by the payslip form, the
 * accounts screen and the import result, which point at the payslips screen
 * while a wallet has some.
 */
@Injectable({ providedIn: 'root' })
export class PayoutCandidatesApi {
  private readonly api = inject(API)

  async list(accountId: number): Promise<PayoutCandidate[]> {
    const { data } = await (
      await this.api()
    ).request('payslips.candidates', { query: { accountId } })
    return data
  }
}
