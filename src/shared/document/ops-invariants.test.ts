import { describe, expect, it } from 'vitest'
import type { AnyClip, AudioClip, ProjectDocument, TextClip, TimedClip } from '../types/document'
import {
  addClipToTrack, clipTimelineEnd, findClip, insertTime, moveClip, moveClips, moveClipsWithPolicy,
  overwriteClips, rippleRemoveClip, rollEdit, slideClip, slipClip, splitClip, type MoveCollisionPolicy
} from './ops'

const media = (id: string, start: number, duration: number, linkId?: string): AudioClip => ({
  id, assetId: 'source', start, inPoint: 3 + start, outPoint: 3 + start + duration, linkId, volume: 1, muted: false
})
const title = (id: string, start: number, end: number): TextClip => ({
  id, start, end, text: id, source: 'manual',
  style: { fontFamily: 'Arial', fontSize: 20, color: '#fff', bold: false, italic: false, x: 0.5, y: 0.5, align: 'center' }
})

function timeline(): ProjectDocument {
  return {
    id: 'project', name: 'Invariants', canvas: { width: 320, height: 240, fps: 30 },
    assets: [{ id: 'source', path: 'source.mp4', type: 'video', duration: 40, hasAudio: true }],
    tracks: [
      { id: 'video', kind: 'video', clips: [media('v0', 0, 2, 'l0'), media('v1', 2, 2, 'l1'), media('v2', 4, 2, 'l2')] },
      { id: 'audio', kind: 'audio', clips: [media('a0', 0, 2, 'l0'), media('a1', 2, 2, 'l1'), media('a2', 4, 2, 'l2')] },
      { id: 'upper', kind: 'video', clips: [media('u0', 0.5, 2)] },
      { id: 'text', kind: 'text', clips: [title('long', 0, 4), title('short', 1, 2)] },
      { id: 'fx', kind: 'effect', clips: [
        { id: 'fx1', start: 0, end: 3, effect: { type: 'shake' } },
        { id: 'fx2', start: 1, end: 4, effect: { type: 'glitch' } }
      ] }
    ],
    markers: [{ id: 'marker', label: 'Marker', time: 2 }]
  }
}

const clip = (doc: ProjectDocument, id: string) => findClip(doc, id)?.clip

function expectInvariants(doc: ProjectDocument): void {
  const finite = (value: unknown): void => {
    if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true)
    if (value && typeof value === 'object') for (const child of Object.values(value)) finite(child)
  }
  finite(doc)
  const links = new Map<string, TimedClip[]>()
  for (const track of doc.tracks) {
    const ends = new Map<string | undefined, number>()
    for (const item of [...track.clips].sort((a, b) => a.start - b.start)) {
      const end = clipTimelineEnd(item)
      expect(item.start).toBeGreaterThanOrEqual(0)
      expect(end).toBeGreaterThan(item.start)
      if (!('outPoint' in item)) continue
      expect(item.inPoint).toBeGreaterThanOrEqual(0)
      expect(item.outPoint).toBeGreaterThan(item.inPoint)
      expect(item.start).toBeGreaterThanOrEqual((ends.get(item.sequenceId) ?? 0) - 1e-7)
      ends.set(item.sequenceId, end)
      if (!item.linkId) continue
      const family = links.get(item.linkId) ?? []
      family.push(item)
      links.set(item.linkId, family)
    }
  }
  for (const family of links.values()) {
    expect(family).toHaveLength(2)
    const [video, audio] = family
    expect(audio.sequenceId).toBe(video.sequenceId)
    expect(audio.start).toBeCloseTo(video.start, 7)
    expect(clipTimelineEnd(audio)).toBeCloseTo(clipTimelineEnd(video), 7)
    expect(audio.inPoint).toBeCloseTo(video.inPoint, 7)
    expect(audio.outPoint).toBeCloseTo(video.outPoint, 7)
  }
}

