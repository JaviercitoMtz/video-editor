export function isEditableTarget(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null
  return Boolean(element?.closest('input, textarea, select, [contenteditable="true"]'))
}

export function isInteractiveTarget(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null
  return Boolean(
    element?.closest('button, a, input, textarea, select, summary, [contenteditable="true"]')
  )
}

// Controls and dialogs own their keyboard events; timeline shortcuts must not leak.
export function ignoreEditorShortcut(event: KeyboardEvent): boolean {
  return event.defaultPrevented || isInteractiveTarget(event.target) ||
    Boolean(document.querySelector('[aria-modal="true"]')) ||
    Boolean((event.target as Element | null)?.closest?.('[data-editor-shortcuts="off"]'))
}

/**
 * Review keys (A, Alt+↑/↓, Mayús+Espacio, Intro, Supr) never act while typing,
 * inside `data-editor-shortcuts="off"`, with a modal open or in a menu or list
 * box. `onControls: false` also skips them on buttons and links, where Intro
 * and Espacio belong to the control.
 */
export function ignoreReviewShortcut(event: KeyboardEvent, onControls: boolean): boolean {
  const target = event.target instanceof Element ? event.target : null
  return event.defaultPrevented || isEditableTarget(event.target) ||
    Boolean(document.querySelector('[aria-modal="true"]')) ||
    Boolean(target?.closest('[data-editor-shortcuts="off"], [role="menu"], [role="listbox"], [role="dialog"]')) ||
    (!onControls && isInteractiveTarget(event.target))
}
