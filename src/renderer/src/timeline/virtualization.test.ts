import { describe, expect, it } from 'vitest'
import type { VideoClip } from '@shared/types/document'
import { clipIntersectsRange, visibleTimeRange } from './virtualization'

const clip = (start: number, end: number): VideoClip => ({
  id: `clip-${start}`,
  assetId: 'asset',
  start,
  inPoint: 0,
  outPoint: end - start
})

describe('timeline virtualization', () => {
  it('converts the scroll viewport into a buffered timeline range', () => {
    expect(visibleTimeRange(1144, 1000, 144, 100, 200)).toEqual({ start: 8, end: 22 })
  })

  it('keeps clips touching either visible boundary', () => {
    const range = { start: 10, end: 20 }
    expect(clipIntersectsRange(clip(4, 10), range)).toBe(true)
    expect(clipIntersectsRange(clip(20, 24), range)).toBe(true)
    expect(clipIntersectsRange(clip(21, 24), range)).toBe(false)
  })
})
