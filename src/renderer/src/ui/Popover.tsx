import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import { cx, focusNextAfter, isTopLayer, popLayer, pushLayer, tabbables } from './dom'
import type { Placement } from './position'
import { useFloating } from './useFloating'

export interface PopoverTriggerProps {
  ref: (element: HTMLElement | null) => void
  onClick: (event: MouseEvent<HTMLElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  'aria-expanded': boolean
  'aria-controls': string | undefined
  'aria-haspopup': 'dialog' | 'menu' | 'listbox' | 'true'
}

export interface PopoverApi {
  /** Closes the popover. `restoreFocus` (default true) returns focus to the trigger. */
  close: (restoreFocus?: boolean) => void
}

export interface PopoverProps {
  /** Render the trigger and spread the props it receives on it (usually a Button). */
  trigger: (props: PopoverTriggerProps) => ReactNode
  children: ReactNode | ((api: PopoverApi) => ReactNode)
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** Preferred side; it flips when there is no room. Default 'bottom-start'. */
  placement?: Placement
  /** Role of the floating panel. Default 'dialog' (non-modal). */
  role?: 'dialog' | 'menu' | 'listbox' | 'group'
  /** Accessible name of the panel (or use labelledBy). */
  label?: string
  labelledBy?: string
  /** Id of the panel; the trigger's aria-controls points to it. */
  id?: string
  /** Extra classes for the panel, e.g. its width. */
  className?: string
  /** Where focus goes on open: first tabbable (default), the panel, nothing, or a ref. */
  initialFocus?: 'first' | 'panel' | 'none' | RefObject<HTMLElement | null>
  /** Key handler of the panel (Menu uses it for arrow keys). */
  onPanelKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void
  /** Called on the trigger's ArrowDown/ArrowUp; Menu opens with it. */
  onTriggerArrow?: (key: 'ArrowDown' | 'ArrowUp') => void
}

/**
 * Floating panel anchored to its trigger and painted in document.body, so no
 * overflow container (a scrolling toolbar) can clip it. Escape and a click
 * outside close it; Escape returns focus to the trigger. Tab leaves the panel
 * to the control after (or before) the trigger, as if it were inline.
 */
export function Popover({
  trigger,
  children,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  placement = 'bottom-start',
  role = 'dialog',
  label,
  labelledBy,
  id,
  className,
  initialFocus = 'first',
  onPanelKeyDown,
  onTriggerArrow
}: PopoverProps) {
  const autoId = useId()
  const panelId = id ?? `popover-${autoId}`
  const [inner, setInner] = useState(defaultOpen)
  const open = openProp ?? inner
  const triggerRef = useRef<HTMLElement | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const floating = useFloating(triggerRef, panelRef, open, placement)

  const setOpen = useCallback(
    (next: boolean) => {
      if (openProp === undefined) setInner(next)
      onOpenChange?.(next)
    },
    [openProp, onOpenChange]
  )

  const close = useCallback(
    (restoreFocus = true) => {
      setOpen(false)
      if (restoreFocus) triggerRef.current?.focus()
    },
    [setOpen]
  )

  // Escape, a click outside and focus moving outside (Shift+Tab from the
  // trigger, another control) close it; only the top layer reacts, so a menu
  // opened from inside a popover closes first.
  useEffect(() => {
    if (!open) return
    const token = pushLayer()
    const inside = (target: Node): boolean =>
      Boolean(panelRef.current?.contains(target) || triggerRef.current?.contains(target))
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || !isTopLayer(token)) return
      event.preventDefault()
      close(true)
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (isTopLayer(token) && !inside(event.target as Node)) close(false)
    }
    const onFocusIn = (event: FocusEvent): void => {
      if (isTopLayer(token) && !inside(event.target as Node)) close(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      popLayer(token)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [open, close])

  // Initial focus. useFloating's layout effect (declared above) has already
  // placed the panel and made it visible.
  useLayoutEffect(() => {
    if (!open || initialFocus === 'none') return
    const panel = panelRef.current
    if (!panel) return
    if (typeof initialFocus === 'object') initialFocus.current?.focus()
    else if (initialFocus === 'panel') panel.focus()
    else (tabbables(panel)[0] ?? panel).focus()
  }, [open, initialFocus])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    onPanelKeyDown?.(event)
    if (event.defaultPrevented || event.key !== 'Tab') return
    const panel = panelRef.current
    const triggerEl = triggerRef.current
    if (!panel || !triggerEl) return
    const list = tabbables(panel)
    const first = list[0]
    const last = list[list.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || active === panel || !list.length)) {
      event.preventDefault()
      close(true)
    } else if (!event.shiftKey && (active === last || !list.length)) {
      event.preventDefault()
      close(false)
      focusNextAfter(triggerEl, false, panel)
    }
  }

  const content = typeof children === 'function' ? children({ close }) : children

  return (
    <>
      {trigger({
        ref: (element) => {
          triggerRef.current = element
        },
        onClick: () => setOpen(!open),
        onKeyDown: (event) => {
          // The panel lives at the end of <body>: Tab from the open trigger enters it.
          if (open && event.key === 'Tab' && !event.shiftKey && panelRef.current) {
            const first = tabbables(panelRef.current)[0]
            if (first) {
              event.preventDefault()
              first.focus()
            }
            return
          }
          if (onTriggerArrow && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            onTriggerArrow(event.key)
          }
        },
        'aria-expanded': open,
        'aria-controls': open ? panelId : undefined,
        'aria-haspopup': role === 'group' ? 'true' : role
      })}
      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={panelId}
            role={role}
            aria-label={label}
            aria-labelledby={labelledBy}
            tabIndex={-1}
            data-editor-shortcuts="off"
            data-side={floating.side}
            style={floating.style}
            onKeyDown={onKeyDown}
            className={cx(
              'z-popover overflow-y-auto rounded-lg border border-line2 bg-bg2 p-3 text-body text-tx1 shadow-pop outline-none focus-visible:outline-none',
              className
            )}
          >
            {content}
          </div>,
          document.body
        )}
    </>
  )
}
