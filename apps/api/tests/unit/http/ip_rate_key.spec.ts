import { test } from '@japa/runner'
import { ipRateKey } from '#services/http/ip_rate_key'

test.group('ipRateKey', () => {
  test('test_an_ipv4_address_is_its_own_key', ({ assert }) => {
    assert.equal(ipRateKey('203.0.113.7'), '203.0.113.7')
    assert.equal(ipRateKey('127.0.0.1'), '127.0.0.1')
  })

  test('test_ipv6_addresses_of_one_64_share_a_key', ({ assert }) => {
    const key = ipRateKey('2001:db8:1:2::1')
    assert.equal(key, '2001:0db8:0001:0002::/64')
    assert.equal(ipRateKey('2001:db8:1:2:ffff:ffff:ffff:ffff'), key)
    assert.equal(ipRateKey('2001:db8:1:2:aaaa::'), key)
    assert.notEqual(ipRateKey('2001:db8:1:3::1'), key)
  })

  test('test_ipv6_spellings_are_normalised ({$self})')
    .with([
      '2001:DB8:1:2::1',
      '2001:0db8:0001:0002:0000:0000:0000:0001',
      '2001:db8:1:2:0:0:0:1',
      '2001:db8:1:2::1%eth0',
      '[2001:db8:1:2::1]',
    ])
    .run(({ assert }, spelling) => {
      assert.equal(ipRateKey(spelling), '2001:0db8:0001:0002::/64')
    })

  test('test_a_leading_or_middle_double_colon_expands', ({ assert }) => {
    assert.equal(ipRateKey('::1'), '0000:0000:0000:0000::/64')
    assert.equal(ipRateKey('2001::1'), '2001:0000:0000:0000::/64')
    assert.equal(ipRateKey('::'), '0000:0000:0000:0000::/64')
  })

  test('test_an_ipv4_mapped_ipv6_address_is_the_ipv4_address ({$self})')
    .with([
      '::ffff:203.0.113.7',
      '::FFFF:203.0.113.7',
      '::ffff:cb00:7107',
      '0:0:0:0:0:ffff:cb00:7107',
    ])
    .run(({ assert }, mapped) => {
      assert.equal(ipRateKey(mapped), '203.0.113.7')
    })

  test('test_an_ipv6_address_with_a_dotted_tail_that_is_not_mapped_keeps_its_64', ({ assert }) => {
    assert.equal(ipRateKey('64:ff9b::203.0.113.7'), '0064:ff9b:0000:0000::/64')
  })

  test('test_anything_that_is_not_an_ip_is_kept_as_it_is', ({ assert }) => {
    assert.equal(ipRateKey('not-an-ip'), 'not-an-ip')
    assert.equal(ipRateKey(''), '')
  })
})
