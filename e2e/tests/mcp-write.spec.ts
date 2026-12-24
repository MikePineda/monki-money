import { randomUUID } from 'node:crypto'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'
import {
  loopbackListener,
  mcp,
  parkedRequest,
  pkcePair,
  resultText,
  rpcMessage,
} from '../support/mcp-client.ts'

/**
 * Connects the stand-in loopback client through the consent screen with the
 * page's session, leaving "It can also add and edit" as it comes (off),
 * and returns its access token.
 */
async function connectReadOnly(
  page: Page,
  request: APIRequestContext,
  baseURL: string,
  redirectUri: string,
  callback: Promise<URL>
): Promise<string> {
  const registered = await request.post('/api/oauth/register', {
    data: {
      client_name: 'E2E tool',
      redirect_uris: [redirectUri],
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
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'e2e-write',
    resource: `${baseURL}/mcp`,
  })
  await page.goto(`/api/oauth/authorize?${authorize}`)
  await expect(page).toHaveURL(/\/connect\?request=mm_rq_/)
  await expect(page.getByTestId('connect.write').locator('input[type=checkbox]')).not.toBeChecked()
  await expect(page.getByTestId('connect.access')).toContainText('Read only')
  await page.getByTestId('connect.approve').click()

  const code = (await callback).searchParams.get('code')
  expect(code).toMatch(/^mm_ac_/)
  const exchanged = await request.post('/api/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      code: code as string,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: `${baseURL}/mcp`,
    },
  })
  expect(exchanged.status(), await exchanged.text()).toBe(200)
  const tokens = (await exchanged.json()) as { access_token: string; scope: string }
  expect(tokens.scope).toBe('read')
  return tokens.access_token
}

test.describe('journey: letting an assistant add and edit (MCP write)', () => {
  test('writing works only while the person keeps it switched on in Settings > Connections', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    await signUpOwner(context, { fullName: 'Alex Example' })
    const accounts = await context.request.get('/api/v1/accounts')
    expect(accounts.ok(), await accounts.text()).toBe(true)
    const accountList = (await accounts.json()) as { data: { id: number }[] }
    const accountId = accountList.data[0]?.id
    expect(accountId).toBeTruthy()

    const listener = await loopbackListener()
    try {
      const token = await connectReadOnly(
        page,
        request,
        baseURL as string,
        listener.redirectUri,
        listener.callback
      )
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
      const addTransaction = async () => {
        const answer = await mcp(request, token, {
          id: callId++,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: {
              clientId: randomUUID(),
              kind: 'expense',
              date: new Date().toISOString().slice(0, 10),
              accountId,
              amountCents: 1250,
              currencyCode: 'AUD',
              payee: 'Corner bakery',
            },
          },
        })
        expect(answer.status(), await answer.text()).toBe(200)
        return rpcMessage(await answer.text()).result
      }

      // 1. Read only (the default): a write tool is refused and says where to change it.
      const refused = await addTransaction()
      expect(refused?.isError).toBe(true)
      expect(resultText(refused)).toContain('Settings > Connections')
      // It quotes the switch by the label the person sees.
      expect(resultText(refused)).toContain('"It can also add and edit"')

      // 2. Settings > Connections: switching writing on asks first.
      await page.goto('/settings')
      const section = page.getByTestId('settings.connections')
      const row = section.locator('[data-testid^="connections.item."]').filter({
        hasText: 'E2E tool',
      })
      await expect(row.getByTestId('connections.access')).toHaveText('Can only read')
      const writeSwitch = row.getByTestId('connections.write').locator('input[type=checkbox]')
      await expect(writeSwitch).not.toBeChecked()
      await writeSwitch.click()
      // The box stays unticked until the person confirms.
      await expect(page.getByTestId('confirm.yes')).toBeVisible()
      await expect(page.locator('.mm-sheet-panel h2')).toHaveText('Allow adding and editing?')
      await expect(page.getByTestId('confirm.body')).toContainText(
        'It can never delete anything or change passwords, email, sign-in, connections or people.'
      )
      await expect(writeSwitch).not.toBeChecked()
      await page.getByTestId('confirm.yes').click()
      await expect(row.getByTestId('connections.access')).toHaveText('Can read and edit')
      await expect(writeSwitch).toBeChecked()

      // 3. The same token now adds the movement.
      const added = await addTransaction()
      expect(added?.isError, resultText(added)).toBeFalsy()
      const output = added?.structuredContent as { added: boolean; transaction: { id: number } }
      expect(output.added).toBe(true)

      // 4. Its detail says which assistant added it (a local program: its own name).
      await page.goto(`/transactions/${output.transaction.id}`)
      await expect(page.getByTestId('transactions.edit.addedWith')).toHaveText(
        'Added with E2E tool'
      )

      // 5. A movement the person typed and the assistant only tagged says "changed".
      const typed = await context.request.post('/api/v1/transactions', {
        headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
        data: {
          accountId,
          kind: 'expense',
          date: '2026-01-15',
          amountCents: 4300,
          payee: 'Cinema',
        },
      })
      expect(typed.status(), await typed.text()).toBe(201)
      const typedId = ((await typed.json()) as { data: { id: number } }).data.id
      const tagged = await mcp(request, token, {
        id: callId++,
        method: 'tools/call',
        params: {
          name: 'tag_transactions',
          arguments: { transactionIds: [typedId], add: ['date night'] },
        },
      })
      const tagResult = rpcMessage(await tagged.text()).result
      expect(tagResult?.isError, resultText(tagResult)).toBeFalsy()
      await page.goto(`/transactions/${typedId}`)
      await expect(page.getByTestId('transactions.edit.changedWith')).toHaveText(
        /^\s*Changed with E2E tool on \d+ [A-Z][a-z]+ \d{4}\s*$/
      )
      await expect(page.getByTestId('transactions.edit.addedWith')).toHaveCount(0)

      // 6. Switching it off needs no confirmation, and the next write is refused.
      await page.goto('/settings')
      await expect(writeSwitch).toBeChecked()
      await writeSwitch.click()
      await expect(row.getByTestId('connections.access')).toHaveText('Can only read')
      await expect(writeSwitch).not.toBeChecked()
      await expect(page.getByTestId('confirm.yes')).toHaveCount(0)

      const refusedAgain = await addTransaction()
      expect(refusedAgain?.isError).toBe(true)
      expect(resultText(refusedAgain)).toContain('Settings > Connections')
    } finally {
      listener.server.close()
    }
  })
})

