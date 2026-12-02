// Placement of floating layers (popover, menu, tooltip) without a library.
// Pure function: the caller measures the anchor and the layer and applies x/y
// with position: fixed. Unit-tested in position.test.ts.

export type Side = 'top' | 'bottom' | 'left' | 'right'
export type Align = 'start' | 'center' | 'end'
export type Placement = Side | `${Side}-start` | `${Side}-end`

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

export interface Position {
  x: number
  y: number
  side: Side
  align: Align
  /** Room left on the chosen side; apply it as max-height so long content scrolls. */
  maxHeight: number
  maxWidth: number
}

const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }

export function parsePlacement(placement: Placement): { side: Side; align: Align } {
  const [side, align] = placement.split('-') as [Side, Align | undefined]
  return { side, align: align ?? 'center' }
}

function room(side: Side, anchor: Box, viewport: Size, offset: number, margin: number): number {
  switch (side) {
    case 'top':
      return anchor.top - offset - margin
    case 'bottom':
      return viewport.height - (anchor.top + anchor.height) - offset - margin
    case 'left':
      return anchor.left - offset - margin
    case 'right':
      return viewport.width - (anchor.left + anchor.width) - offset - margin
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, Math.max(min, max)))
}

function alignOn(start: number, length: number, size: number, align: Align): number {
  if (align === 'start') return start
  if (align === 'end') return start + length - size
  return start + (length - size) / 2
}

/**
 * Places a floating box next to its anchor. It flips to the opposite side when
 * the preferred one lacks room and the other has more, then keeps the box
 * inside the viewport with `margin` px to spare on every edge.
 */
export function computePosition(
  anchor: Box,
  floating: Size,
  viewport: Size,
  placement: Placement = 'bottom-start',
  offset = 6,
  margin = 8
): Position {
  const preferred = parsePlacement(placement)
  const vertical = preferred.side === 'top' || preferred.side === 'bottom'
  const need = vertical ? floating.height : floating.width
  let side = preferred.side
  const here = room(side, anchor, viewport, offset, margin)
  const there = room(OPPOSITE[side], anchor, viewport, offset, margin)
  if (need > here && there > here) side = OPPOSITE[side]
  const available = Math.max(0, room(side, anchor, viewport, offset, margin))
  const align = preferred.align

  if (vertical) {
    const height = Math.min(floating.height, available)
    const y = side === 'top' ? anchor.top - offset - height : anchor.top + anchor.height + offset
    const x = clamp(
      alignOn(anchor.left, anchor.width, floating.width, align),
      margin,
      viewport.width - floating.width - margin
    )
    return { x, y, side, align, maxHeight: available, maxWidth: viewport.width - margin * 2 }
  }

  const width = Math.min(floating.width, available)
  const x = side === 'left' ? anchor.left - offset - width : anchor.left + anchor.width + offset
  const y = clamp(
    alignOn(anchor.top, anchor.height, floating.height, align),
    margin,
    viewport.height - floating.height - margin
  )
  return { x, y, side, align, maxHeight: viewport.height - margin * 2, maxWidth: available }
}
