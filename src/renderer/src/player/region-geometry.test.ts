import { describe, expect, it } from 'vitest'
import { isCensorshipRegion } from '@shared/document/censorship'
import {
  MIN_REGION_SIZE,
  REGION_HANDLES,
  clampRect,
  moveRect,
  normToView,
  nudgeRect,
  rectFromPoints,
  regionLabel,
  resizeRect,
  viewToNorm
} from './region-geometry'

const base = { x: 0.2, y: 0.3, width: 0.4, height: 0.2 }
const valid = (r: { x: number; y: number; width: number; height: number }) =>
  isCensorshipRegion({ mode: 'pixelate', ...r })

describe('region geometry', () => {
  it('moves without changing the size and stops at the canvas edges', () => {
    expect(moveRect(base, 0.1, -0.1)).toEqual({ x: 0.3, y: 0.2, width: 0.4, height: 0.2 })
    expect(moveRect(base, 5, 5)).toEqual({ x: 0.6, y: 0.8, width: 0.4, height: 0.2 })
    expect(moveRect(base, -5, -5)).toEqual({ x: 0, y: 0, width: 0.4, height: 0.2 })
  })

  it('resizes from each handle keeping the opposite edges', () => {
    expect(resizeRect(base, 'se', 0.1, 0.1)).toEqual({ x: 0.2, y: 0.3, width: 0.5, height: 0.3 })
    expect(resizeRect(base, 'nw', 0.1, 0.1)).toEqual({ x: 0.3, y: 0.4, width: 0.3, height: 0.1 })
    expect(resizeRect(base, 'n', 0.3, -0.1)).toEqual({ x: 0.2, y: 0.2, width: 0.4, height: 0.3 })
    expect(resizeRect(base, 'w', -0.1, 0.4)).toEqual({ x: 0.1, y: 0.3, width: 0.5, height: 0.2 })
  })

  it('never leaves the canvas nor collapses below the minimum size', () => {
    for (const handle of REGION_HANDLES) {
      for (const [dx, dy] of [[5, 5], [-5, -5], [5, -5], [-5, 5]]) {
        const next = resizeRect(base, handle, dx, dy)
        expect(valid(next)).toBe(true)
        expect(next.width).toBeGreaterThanOrEqual(MIN_REGION_SIZE)
        expect(next.height).toBeGreaterThanOrEqual(MIN_REGION_SIZE)
      }
    }
    // Dragging an edge past the opposite one stops at the minimum, not flips.
    expect(resizeRect(base, 'e', -1, 0)).toEqual({ x: 0.2, y: 0.3, width: MIN_REGION_SIZE, height: 0.2 })
    expect(resizeRect(base, 'n', 0, 1)).toEqual({ x: 0.2, y: 0.49, width: 0.4, height: MIN_REGION_SIZE })
  })

  it('clamps invalid rectangles into the canvas', () => {
    expect(clampRect({ x: 0.9, y: -0.2, width: 0.3, height: 0 })).toEqual({ x: 0.7, y: 0, width: 0.3, height: MIN_REGION_SIZE })
    expect(clampRect({ x: 0, y: 0, width: 3, height: 2 })).toEqual({ x: 0, y: 0, width: 1, height: 1 })
  })

  it('traces a rectangle in any direction and clips it to the canvas', () => {
    expect(rectFromPoints(0.6, 0.5, 0.2, 0.1)).toEqual({ x: 0.2, y: 0.1, width: 0.4, height: 0.4 })
    expect(rectFromPoints(-0.5, 0.5, 0.5, 1.7)).toEqual({ x: 0, y: 0.5, width: 0.5, height: 0.5 })
    const dot = rectFromPoints(0.999, 0.999, 0.999, 0.999)
    expect(valid(dot)).toBe(true)
    expect(dot).toEqual({ x: 0.99, y: 0.99, width: MIN_REGION_SIZE, height: MIN_REGION_SIZE })
  })

  it('nudges with arrows and resizes with Alt+arrows', () => {
    expect(nudgeRect(base, 'ArrowRight', 0.01, false)).toEqual({ ...base, x: 0.21 })
    expect(nudgeRect(base, 'ArrowUp', 0.05, false)).toEqual({ ...base, y: 0.25 })
    expect(nudgeRect(base, 'ArrowRight', 0.01, true)).toEqual({ ...base, width: 0.41 })
    expect(nudgeRect(base, 'ArrowUp', 0.01, true)).toEqual({ ...base, height: 0.19 })
    expect(nudgeRect({ ...base, x: 0.6 }, 'ArrowRight', 0.05, false)).toEqual({ ...base, x: 0.6 })
    expect(nudgeRect(base, 'Enter', 0.01, false)).toBeNull()
  })

  it('converts between viewer pixels and normalized coordinates', () => {
    const view = { width: 270, height: 480 }
    expect(viewToNorm(135, 120, view)).toEqual({ x: 0.5, y: 0.25 })
    expect(normToView(base, view)).toEqual({ left: 54, top: 144, width: 108, height: 96 })
    const back = viewToNorm(54 + 108, 144 + 96, view)
    expect(back.x).toBeCloseTo(0.6)
    expect(back.y).toBeCloseTo(0.5)
    expect(viewToNorm(10, 10, { width: 0, height: 0 })).toEqual({ x: 0, y: 0 })
  })

  it('names the zone in Spanish for assistive technology', () => {
    expect(regionLabel({ x: 0.2, y: 0.3, width: 0.405, height: 0.2 }))
      .toBe('Zona de censura: izquierda 20 %, arriba 30 %, ancho 40,5 %, alto 20 %')
  })
})
