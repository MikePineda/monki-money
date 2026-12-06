import { hapticPulse } from './haptics'

describe('hapticPulse', () => {
  it('test_gives_the_short_pulse_where_the_device_can_vibrate', () => {
    const vibrate = vi.fn()

    hapticPulse({ navigator: { vibrate } } as unknown as Window)

    expect(vibrate).toHaveBeenCalledWith(10)
  })

  it('test_does_nothing_where_the_device_cannot_vibrate', () => {
    expect(() => hapticPulse({ navigator: {} } as unknown as Window)).not.toThrow()
  })
})
