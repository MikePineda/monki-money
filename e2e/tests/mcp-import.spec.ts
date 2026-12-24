import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'
import {
  loopbackListener,
  mcp,
  pkcePair,
  resultText,
  rpcMessage,
  type ToolResult,
} from '../support/mcp-client.ts'

/** A synthetic NAB export of account 555000111 (see import.spec.ts). */
const FIXTURE = fileURLToPath(new URL('./fixtures/nab/journey.csv', import.meta.url))

test.describe('journey: letting an assistant import bank files (MCP import)', () => {
  test('the import switch on the consent screen grants import alone, and Settings switches it off and on', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    await signUpOwner(context, { fullName: 'Alex Example' })
    const account = await context.request.post('/api/v1/accounts', {
      headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
      data: { name: 'NAB Everyday', kind: 'transaction', externalAccountNumber: '555000111' },
    })
    expect(account.status(), await account.text()).toBe(201)
    const accountId = ((await account.json()) as { data: { id: number } }).data.id

    const listener = await loopbackListener()
    try {
      // 1. Consent: only "import bank files" switched on.
      const registered = await request.post('/api/oauth/register', {
        data: {
          client_name: 'E2E importer',
          redirect_uris: [listener.redirectUri],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        },
      })
      expect(registered.status(), await registered.text()).toBe(201)
      const clientId = ((await registered.json()) as { client_id: string }).client_id
      const { verifier, challenge } = pkcePair()
      const authorize = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: listener.redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'e2e-import',
        resource: `${baseURL}/mcp`,
      })
      await page.goto(`/api/oauth/authorize?${authorize}`)
      await expect(page).toHaveURL(/\/connect\?request=mm_rq_/)
      const writeBox = page.getByTestId('connect.write').locator('input[type=checkbox]')
      const importBox = page.getByTestId('connect.import').locator('input[type=checkbox]')
      await expect(writeBox).not.toBeChecked()
      await expect(importBox).not.toBeChecked()
      await importBox.check()
      await expect(page.getByTestId('connect.access')).toContainText('Read and import')
      await expect(page.getByTestId('connect.approve')).toHaveText('Allow read and import')
      await page.getByTestId('connect.approve').click()

      const code = (await listener.callback).searchParams.get('code')
      expect(code).toMatch(/^mm_ac_/)
      const exchanged = await request.post('/api/oauth/token', {
        form: {
          grant_type: 'authorization_code',
          code: code as string,
          client_id: clientId,
          redirect_uri: listener.redirectUri,
          code_verifier: verifier,
          resource: `${baseURL}/mcp`,
        },
      })
      expect(exchanged.status(), await exchanged.text()).toBe(200)
      const tokens = (await exchanged.json()) as { access_token: string; scope: string }
      expect(tokens.scope).toBe('read import')
      const token = tokens.access_token

      const init = await mcp(request, token, {
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'e2e', version: '1.0.0' },
        },
      })
      expect(init.status(), await init.text()).toBe(200)
      let callId = 2
      const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
        const answer = await mcp(request, token, {
          id: callId++,
          method: 'tools/call',
          params: { name, arguments: args },
        })
        expect(answer.status(), await answer.text()).toBe(200)
        return rpcMessage(await answer.text()).result as ToolResult
      }
      const csvText = readFileSync(FIXTURE, 'utf8')

      // 2. Settings > Connections shows it can import, and not add.
      await page.goto('/settings')
      const row = page
        .getByTestId('settings.connections')
        .locator('[data-testid^="connections.item."]')
        .filter({ hasText: 'E2E importer' })
      await expect(row.getByTestId('connections.access')).toHaveText('Can read and import')
      const rowImport = row.getByTestId('connections.import').locator('input[type=checkbox]')
      const rowWrite = row.getByTestId('connections.write').locator('input[type=checkbox]')
      await expect(rowImport).toBeChecked()
      await expect(rowWrite).not.toBeChecked()

      // 3. Adding stays refused: import never brings write with it.
      const added = await call('add_transaction', {
        clientId: randomUUID(),
        kind: 'expense',
        date: new Date().toISOString().slice(0, 10),
        accountId,
        amountCents: 1250,
        currencyCode: 'AUD',
        payee: 'Corner bakery',
      })
      expect(added.isError).toBe(true)

      // 4. Switching import off needs no confirmation, and the next upload is refused.
      await rowImport.click()
      await expect(row.getByTestId('connections.access')).toHaveText('Can only read')
      await expect(rowImport).not.toBeChecked()
      await expect(page.getByTestId('confirm.yes')).toHaveCount(0)

      const refused = await call('upload_import', { csvText, fileName: 'export.csv', accountId })
      expect(refused.isError).toBe(true)
      expect(resultText(refused)).toContain('cannot import bank files')
      expect(resultText(refused)).toContain('Settings > Connections')

      // 5. Switching it back on asks first; the box stays unticked until confirmed.
      await rowImport.click()
      await expect(page.getByTestId('confirm.yes')).toBeVisible()
      await expect(rowImport).not.toBeChecked()
      await page.getByTestId('confirm.yes').click()
      await expect(row.getByTestId('connections.access')).toHaveText('Can read and import')
      await expect(rowImport).toBeChecked()
      await expect(rowWrite).not.toBeChecked()

      // 6. The same token now stages the bank file.
      const staged = await call('upload_import', { csvText, fileName: 'export.csv', accountId })
      expect(staged.isError, resultText(staged)).toBeFalsy()
      const output = staged.structuredContent as { batches: { batch: { id: number } }[] }
      expect(output.batches).toHaveLength(1)
      const batches = await context.request.get('/api/v1/imports')
      expect(((await batches.json()) as { data: { id: number }[] }).data.map((b) => b.id)).toEqual([
        output.batches[0]?.batch.id,
      ])
    } finally {
      listener.server.close()
    }
  })
})
