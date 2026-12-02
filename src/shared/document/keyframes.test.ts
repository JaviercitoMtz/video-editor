import { describe, it, expect } from 'vitest'
import { sampleClipProps, piecewiseExpr, varies } from './keyframes'
import type { VideoClip, Keyframe } from '../types/document'

const kf = (t: number, patch: Partial<Keyframe> = {}): Keyframe => ({
  t,
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  opacity: 1,
  ...patch
})

function clipWith(keyframes: Keyframe[]): VideoClip {
  return { id: 'c', assetId: 'a', start: 0, inPoint: 0, outPoint: 10, keyframes }
}

describe('sampleClipProps', () => {
  it('falls back to the static transform without keyframes', () => {
    const clip: VideoClip = {
      id: 'c', assetId: 'a', start: 0, inPoint: 0, outPoint: 10,
      transform: { x: 5, y: -5, scale: 2, rotation: 90 }, opacity: 0.5
    }
    expect(sampleClipProps(clip, 3)).toEqual({ x: 5, y: -5, scale: 2, rotation: 90, opacity: 0.5 })
  })

  it('interpolates linearly between keyframes', () => {
    const clip = clipWith([kf(0, { x: 0, scale: 1 }), kf(2, { x: 100, scale: 3 })])
    const mid = sampleClipProps(clip, 1)
    expect(mid.x).toBe(50)
    expect(mid.scale).toBe(2)
  })

  it('holds before the first and after the last keyframe', () => {
    const clip = clipWith([kf(1, { x: 10 }), kf(2, { x: 20 })])
    expect(sampleClipProps(clip, 0).x).toBe(10)
    expect(sampleClipProps(clip, 5).x).toBe(20)
  })
})

describe('piecewiseExpr', () => {
  it('emits a constant for a single point', () => {
    expect(piecewiseExpr([{ t: 1, v: 7 }])).toBe('7')
  })

  it('builds hold-lerp-hold for two points', () => {
    const e = piecewiseExpr([{ t: 1, v: 0 }, { t: 3, v: 10 }])
    expect(e).toBe('if(lt(t,1),0,if(lt(t,3),(0+10*(t-1)/2),10))')
  })

  it('uses the geq time variable when asked', () => {
    expect(piecewiseExpr([{ t: 0, v: 1 }, { t: 1, v: 0 }], 'T')).toContain('lt(T,')
  })
})

describe('varies', () => {
  it('detects constant vs changing properties', () => {
    const kfs = [kf(0, { x: 5 }), kf(1, { x: 5, scale: 2 })]
    expect(varies(kfs, 'x')).toBe(false)
    expect(varies(kfs, 'scale')).toBe(true)
  })
})
