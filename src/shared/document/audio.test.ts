import { describe, expect, it } from 'vitest'
import { dbToGain, sampleScalarKeyframes, upsertScalarKeyframe } from './audio'

describe('audio automation', () => {
  it('interpolates volume keyframes', () => {
    expect(sampleScalarKeyframes([{ t: 0, value: 0 }, { t: 2, value: 1 }], 0.5, 1)).toBeCloseTo(0.25)
  })

  it('upserts a keyframe at the same timeline position', () => {
    expect(upsertScalarKeyframe([{ t: 1, value: 0.2 }], { t: 1, value: 0.8 })).toEqual([
      { t: 1, value: 0.8 }
    ])
  })

  it('converts decibels to linear gain', () => {
    expect(dbToGain(-6)).toBeCloseTo(0.501, 2)
  })
})
