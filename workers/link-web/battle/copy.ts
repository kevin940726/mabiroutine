/** True when `text` is on the clipboard. `field` shows it, and ends up selected when it is not. Call it while the click counts. */
export async function copyText(text: string | Promise<string>, field: () => HTMLInputElement | null): Promise<boolean> {
  const blob = Promise.resolve(text).then((t) => new Blob([t], { type: 'text/plain' }))
  blob.catch(() => {}) // the caller hears of it from `text`
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
    return true
  } catch {
    await text
    // Nothing else is allowed to a page without an origin, in some browsers.
    await new Promise(requestAnimationFrame)
    field()?.select()
    return document.execCommand('copy')
  }
}
