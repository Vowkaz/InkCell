/** Copies text. A page that came over the network without encryption has no `navigator.clipboard`, and only the old way works there. */
export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  const before = document.activeElement as HTMLElement | null
  const box = document.createElement('textarea')
  box.value = text
  box.style.cssText = 'position:fixed;opacity:0'
  document.body.append(box)
  box.select()
  const done = document.execCommand('copy')
  box.remove()
  before?.focus({ preventScroll: true })
  if (!done) throw new Error('clipboard')
}