/** Who may be asking: each kind of client puts different lines on the screen. */
const ASKING = [
  { who: 'Claude', redirectUri: 'https://claude.ai/api/mcp/auth_callback' },
  { who: 'an unknown host', redirectUri: 'https://assistant.example.com/callback' },
]

test.describe('consent screen at 390 x 844', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  for (const locale of ['es', 'en'] as const) {
    for (const { who, redirectUri } of ASKING) {
      test(`Allow and Cancel always show, every fact scrolls clear of them (${locale}, ${who})`, async ({
        page,
        context,
        request,
      }) => {
        await signUpOwner(context, { locale, fullName: 'Alex Example' })
        await page.goto(await parkedRequest(request, redirectUri, 'Assistant'))
        const writeSwitch = page.getByTestId('connect.write').locator('input[type=checkbox]')
        const importSwitch = page.getByTestId('connect.import').locator('input[type=checkbox]')
        const answers = [page.getByTestId('connect.approve'), page.getByTestId('connect.cancel')]
        const bar = page.getByTestId('connect.actions')
        /** Whether a part ends above the bar with the two answers (never hidden under it). */
        const clearOfBar = async (testId: string) => {
          const part = await page.getByTestId(testId).boundingBox()
          const top = await bar.boundingBox()
          return part!.y + part!.height <= top!.y
        }

        // With two switches and their hints the facts are longer than one
        // screen: they scroll above the bar, and both answers never move.
        for (const [write, imports] of [
          [false, false],
          [true, false],
          [false, true],
          [true, true],
        ] as const) {
          await writeSwitch.setChecked(write)
          await importSwitch.setChecked(imports)

          await page.evaluate(() => window.scrollTo(0, 0))
          await expect(page.getByTestId('connect.who')).toBeInViewport({ ratio: 1 })
          for (const answer of answers) {
            await expect(answer).toBeInViewport({ ratio: 1 })
          }

          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
          for (const fact of ['connect.writeHint', 'connect.importHint', 'connect.account']) {
            await expect(page.getByTestId(fact)).toBeInViewport({ ratio: 1 })
            await expect.poll(() => clearOfBar(fact)).toBe(true)
          }
          for (const answer of answers) {
            await expect(answer).toBeInViewport({ ratio: 1 })
          }
        }

        // A shorter screen scrolls the facts above the bar; both answers stay.
        await page.setViewportSize({ width: 390, height: 664 })
        await expect(page.getByTestId('connect.approve')).toBeInViewport({ ratio: 1 })
        await expect(page.getByTestId('connect.cancel')).toBeInViewport({ ratio: 1 })
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        await expect
          .poll(async () => {
            const account = await page.getByTestId('connect.account').boundingBox()
            const bar = await page.getByTestId('connect.actions').boundingBox()
            return account!.y + account!.height <= bar!.y
          })
          .toBe(true)
      })
    }
  }
})
