import { test } from '@japa/runner'
import { Writable } from 'node:stream'
import loggerConfig from '#config/logger'
import { Logger } from '@adonisjs/core/logger'
import HttpExceptionHandler from '#exceptions/handler'
import { createHousehold } from '#tests/helpers/household'
import { connect, parkRequest, registerClient } from '#tests/helpers/oauth'

/** The app's configured logger (same options, hooks included), writing into memory. */
function capturedLogger() {
  const lines: string[] = []
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString())
      callback()
    },
  })
  const logger = new Logger({
    ...loggerConfig.loggers.app,
    enabled: true,
    level: 'trace',
    transport: undefined,
    destination,
  } as any)
  return { logger, text: () => lines.join('') }
}

test.group('OAuth secrets never reach the logs', () => {
  test('test_tokens_codes_and_request_ids_are_redacted_by_the_app_logger', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { tokens, clientId } = await connect(client, owner)
    const requestId = await parkRequest(client, { clientId })
    const secrets = [tokens.access_token, tokens.refresh_token, requestId, 'mm_ac_SomeCode123']
    const { logger, text } = capturedLogger()

    logger.info(`GET /connect?request=${requestId}`)
    logger.info({ url: `/api/oauth/token?code=mm_ac_SomeCode123` }, 'token request')
    logger.warn(
      { headers: { authorization: `Bearer ${tokens.access_token}` }, body: tokens },
      'mcp call'
    )
    logger.error({ err: new Error(`Cannot POST /mcp?t=${tokens.refresh_token}`) }, 'failed')

    const output = text()
    assert.include(output, 'token request')
    for (const secret of secrets) assert.notInclude(output, secret)
    assert.include(output, 'mm_at_[redacted]')
  })

  test('test_the_exception_handler_reports_through_the_redaction', async ({ client, assert }) => {
    const { client_id: clientId } = await registerClient(client)
    const requestId = await parkRequest(client, { clientId })
    const { logger, text } = capturedLogger()
    const handler = new HttpExceptionHandler()
    const error = new Error(`boom at /connect?request=${requestId}`)

    await handler.report(error, { logger, request: { id: () => undefined } } as any)

    assert.include(text(), 'boom at /connect?request=mm_rq_[redacted]')
    assert.notInclude(text(), requestId)
  })
})
