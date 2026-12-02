import { describe, expect, it } from 'vitest'
import { computePosition, parsePlacement } from './position'

const viewport = { width: 1366, height: 768 }

describe('computePosition', () => {
  it('opens above a button at the bottom of the window', () => {
    const anchor = { left: 100, top: 700, width: 80, height: 32 }
    const result = computePosition(anchor, { width: 224, height: 260 }, viewport, 'top-start')
    expect(result.side).toBe('top')
    expect(result.y).toBe(700 - 6 - 260)
    expect(result.x).toBe(100)
  })

  it('flips to the other side when the preferred one has no room', () => {
    const anchor = { left: 100, top: 20, width: 80, height: 32 }
    const result = computePosition(anchor, { width: 200, height: 300 }, viewport, 'top-start')
    expect(result.side).toBe('bottom')
    expect(result.y).toBe(20 + 32 + 6)
  })

  it('keeps the layer inside the right edge', () => {
    const anchor = { left: 1300, top: 700, width: 60, height: 32 }
    const result = computePosition(anchor, { width: 520, height: 200 }, viewport, 'top-start')
    expect(result.x).toBe(1366 - 520 - 8)
  })

  it('limits the height to the room left and reports it', () => {
    const anchor = { left: 10, top: 300, width: 60, height: 32 }
    const result = computePosition(anchor, { width: 200, height: 900 }, viewport, 'top-start')
    expect(result.side).toBe('bottom')
    expect(result.maxHeight).toBe(768 - 332 - 6 - 8)
    expect(result.y).toBe(338)
  })

  it('centers and aligns to the end', () => {
    const anchor = { left: 500, top: 400, width: 100, height: 30 }
    expect(computePosition(anchor, { width: 60, height: 20 }, viewport, 'top').x).toBe(520)
    expect(computePosition(anchor, { width: 60, height: 20 }, viewport, 'bottom-end').x).toBe(540)
  })

  it('places sideways layers and flips them', () => {
    const anchor = { left: 1300, top: 400, width: 40, height: 30 }
    const result = computePosition(anchor, { width: 200, height: 100 }, viewport, 'right')
    expect(result.side).toBe('left')
    expect(result.x).toBe(1300 - 6 - 200)
  })

  it('parses placements', () => {
    expect(parsePlacement('top')).toEqual({ side: 'top', align: 'center' })
    expect(parsePlacement('left-end')).toEqual({ side: 'left', align: 'end' })
  })
})
