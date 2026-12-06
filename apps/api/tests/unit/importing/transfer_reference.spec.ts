import { test } from '@japa/runner'
import { internalTransferReference } from '#importers/nab/transfer_reference'

test.group('Importing / NAB internal transfer reference', () => {
  test('test_the_reference_is_the_token_after_online_on_both_sides_of_a_transfer', ({ assert }) => {
    assert.equal(internalTransferReference('ONLINE A1234567890 Rainy day'), 'A1234567890')
    assert.equal(
      internalTransferReference('ONLINE B0000000001 Linked Acc Trns SMITH JO'),
      'B0000000001'
    )
    assert.equal(internalTransferReference('ONLINE C9999999999'), 'C9999999999')
  })

  test('test_the_reference_tolerates_case_and_extra_spaces', ({ assert }) => {
    assert.equal(internalTransferReference('  online   a1234567890   Bills'), 'A1234567890')
    assert.equal(internalTransferReference('Online\tB1234567890\tGift'), 'B1234567890')
  })

  test('test_other_shapes_carry_no_reference', ({ assert }) => {
    for (const details of [
      '',
      'INTEREST PAID',
      'DEFT PAYMENTS RENT 0010',
      'INTERNET TRANSFER A2000002006 Everyday to savings',
      'V1111 07/02 FRESHCO MARKET NORTHVALE 7000002090',
      'ONLINE A123456789 too short',
      'ONLINE A12345678901 too long',
      'ONLINE 12345678901 no letter',
      'ONLINE AB123456789 two letters',
      'PAYMENT ONLINE A1234567890 not first',
      'ONLINEA1234567890 glued',
    ]) {
      assert.isNull(internalTransferReference(details), details)
    }
  })
})
