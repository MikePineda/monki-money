import { test } from '@japa/runner'
import { moneyFormatter } from '#mcp/money'

test.group('MCP money', () => {
  test('test_amounts_are_cents_with_currency_and_a_ready_text', ({ assert }) => {
    const money = moneyFormatter('en', 'AUD')

    assert.deepEqual(money(-12_345), { cents: -12_345, currency: 'AUD', text: '-$123.45' })
    assert.deepEqual(money(0), { cents: 0, currency: 'AUD', text: '$0.00' })
  })

  test('test_the_text_follows_the_readers_locale_and_the_given_currency', ({ assert }) => {
    const money = moneyFormatter('es', 'AUD')

    assert.equal(money(123_456).text, 'AUD\u00a01,234.56')
    assert.deepEqual(money(500, 'MXN'), { cents: 500, currency: 'MXN', text: '$5.00' })
  })
})
