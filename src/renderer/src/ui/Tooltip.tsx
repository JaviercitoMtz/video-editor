import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { cx } from './dom'
import { Kbd } from './Kbd'
import type { Placement } from './position'
import { useFloating } from './useFloating'

export interface TooltipProps {
  /** Text of the tooltip: the action name, or why the control is disabled. */
  content: ReactNode
  /** Shortcut shown as «Nombre (Atajo)». */
  shortcut?: string
  placement?: Placement
  /**
   * Link the tooltip to the control with aria-describedby. Use it when the
   * tooltip adds information (a disabled reason). Leave it off when the text
   * repeats the control's accessible name.
   */
  describe?: boolean
  /** Hover delay in ms. Keyboard focus shows it at once. */
  delay?: number
  /** Classes for the inline wrapper that receives hover and focus. */
  className?: string
  children: ReactElement<{ 'aria-describedby'?: string }>
}

/**
 * Shows on hover and on keyboard focus, never takes focus, closes with Escape,
 * on pointer down and when the pointer or focus leaves. Rendered in a portal.
 */
export function Tooltip({
  content,
  shortcut,
  placement = 'top',
  describe = false,
  delay = 450,
  className,
  children
}: TooltipProps) {
  const id = useId()
  const anchorRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const floating = useFloating(anchorRef, tipRef, open, placement, 6)

  const show = (now: boolean): void => {
    window.clearTimeout(timer.current)
    if (now) setOpen(true)
    else timer.current = window.setTimeout(() => setOpen(true), delay)
  }
  const hide = (): void => {
    window.clearTimeout(timer.current)
    setOpen(false)
  }

  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') hide()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [open])

  const child =
    describe && isValidElement(children)
      ? cloneElement(children, {
          'aria-describedby': cx(children.props['aria-describedby'], id) || undefined
        })
      : children

  return (
    <span
      ref={anchorRef}
      className={cx('inline-flex', className)}
      onPointerEnter={() => show(false)}
      onPointerLeave={hide}
      onPointerDown={hide}
      onFocus={(event) => {
        if ((event.target as HTMLElement).matches(':focus-visible')) show(true)
      }}
      onBlur={hide}
    >
      {child}
      {(open || describe) &&
        createPortal(
          <div
            ref={tipRef}
            id={id}
            role="tooltip"
            hidden={!open}
            style={floating.style}
            className="pointer-events-none z-tooltip flex max-w-xs items-center gap-2 rounded-md bg-tx1 px-2 py-1 text-label text-bg0 shadow-pop"
          >
            <span>{content}</span>
            {shortcut && <Kbd tone="light">{shortcut}</Kbd>}
          </div>,
          document.body
        )}
    </span>
  )
}
