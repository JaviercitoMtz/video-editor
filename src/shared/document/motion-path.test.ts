import { describe, expect, it } from 'vitest'
import type { CensorshipRegion, TextClip, VideoClip } from '../types/document'
import { editRegion, freezeRegion, regionAt, removeRegionPoint, textOffsetAt, trimRegion, trimTextMotion } from './motion-path'
import { trackingPatch, trackingWindow } from './motion-tracking'
import { sampleClipProps } from './keyframes'

const canvas = { width: 1920, height: 1080, fps: 30 }
const bounds = { x: 0.1, y: 0.3, width: 0.2, height: 0.2 }
const points = [{ ...bounds, t: 0 }, { t: 2, x: 0.6, y: 0.5, width: 0.4, height: 0.3 }]
const region: CensorshipRegion = { ...bounds, mode: 'pixelate', shape: 'ellipse', keyframes: points }
const title: TextClip = {
  id: 'title', start: 3, end: 9, text: 'Toma uno', source: 'manual',
  style: { fontFamily: 'Poppins', fontSize: 42, bold: false, italic: false, color: '#fff', x: 0.45, y: 0.3, align: 'center' }
}

describe('editable motion paths', () => {
  it('replaces an existing frame within half a frame and can freeze a moving ellipse', () => {
    const halfway = regionAt(region, 1)
    expect(halfway.x).toBeCloseTo(0.35)
    expect(halfway.width).toBeCloseTo(0.3)
    const moved = editRegion(region, 1, { ...bounds, x: 0.2 }, 30)
    const refined = editRegion(moved, 1.01, { ...bounds, x: 0.28 }, 30)
    expect(refined.keyframes?.map(p => p.t)).toEqual([0, 1.01, 2])
    expect(removeRegionPoint(refined, 1, 30).keyframes).toEqual(points)
    const frozen = freezeRegion(refined, 1.01)
    expect(frozen).toEqual({ ...bounds, mode: 'pixelate', shape: 'ellipse', x: 0.28 })
    expect(region.keyframes).toBe(points)
  })

  it('rebases interpolated mask and title paths without restarting the original movement', () => {
    const mask = trimRegion(region, 0.4, 1.6)
    const path = [{ t: 0, dx: 0, dy: 0 }, { t: 1, dx: -0.4, dy: 0.2 }, { t: 2, dx: 0.4, dy: 0.15 }]
    const trimmed = trimTextMotion(path, 0.4, 1.6)
    expect(trimmed[1]).toEqual({ t: 0.6, dx: -0.4, dy: 0.2 })
    for (const t of [0, 0.15, 0.6, 0.9, 1.2]) {
      const expected = regionAt(region, 0.4 + t)
      for (const axis of ['x', 'y', 'width', 'height'] as const) expect(regionAt(mask, t)[axis]).toBeCloseTo(expected[axis])
      expect(textOffsetAt(trimmed, t).dx).toBeCloseTo(textOffsetAt(path, 0.4 + t).dx)
    }
    expect(trimTextMotion(path, 3, 4)).toEqual([{ t: 0, dx: 0.4, dy: 0.15 }])
  })

  it('keeps the original offset for a partial track and retains authored points outside it', () => {
    const motionPath = [{ t: 0, dx: 0.02, dy: 0 }, { t: 4, dx: 0.1, dy: 0.2 }]
    const target = { kind: 'text' as const, clip: { ...title, motionPath } }
    const segment = points.map(p => ({ ...p, t: p.t + 1 }))
    const next = trackingPatch(target, canvas, segment, 'offset') as Partial<TextClip>
    const path = next.motionPath!
    expect(path[0]).toEqual(motionPath[0])
    expect(path.at(-1)).toEqual(motionPath[1])
    expect(textOffsetAt(path, 1 - 1 / canvas.fps)).toEqual(textOffsetAt(motionPath, 1 - 1 / canvas.fps))
    expect(textOffsetAt(path, 1).dx).toBeCloseTo(0.04)
    expect(textOffsetAt(path, 3).dx).toBeCloseTo(0.64)
    expect(textOffsetAt(path, 3).dy).toBeCloseTo(0.3)
  })

  it('only replaces position on a graphic, retaining the original rotation, scale and opacity curves', () => {
    const clip: VideoClip = {
      id: 'overlay', assetId: 'logo', inPoint: 0, outPoint: 4, start: 0,
      keyframes: [
        { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 0.2 },
        { t: 1, x: 20, y: 20, scale: 0.75, rotation: 90, opacity: 1 },
        { t: 3, x: 24, y: 10, scale: 2, rotation: 180, opacity: 0.8 }
      ]
    }
    const patch = trackingPatch({ kind: 'overlay', clip }, canvas, points, 'center') as Partial<VideoClip>
    const moved = { ...clip, ...patch }
    expect(moved.keyframes!.map(k => k.t)).toEqual([0, 1, 2, 3])
    for (const t of [0, 0.4, 1, 1.25, 2, 2.8]) {
      const { rotation, opacity, scale } = sampleClipProps(clip, t)
      const next = sampleClipProps(moved, t)
      expect(next.rotation).toBeCloseTo(rotation)
      expect(next.opacity).toBeCloseTo(opacity)
      expect(next.scale).toBeCloseTo(scale)
    }
    expect(sampleClipProps(moved, 1).x).toBeCloseTo(0)
    expect(sampleClipProps(moved, 2).x).toBeCloseTo(576)
  })

  it('uses inclusive frame indices strictly inside the requested time range', () => {
    const target = { kind: 'text' as const, clip: title }
    const input = { bounds, clipId: title.id, at: 3.01, duration: 0.99 }
    expect(trackingWindow(target, input, 30)).toMatchObject({ first: 91, last: 119 })
    expect(trackingWindow(target, { ...input, duration: 0.001 }, 30)).toHaveProperty('error')
    expect(trackingWindow(target, { ...input, at: 2 }, 30)).toHaveProperty('error')
    expect(trackingWindow(target, { ...input, bounds: { ...bounds, x: 0.99 } }, 30)).toHaveProperty('error')
  })
})
