import { useCallback, useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'
import { computePosition, type Placement, type Side } from './position'

interface FloatingState {
  style: CSSProperties
  side: Side
}

// Before it is measured the layer waits off screen. Not visibility: hidden:
// the reduced-motion rule in index.css gives every element a 0.01 ms
// transition, so an inherited visibility is still hidden at the instant the
// layer is placed and focusing into it fails.
const HIDDEN: FloatingState = {
  style: { position: 'fixed', left: -10000, top: 0, transition: 'none' },
  side: 'bottom'
}

/**
 * Keeps a layer rendered in document.body (position: fixed) next to its
 * anchor. It measures before paint and follows scroll, resize and size
 * changes of both elements while `open` is true.
 */
export function useFloating(
  anchorRef: RefObject<HTMLElement | null>,
  floatingRef: RefObject<HTMLElement | null>,
  open: boolean,
  placement: Placement,
  offset = 6
): FloatingState {
  const [state, setState] = useState<FloatingState>(HIDDEN)

  const update = useCallback(() => {
    const anchor = anchorRef.current
    const floating = floatingRef.current
    if (!anchor || !floating) return
    const a = anchor.getBoundingClientRect()
    const result = computePosition(
      { left: a.left, top: a.top, width: a.width, height: a.height },
      { width: floating.offsetWidth, height: floating.scrollHeight },
      { width: window.innerWidth, height: window.innerHeight },
      placement,
      offset
    )
    const next: FloatingState = {
      style: {
        position: 'fixed',
        transition: 'none',
        left: Math.round(result.x),
        top: Math.round(result.y),
        maxHeight: Math.floor(result.maxHeight),
        maxWidth: Math.floor(result.maxWidth)
      },
      side: result.side
    }
    // Write the place now as well, so a layout effect that runs right after
    // (initial focus) finds the layer in place; the state keeps React in sync.
    Object.assign(floating.style, {
      left: `${next.style.left}px`,
      top: `${next.style.top}px`,
      maxHeight: `${next.style.maxHeight}px`,
      maxWidth: `${next.style.maxWidth}px`
    })
    setState((previous) => {
      const same =
        previous.side === next.side &&
        previous.style.left === next.style.left &&
        previous.style.top === next.style.top &&
        previous.style.maxHeight === next.style.maxHeight &&
        previous.style.maxWidth === next.style.maxWidth
      return same ? previous : next
    })
  }, [anchorRef, floatingRef, placement, offset])

  useLayoutEffect(() => {
    if (!open) {
      setState(HIDDEN)
      return
    }
    update()
    const observer = new ResizeObserver(update)
    if (anchorRef.current) observer.observe(anchorRef.current)
    if (floatingRef.current) observer.observe(floatingRef.current)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, update, anchorRef, floatingRef])

  return state
}
