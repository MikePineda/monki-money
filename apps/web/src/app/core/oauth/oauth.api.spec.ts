import { TestBed } from '@angular/core/testing'
import { API, type ApiClient } from '../api/api'
import { OauthApi } from './oauth.api'

describe('OauthApi', () => {
  function setup(answer: unknown) {
    const request = vi.fn<(name: string, options: unknown) => Promise<unknown>>(async () => answer)
    TestBed.configureTestingModule({
      providers: [{ provide: API, useValue: async () => ({ request }) as unknown as ApiClient }],
    })
    return { api: TestBed.inject(OauthApi), request }
  }

  it('test_approve_without_the_switches_sends_write_and_import_false', async () => {
    const { api, request } = setup({ data: { redirectUrl: 'https://claude.ai/cb?code=x' } })

    await expect(api.approve('mm_rq_synthetic', { write: false, import: false })).resolves.toBe(
      'https://claude.ai/cb?code=x'
    )
    expect(request).toHaveBeenCalledWith('oauth.requests.approve', {
      params: { requestId: 'mm_rq_synthetic' },
      body: { write: false, import: false },
    })
  })

  it('test_approve_with_the_write_switch_sends_write_true', async () => {
    const { api, request } = setup({ data: { redirectUrl: 'https://claude.ai/cb?code=x' } })

    await api.approve('mm_rq_synthetic', { write: true, import: false })

    expect(request).toHaveBeenCalledWith('oauth.requests.approve', {
      params: { requestId: 'mm_rq_synthetic' },
      body: { write: true, import: false },
    })
  })

  it('test_approve_with_the_import_switch_sends_import_true_on_its_own', async () => {
    const { api, request } = setup({ data: { redirectUrl: 'https://claude.ai/cb?code=x' } })

    await api.approve('mm_rq_synthetic', { write: false, import: true })

    expect(request).toHaveBeenCalledWith('oauth.requests.approve', {
      params: { requestId: 'mm_rq_synthetic' },
      body: { write: false, import: true },
    })
  })

  it('test_set_write_patches_one_connection_and_answers_it', async () => {
    const connection = { id: 7, scopes: ['read', 'write'] }
    const { api, request } = setup({ data: connection })

    await expect(api.setWrite(7, true)).resolves.toEqual(connection)
    expect(request).toHaveBeenCalledWith('oauth.connections.update', {
      params: { id: 7 },
      body: { write: true },
    })
  })

  it('test_set_import_patches_only_import_on_one_connection_and_answers_it', async () => {
    const connection = { id: 7, scopes: ['read', 'import'] }
    const { api, request } = setup({ data: connection })

    await expect(api.setImport(7, true)).resolves.toEqual(connection)
    expect(request).toHaveBeenCalledWith('oauth.connections.update', {
      params: { id: 7 },
      body: { import: true },
    })
  })
})
