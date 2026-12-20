/**
 * Copies plain text with the async Clipboard API; answers whether it
 * worked. False when the browser has no clipboard access (an old browser,
 * an insecure origin, a denied permission): the caller tells the person to
 * select and copy by hand.
 */
export async function copyText(view: Window, text: string): Promise<boolean> {
  try {
    if (!view.navigator.clipboard?.writeText) {
      return false
    }
    await view.navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
