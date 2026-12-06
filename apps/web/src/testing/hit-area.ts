/**
 * True when a control smaller than its 44px tap target reaches it through an
 * invisible `::before` hit area (DESIGN.md, Tap targets): positioned, with an
 * empty absolutely placed pseudo-element pushed out by a negative inset.
 * jsdom has no layout, so the spec checks the classes that draw it.
 */
export function hasHitArea(element: Element | null | undefined): boolean {
  if (!element) {
    return false
  }
  const classes = [...element.classList]
  return (
    classes.includes('relative') &&
    classes.includes('before:absolute') &&
    classes.includes("before:content-['']") &&
    classes.some((name) => /^before:-inset(-[xy])?-/.test(name))
  )
}
