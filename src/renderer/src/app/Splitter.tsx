import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { cx } from '@renderer/ui'

export interface SplitterProps {
  /** Accessible name, e.g. «Ancho del panel izquierdo». */
  label: string
  /** 'vertical' splits columns (drag left/right); 'horizontal' splits rows. */
  orientation: 'vertical' | 'horizontal'
  value: number
  min: number
  max: number
  /** Step for the arrow keys; Shift multiplies it by four. */
  step: number
  /** Spoken value, e.g. «320 píxeles». */
  valueText: string
  /**
   * Converts a pointer movement in px (right or down positive) into the new
   * value, from the value the drag started at.
   */
  fromDrag: (start: number, deltaPx: number) => number
  onChange: (value: number) => void
}

/**
 * Draggable border between two regions: role="separator", focusable, arrows
 * move it (Shift = ×4), Home/End jump to the limits. The 9 px hit area
 * overlaps both neighbours by 4 px, so the layout only pays for the 1 px line.
 */
export function Splitter({ label, orientation, value, min, max, step, valueText, fromDrag, onChange }: SplitterProps) {
  const drag = useRef<{ start: number; origin: number } | null>(null)
  const vertical = orientation === 'vertical'
  const clamp = (next: number): number => Math.min(max, Math.max(min, next))

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus()
    drag.current = { start: value, origin: vertical ? event.clientX : event.clientY }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return
    const delta = (vertical ? event.clientX : event.clientY) - drag.current.origin
    onChange(clamp(fromDrag(drag.current.start, delta)))
  }
  const end = (): void => {
    drag.current = null
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const amount = step * (event.shiftKey ? 4 : 1)
    // The value grows with ArrowRight/ArrowDown only if dragging that way
    // grows it too; fromDrag tells us the direction.
    const grows = fromDrag(value, 1) >= value
    const forward = vertical ? 'ArrowRight' : 'ArrowDown'
    const backward = vertical ? 'ArrowLeft' : 'ArrowUp'
    let next: number | null = null
    if (event.key === forward) next = value + (grows ? amount : -amount)
    else if (event.key === backward) next = value + (grows ? -amount : amount)
    else if (event.key === 'Home') next = min
    else if (event.key === 'End') next = max
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    onChange(clamp(next))
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuetext={valueText}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      className={cx(
        'group/splitter relative z-30 flex shrink-0 touch-none items-center justify-center',
        vertical ? '-mx-1 w-[9px] cursor-col-resize self-stretch' : '-my-1 h-[9px] cursor-row-resize'
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          'pointer-events-none bg-line group-hover/splitter:bg-acc/60 group-focus-visible/splitter:bg-acc',
          vertical ? 'h-full w-px' : 'h-px w-full'
        )}
      />
    </div>
  )
}
