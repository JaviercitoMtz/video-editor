import { describe, expect, it } from 'vitest'
import { censorshipPixels, isCensorshipRegion, DEFAULT_CENSORSHIP_REGION } from './censorship'
import { createProject, addTrack, addClipToTrack, splitClip } from './ops'
import { isProjectDocument } from './validation'

describe('regional censorship', () => {
  it('expands fractional boundaries outward and keeps edge regions inside the canvas', () => {
    expect(censorshipPixels({ ...DEFAULT_CENSORSHIP_REGION, x: 0.251, y: 0.101, width: 0.3, height: 0.4 }, 320, 240))
      .toEqual({ x: 80, y: 24, width: 98, height: 98 })
    expect(censorshipPixels({ mode: 'pixelate', x: 0.999, y: 0.999, width: 0.001, height: 0.001 }, 320, 240))
      .toEqual({ x: 318, y: 238, width: 2, height: 2 })
  })

  it('persists and splits masks and rejects invalid geometry or incompatible effects', () => {
    let doc = addTrack(createProject({ name: 'privacy', width: 320, height: 240, fps: 30 }), 'effect')
    const track = doc.tracks.find(t => t.kind === 'effect')!
    doc = addClipToTrack(doc, track.id, { id: 'mask', start: 1, end: 3, effect: { type: 'blur', region: DEFAULT_CENSORSHIP_REGION } })
    expect(isProjectDocument(JSON.parse(JSON.stringify(doc)))).toBe(true)
    const split = splitClip(doc, 'mask', 2)
    expect(split.tracks.find(t => t.kind === 'effect')!.clips).toHaveLength(2)
    for (const clip of split.tracks.find(t => t.kind === 'effect')!.clips) expect(clip.effect.region).toEqual(DEFAULT_CENSORSHIP_REGION)
    for (const region of [{ ...DEFAULT_CENSORSHIP_REGION, x: 0.8 }, { ...DEFAULT_CENSORSHIP_REGION, width: 0 }, { ...DEFAULT_CENSORSHIP_REGION, mode: 'unknown' }, { ...DEFAULT_CENSORSHIP_REGION, y: '0' }]) {
      expect(isCensorshipRegion(region)).toBe(false)
      const invalid = JSON.parse(JSON.stringify(doc))
      invalid.tracks.find((t: { kind: string }) => t.kind === 'effect').clips[0].effect.region = region
      expect(isProjectDocument(invalid)).toBe(false)
    }
    const invalid = JSON.parse(JSON.stringify(doc))
    invalid.tracks.find((t: { kind: string }) => t.kind === 'effect').clips[0].effect.type = 'shake'
    expect(isProjectDocument(invalid)).toBe(false)
  })
})
