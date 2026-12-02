import { describe, it, expect } from 'vitest'
import { timeToPx, pxToTime, snapTime, snapMove } from './geometry'

describe('timeline geometry', () => {
  it('converts between time and pixels', () => {
    expect(timeToPx(2, 100)).toBe(200)
    expect(pxToTime(200, 100)).toBe(2)
  })

  it('guards against a zero scale', () => {
    expect(pxToTime(50, 0)).toBe(0)
  })

  it('snaps to a nearby candidate within the threshold', () => {
    expect(snapTime(2.03, [0, 2, 5], 100, 8)).toBe(2) // 3px away
  })

  it('does not snap when the candidate is too far', () => {
    expect(snapTime(2.2, [0, 2, 5], 100, 8)).toBe(2.2) // 20px away
  })

  describe('snapMove', () => {
    it('snaps the clip start to a candidate', () => {
      // 3s clip whose start lands 3px from candidate 2
      expect(snapMove(2.03, 3, [2, 10], 100, 8)).toBe(2)
    })

    it('snaps the clip end to a candidate', () => {
      // 3s clip: end at 9.97 is 3px from candidate 10 → start becomes 7
      expect(snapMove(6.97, 3, [10], 100, 8)).toBe(7)
    })

    it('prefers the closer of start/end snaps', () => {
      // start 1.96 is 4px from 2; end 4.96 is 1px from 4.97
      expect(snapMove(1.96, 3, [2, 4.97], 100, 8)).toBeCloseTo(1.97)
    })

    it('returns the raw start when nothing is in range', () => {
      expect(snapMove(5, 3, [20], 100, 8)).toBe(5)
    })
  })
})
