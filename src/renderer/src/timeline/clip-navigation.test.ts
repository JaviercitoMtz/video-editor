import { describe, expect, it } from 'vitest'
import { buildClipNavigation, navigateClip, nearestClip, tabStopClip, type NavLane } from './clip-navigation'

const lanes: NavLane[] = [
  { trackId: 'fx', clips: [] },
  {
    trackId: 'text',
    clips: [
      { id: 't3', start: 6, end: 7 },
      { id: 't1', start: 0, end: 1 },
      { id: 't2', start: 3.1, end: 4.6 }
    ]
  },
  { trackId: 'video', clips: [{ id: 'v1', start: 0, end: 5 }, { id: 'v2', start: 5, end: 9 }] },
  { trackId: 'empty', clips: [] },
  { trackId: 'audio', clips: [{ id: 'a1', start: 0, end: 9 }] }
]

const navigation = buildClipNavigation(lanes)

describe('navigateClip', () => {
  it('moves to the previous and next clip of the lane by time, not by array order', () => {
    expect(navigateClip(navigation, 't1', 'next')).toBe('t2')
    expect(navigateClip(navigation, 't2', 'next')).toBe('t3')
    expect(navigateClip(navigation, 't3', 'prev')).toBe('t2')
    expect(navigateClip(navigation, 't1', 'prev')).toBeNull()
    expect(navigateClip(navigation, 't3', 'next')).toBeNull()
  })

  it('jumps to the first and last clip of the lane', () => {
    expect(navigateClip(navigation, 't2', 'first')).toBe('t1')
    expect(navigateClip(navigation, 't2', 'last')).toBe('t3')
    expect(navigateClip(navigation, 't1', 'first')).toBeNull()
    expect(navigateClip(navigation, 't3', 'last')).toBeNull()
  })

  it('goes up or down to the clip closest in time and skips empty lanes', () => {
    expect(navigateClip(navigation, 'v2', 'up')).toBe('t3')
    expect(navigateClip(navigation, 'v1', 'up')).toBe('t1')
    expect(navigateClip(navigation, 'v2', 'down')).toBe('a1')
    expect(navigateClip(navigation, 'a1', 'up')).toBe('v1')
    expect(navigateClip(navigation, 't2', 'down')).toBe('v1')
    expect(navigateClip(navigation, 't1', 'up')).toBeNull()
    expect(navigateClip(navigation, 'a1', 'down')).toBeNull()
  })

  it('returns null for an unknown clip', () => {
    expect(navigateClip(navigation, 'missing', 'next')).toBeNull()
  })
})

describe('nearestClip', () => {
  it('prefers an overlapping clip, then the nearest start', () => {
    expect(nearestClip(lanes[1], 3.5)?.id).toBe('t2')
    expect(nearestClip(lanes[1], 5.5)?.id).toBe('t3')
    expect(nearestClip(lanes[1], 5, 9)?.id).toBe('t3')
    expect(nearestClip(lanes[1], 0, 5)?.id).toBe('t1')
    expect(nearestClip({ trackId: 'x', clips: [{ id: 'b', start: 4, end: 5 }, { id: 'a', start: 0, end: 2 }] }, 3)?.id).toBe('b')
    expect(nearestClip(lanes[0], 1)).toBeNull()
  })
})

describe('tabStopClip', () => {
  it('keeps the selected clip', () => {
    expect(tabStopClip(navigation, 'v2', { start: 0, end: 1 })).toBe('v2')
  })

  it('otherwise takes the first clip that starts in view, top lane first on a tie', () => {
    expect(tabStopClip(navigation, null, { start: 2, end: 8 })).toBe('t2')
    expect(tabStopClip(navigation, null, { start: 0, end: 8 })).toBe('t1')
    expect(tabStopClip(navigation, 'gone', { start: 5.5, end: 8 })).toBe('t3')
  })

  it('falls back to a clip that reaches into the view, then to the first clip', () => {
    expect(tabStopClip(navigation, null, { start: 7.5, end: 8 })).toBe('v2')
    expect(tabStopClip(navigation, null, { start: 20, end: 30 })).toBe('t1')
    expect(tabStopClip(buildClipNavigation([]), null, { start: 0, end: 1 })).toBeNull()
  })
})
