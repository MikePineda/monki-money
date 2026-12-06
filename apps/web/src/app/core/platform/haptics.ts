/**
 * The short haptic pulse (DESIGN.md, Motion): a save, and the two
 * celebrated moments (a goal reached, an import finished). Nothing where
 * the device cannot vibrate.
 */
export function hapticPulse(window: Window): void {
  if ('vibrate' in window.navigator) {
    window.navigator.vibrate(10)
  }
}
