import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import ffmpeg from 'ffmpeg-static'
import { keyframeAtPlayhead, sampleClipProps, piecewiseExpr, varies } from './keyframes'
import { createProject, findClip, upsertKeyframe } from './ops'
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

  it.each([
    ['linear', 0.5, 0.25],
    ['ease-in', 0.25, 0.0625],
    ['ease-out', 0.75, 0.4375],
    ['ease-in-out', 0.5, 0.15625]
  ] as const)('uses the outgoing %s curve monotonically for all properties', (ease, mid, quarter) => {
    const clip = clipWith([
      kf(1, { ease }),
      kf(3, { x: 1, y: -8, scale: 3, rotation: 90, opacity: 0 })
    ])
    expect(sampleClipProps(clip, 1).x).toBe(0)
    expect(sampleClipProps(clip, 3).x).toBe(1)
    expect(sampleClipProps(clip, 1.5).x).toBe(quarter)
    expect(sampleClipProps(clip, 2)).toEqual({
      x: mid, y: -8 * mid, scale: 1 + 2 * mid, rotation: 90 * mid, opacity: 1 - mid
    })
    const values = Array.from({ length: 101 }, (_, i) => sampleClipProps(clip, 1 + i / 50).x)
    expect(values).toEqual([...values].sort((a, b) => a - b))
  })

  it('preserves easing on playhead upserts within half a frame but not on insertion', () => {
    const doc = createProject({ name: 'Edit', width: 320, height: 180, fps: 30 })
    const clip = clipWith([kf(1.01, { ease: 'ease-out' }), kf(3, { x: 80 })])
    doc.tracks = [{ id: 'video', kind: 'video', clips: [clip] }]
    const frame = keyframeAtPlayhead(clip, 1, doc.canvas.fps)
    const edited = upsertKeyframe(doc, clip.id, { ...frame, x: 12 })
    expect((findClip(edited, clip.id)!.clip as VideoClip).keyframes).toEqual([
      kf(1, { ease: 'ease-out', x: 12 }), kf(3, { x: 80 })
    ])
    expect(keyframeAtPlayhead(clip, 2, doc.canvas.fps)).not.toHaveProperty('ease')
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

  it('matches preview samples across mixed curves and holds in the FFmpeg expression evaluator', () => {
    const frames = [
      kf(0.5, { x: 1, ease: 'ease-in' }), kf(1.5, { x: -3, ease: 'ease-out' }),
      kf(2, { x: 8, ease: 'ease-in-out' }), kf(3.5, { x: 0 }), kf(4, { x: 2 })
    ]
    const clip = clipWith(frames)
    const expr = piecewiseExpr(frames.map(({ t, x, ease }) => ({ t, v: x, ease })))
    // aevalsrc exposes FFmpeg's expression results as doubles without pixel rounding.
    const samples = execFileSync(ffmpeg!, [
      '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=32:d=5`, '-f', 'f64le', 'pipe:1'
    ], { windowsHide: true })
    expect(samples).toHaveLength(5 * 32 * 8)
    for (let i = 0; i < 5 * 32; i++) {
      expect(samples.readDoubleLE(i * 8)).toBeCloseTo(sampleClipProps(clip, i / 32).x, 12)
    }
  })
})

describe('varies', () => {
  it('detects constant vs changing properties', () => {
    const kfs = [kf(0, { x: 5 }), kf(1, { x: 5, scale: 2 })]
    expect(varies(kfs, 'x')).toBe(false)
    expect(varies(kfs, 'scale')).toBe(true)
  })
})