describe('timeline operation invariants', () => {
  it.each(['reject', 'overwrite', 'insert', 'swap'] as const)('rejects a selection that would overlap itself with %s', collision => {
    const doc = timeline()
    const result = moveClipsWithPolicy(doc, { clipId: 'u0', clipIds: ['u0', 'v0'], trackId: 'video', start: 9, collision })
    expect(result.doc).toBe(doc)
    expect(result).toMatchObject({ applied: false, reason: 'collision' })
    expect(result.blockers.map(blocker => blocker.clipId).sort()).toEqual(['u0', 'v0'])
  })

  it('stacks a selection onto separate lanes when the selected clips would overlap', () => {
    const doc = timeline()
    const result = moveClipsWithPolicy(doc, { clipId: 'u0', clipIds: ['u0', 'v0'], trackId: 'video', start: 9, collision: 'stack' })
    expect(result.applied).toBe(true)
    expect(findClip(result.doc, 'u0')?.trackId).not.toBe(findClip(result.doc, 'v0')?.trackId)
    expectInvariants(result.doc)
  })

  it('rejects linked overwrites with different cuts and preserves links when cuts match', () => {
    const doc = timeline()
    const video = { trackId: 'video', clip: media('replacement-v', 0.5, 1) }
    const mismatched = overwriteClips(doc, [video, { trackId: 'audio', clip: media('replacement-a', 0.75, 1) }])
    expect(mismatched).toBe(doc)
    expect(overwriteClips(doc, [video])).toBe(doc)
    const next = overwriteClips(doc, [video, { trackId: 'audio', clip: media('replacement-a', 0.5, 1) }])
    expect(next).not.toBe(doc)
    expect(clip(next, 'v0')).toMatchObject({ outPoint: 3.5, linkId: 'l0' })
    expect(next.tracks[0].clips.find(clip => clip.start === 1.5)?.linkId).toBeTruthy()
    expectInvariants(next)
  })

  it('moves a linked pair through the direct and multi-clip entry points', () => {
    for (const move of [moveClip(timeline(), 'v0', 7), moveClips(timeline(), ['v2'], 3)]) {
      expectInvariants(move)
    }
    expect(clip(moveClip(timeline(), 'v0', 7), 'a0')?.start).toBe(7)
    expect(clip(moveClips(timeline(), ['v2'], 3), 'a2')?.start).toBe(7)
  })

  it('rejects an independent move of a linked member', () => {
    const doc = timeline()
    expect(moveClipsWithPolicy(doc, { clipId: 'v0', start: 7, includeLinked: false })).toMatchObject({
      doc, applied: false, reason: 'incompatible-link'
    })
  })

  it('slips both source windows of a linked pair', () => {
    const doc = slipClip(timeline(), 'v1', 0.75)
    expect(clip(doc, 'a1')).toMatchObject({ start: 2, inPoint: 5.75, outPoint: 7.75 })
    expectInvariants(doc)
  })

  it('rolls the shared cut on both linked tracks', () => {
    const doc = rollEdit(timeline(), 'v0', 'v1', 0.75)
    expect(clip(doc, 'a0')).toMatchObject({ outPoint: 5.75 })
    expect(clip(doc, 'a1')).toMatchObject({ start: 2.75, inPoint: 5.75 })
    expectInvariants(doc)
  })

  it('slides both linked clips and rolls both neighboring cuts', () => {
    const doc = slideClip(timeline(), 'v1', 0.75)
    expect(clip(doc, 'a0')).toMatchObject({ outPoint: 5.75 })
    expect(clip(doc, 'a1')).toMatchObject({ start: 2.75, inPoint: 5, outPoint: 7 })
    expect(clip(doc, 'a2')).toMatchObject({ start: 4.75, inPoint: 7.75 })
    expectInvariants(doc)
  })

  it('ripple-removes a complete linked pair and shifts both lanes', () => {
    const doc = rippleRemoveClip(timeline(), 'v1')
    expect(clip(doc, 'v1')).toBeUndefined()
    expect(clip(doc, 'a1')).toBeUndefined()
    expect(clip(doc, 'a2')?.start).toBe(2)
    expectInvariants(doc)
  })

  it('rejects ripple removal when a later link spans an unaffected lane', () => {
    const doc = timeline()
    const audio = doc.tracks[1].clips as TimedClip[]
    audio.shift()
    delete doc.tracks[0].clips[0].linkId
    expect(rippleRemoveClip(doc, 'v0')).toBe(doc)
  })

  it('keeps an overlapped title positive when another title is ripple-removed', () => {
    const doc = rippleRemoveClip(timeline(), 'long')
    expect(clip(doc, 'short')).toMatchObject({ start: 0, end: 1 })
    expectInvariants(doc)
  })

  it('rejects a nonfinite split point', () => {
    const doc = timeline()
    expect(splitClip(doc, 'v0', NaN)).toBe(doc)
  })

  it('rejects a nonfinite insertion point and duration', () => {
    const doc = timeline()
    expect(insertTime(doc, NaN, 1)).toBe(doc)
    expect(insertTime(doc, 1, NaN)).toBe(doc)
  })

  it.each([0, -1])('rejects source spans of %s seconds', length => {
    const doc = timeline()
    expect(addClipToTrack(doc, 'video', media('invalid', 7, length))).toBe(doc)
  })

  it('preserves the invariants after every edit in seeded randomized sequences', () => {
    let seed = 0x41a7e1
    const random = (n: number) => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return (seed >>> 0) % n
    }
    const policies: MoveCollisionPolicy[] = ['reject', 'overwrite', 'insert', 'stack', 'swap']
    for (let trial = 0; trial < 16; trial++) {
      let doc = timeline()
      for (let step = 0; step < 70; step++) {
        const clips = doc.tracks.flatMap(track => (track.clips as AnyClip[]).map(clip => ({ track, clip })))
        const picked = clips[random(clips.length)]
        const lane = picked?.track ?? doc.tracks[0]
        const item = picked?.clip
        const id = item?.id ?? ''
        const at = random(10) === 0 ? NaN : random(40) / 5
        const delta = (random(12) - 6) / 8
        const nextOnLane = [...lane.clips].sort((a, b) => a.start - b.start).find(clip => clip.start > (item?.start ?? 0))
        const pick = clips[random(clips.length)]
        const target = random(2) === 0 ? 'video' : 'upper'
        const key = `random-${trial}-${step}`
        const edits = [
          () => moveClip(doc, id, at),
          () => moveClips(doc, [id, pick?.clip.id ?? ''], delta),
          () => moveClipsWithPolicy(doc, { clipId: id, clipIds: [id, pick?.clip.id ?? ''], start: at, trackId: target, collision: policies[random(policies.length)] }).doc,
          () => overwriteClips(doc, [{ trackId: target, clip: media(key, at, 1) }, { trackId: 'audio', clip: media(`${key}-audio`, at + (random(2) ? 0 : 0.25), 1) }]),
          () => slipClip(doc, id, delta),
          () => rollEdit(doc, id, nextOnLane?.id ?? '', delta),
          () => slideClip(doc, id, delta),
          () => rippleRemoveClip(doc, id),
          () => splitClip(doc, id, item && Number.isFinite(at) ? (item.start + clipTimelineEnd(item)) / 2 : at),
          () => insertTime(doc, at, 0.5),
          () => addClipToTrack(doc, target, media(key, at, delta))
        ]
        const operation = random(edits.length)
        doc = edits[operation]()
        try { expectInvariants(doc) }
        catch (error) { throw new Error(`Trial ${trial}, step ${step}, operation ${operation}, clip ${id}`, { cause: error }) }
      }
    }
  })
})
