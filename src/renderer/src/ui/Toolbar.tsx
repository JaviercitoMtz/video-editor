import { useLayoutEffect, useRef, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from './dom'

const ITEMS = 'button, [role="button"], select, input, summary, a[href], [data-toolbar-item]'

function items(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(ITEMS)].filter(
    (element) =>
      !(element as HTMLButtonElement).disabled &&
      element.getClientRects().length > 0 &&
      // Items of a nested toolbar belong to that toolbar.
      element.closest('[role="toolbar"]') === root
  )
}

function isTextEntry(element: HTMLElement): boolean {
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true
  if (!(element instanceof HTMLInputElement)) return false
  return !['button', 'checkbox', 'radio', 'submit', 'reset'].includes(element.type)
}

export interface ToolbarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'role'> {
  /** Accessible name of the toolbar, in Spanish (glossary). */
  label: string
  children: ReactNode
}

/**
 * role="toolbar" with one Tab stop (roving tabindex). Arrow keys, Home and End
 * move between items; fields and sliders keep their own arrow keys.
 */
export function Toolbar({ label, className, children, onKeyDown, onFocus, ...rest }: ToolbarProps) {
  const ref = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const apply = (): void => {
      const list = items(root)
      if (!active.current || !list.includes(active.current)) active.current = list[0] ?? null
      for (const element of list) element.tabIndex = element === active.current ? 0 : -1
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden'] })
    return () => observer.disconnect()
  }, [])

  const focusItem = (element: HTMLElement | undefined): void => {
    if (!element || !ref.current) return
    for (const item of items(ref.current)) item.tabIndex = item === element ? 0 : -1
    active.current = element
    element.focus()
  }

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={label}
      aria-orientation="horizontal"
      className={cx('flex items-center gap-1.5', className)}
      onFocus={(event) => {
        const root = ref.current
        const target = event.target as HTMLElement
        if (root && items(root).includes(target)) {
          for (const item of items(root)) item.tabIndex = item === target ? 0 : -1
          active.current = target
        }
        onFocus?.(event)
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        onKeyDown?.(event)
        const root = ref.current
        const target = event.target as HTMLElement
        if (event.defaultPrevented || !root || isTextEntry(target)) return
        const list = items(root)
        const index = list.indexOf(target)
        if (index < 0) return
        const keys: Record<string, number> = {
          ArrowRight: (index + 1) % list.length,
          ArrowLeft: (index - 1 + list.length) % list.length,
          Home: 0,
          End: list.length - 1
        }
        if (!(event.key in keys)) return
        event.preventDefault()
        focusItem(list[keys[event.key]])
      }}
      {...rest}
    >
      {children}
    </div>
  )
}

/** Vertical divider between groups of a toolbar. */
export function ToolbarSeparator({ className }: { className?: string }) {
  return <div role="separator" aria-orientation="vertical" className={cx('mx-1 h-5 w-px shrink-0 bg-line2', className)} />
}
