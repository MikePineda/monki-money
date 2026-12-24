import { test } from '@japa/runner'
import { reportWindow } from '#domain/reports/report_window'

test.group('Reports: date window', () => {
  test('the default window is the six months ending with the current one', ({ assert }) => {
    assert.deepEqual(reportWindow({}, '2026-10'), { from: '2026-05-01', to: '2026-10-31' })
  })

  test('a month wins over from and to', ({ assert }) => {
    assert.deepEqual(reportWindow({ month: '2026-02', from: '2025-01-01' }, '2026-10'), {
      from: '2026-02-01',
      to: '2026-02-28',
    })
  })

  test('from and to are taken as given, a missing end from the default window', ({ assert }) => {
    assert.deepEqual(reportWindow({ from: '2026-01-15', to: '2026-03-03' }, '2026-10'), {
      from: '2026-01-15',
      to: '2026-03-03',
    })
    assert.deepEqual(reportWindow({ from: '2026-01-15' }, '2026-10'), {
      from: '2026-01-15',
      to: '2026-10-31',
    })
    assert.deepEqual(reportWindow({ to: '2026-03-03' }, '2026-10'), {
      from: '2025-10-01',
      to: '2026-03-03',
    })
  })
})
