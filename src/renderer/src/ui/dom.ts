// Small DOM helpers shared by the primitives: class joining, tabbable
// elements and the stack of open layers that decides who handles Escape.

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

const TABBABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]'
].join(',')

function visible(element: HTMLElement): boolean {
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden'
}

/** Elements reachable with Tab inside `root`, in document order. */
export function tabbables(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) => element.tabIndex >= 0 && !element.closest('[inert]') && visible(element)
  )
}

/** Moves focus to the first tabbable element after (or before) `from`, skipping `exclude`. */
export function focusNextAfter(from: HTMLElement, backwards: boolean, exclude?: HTMLElement | null): void {
  const all = tabbables(document).filter((element) => !exclude?.contains(element))
  const index = all.indexOf(from)
  if (index < 0) return
  all[backwards ? index - 1 : index + 1]?.focus()
}

// Open popovers, menus and dialogs register here; only the top one reacts to
// Escape, so a menu inside a popover closes first and the popover stays open.
const layers: symbol[] = []

export function pushLayer(): symbol {
  const token = Symbol('layer')
  layers.push(token)
  return token
}

export function popLayer(token: symbol): void {
  const index = layers.indexOf(token)
  if (index >= 0) layers.splice(index, 1)
}

export function isTopLayer(token: symbol): boolean {
  return layers[layers.length - 1] === token
}

export function hasOpenLayer(): boolean {
  return layers.length > 0
}
