import { test } from '@japa/runner'
import { canonicalInstitution } from '#domain/importing/institutions'

test.group('Importing: institution names', () => {
  test('test_every_spelling_of_nab_names_the_same_bank', ({ assert }) => {
    for (const spelling of ['NAB', ' nab ', 'National Australia Bank', 'NATIONAL AUSTRALIA BANK']) {
      assert.equal(canonicalInstitution(spelling), 'nab', spelling)
    }
  })

  test('test_other_banks_are_compared_trimmed_and_case_folded', ({ assert }) => {
    assert.equal(canonicalInstitution('  ING '), 'ing')
    assert.equal(canonicalInstitution('National Bank'), 'national bank')
    assert.equal(canonicalInstitution(null), '')
  })
})
