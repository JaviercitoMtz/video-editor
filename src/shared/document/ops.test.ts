import { describe, it, expect } from 'vitest'
import { popScale } from './clip-pop'
import { sampleEffectIntensity } from './effects'
import { sampleClipProps } from './keyframes'
import {
  createProject,
  addAsset,
  addClipToTrack,
  addTrack,
  removeTrack,
  splitClip,
  trimClip,
  trimClipWithResult,
  moveClip,
  removeClip,
  rippleRemoveClip,
  duplicateClip,
  detachAudio,
  upsertKeyframe,
  removeKeyframe,
  removeAsset,
  updateClip,
  projectDuration,
  projectSequenceView,
  removeTimeRanges,
  collapsedSeams,
  moveClips,
  relatedClipIds,
  setClipGroup,
  setClipLink,
  updateTrackState,
  updateSnapSettings,
  addMarker,
  updateMarker,
  removeMarker,
  normalizeProjectDocument,
  DEFAULT_SNAP_SETTINGS,
  insertTime,
  overwriteClips,
  slipClip,
  rollEdit,
  slideClip,
  moveClipsWithPolicy,
  applySpeedRamp,
  createMulticamGroup,
  cutMulticamAngle
} from './ops'
import type { AnyClip, ProjectDocument, VideoClip, AudioClip } from '../types/document'

function baseDoc(): ProjectDocument {
  let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
  doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 10 })
  const vt = doc.tracks.find((t) => t.kind === 'video')!
  doc = addClipToTrack(doc, vt.id, {
    id: 'c1',
    assetId: 'a1',
    start: 0,
    inPoint: 0,
    outPoint: 10
  })
  return doc
}

const videoClips = (doc: ProjectDocument): VideoClip[] =>
  (doc.tracks.find((t) => t.kind === 'video') as { clips: VideoClip[] }).clips

describe('video automation at cut boundaries', () => {
  function animatedDoc(duration = 0.5, ease: 'ease-in' | 'ease-in-out' = 'ease-in'): ProjectDocument {
    return updateClip<VideoClip>(baseDoc(), 'c1', {
      outPoint: 4,
      keyframes: [
        { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ease },
        { t: 4, x: 100, y: 20, scale: 2, rotation: 90, opacity: 0 }
      ],
      imageEffect: { type: 'grayscale', intensityKeyframes: [{ t: 0, value: 0 }, { t: 4, value: 1 }] },
      transitionIn: { type: 'pop', duration },
      transitionOut: { type: 'pop', duration }
    })
  }

  function expectWindow(piece: VideoClip, source: VideoClip, from: number, to: number) {
    const duration = to - from
    expect(sampleClipProps(piece, 0)).toEqual(sampleClipProps(source, from))
    expect(sampleClipProps(piece, duration)).toEqual(sampleClipProps(source, to))
    expect(piece.imageEffect?.intensityKeyframes).toEqual([
      { t: 0, value: from / 4 }, { t: duration, value: to / 4 }
    ])
    expect(sampleEffectIntensity(piece.imageEffect!, duration / 2)).toBe((from + to) / 8)
  }

  it('splits at 25 px and 50% grayscale without a pop on either side of the seam', () => {
    const doc = animatedDoc()
    const [source] = videoClips(doc)
    const [head, tail] = videoClips(splitClip(doc, 'c1', 2))
    expect(sampleClipProps(source, 2).x).toBe(25)
    expectWindow(head, source, 0, 2)
    expectWindow(tail, source, 2, 4)
    expect(head.keyframes?.[0].ease).toBe('ease-in')
    expect(sampleEffectIntensity(tail.imageEffect!, 0)).toBe(0.5)
    expect(head.transitionIn).toEqual(source.transitionIn)
    expect(head.transitionOut).toBeUndefined()
    expect(tail.transitionIn).toBeUndefined()
    expect(tail.transitionOut).toEqual(source.transitionOut)
    expect(popScale(head, 2 - 1 / 30, 2, 30)).toBe(1)
    expect(popScale(tail, 0, 2, 30)).toBe(1)
  })

  it('limits each exterior pop to the duration of its own split piece', () => {
    const [head, tail] = videoClips(splitClip(animatedDoc(4), 'c1', 1))
    expect(head.transitionIn?.duration).toBe(1)
    expect(tail.transitionOut?.duration).toBe(3)
  })

  it.each(['in', 'out'] as const)('trims the %s edge and clamps both transitions', edge => {
    const doc = animatedDoc(3)
    const [piece] = videoClips(trimClip(doc, 'c1', edge, edge === 'in' ? 2 : -2))
    expectWindow(piece, videoClips(doc)[0], edge === 'in' ? 2 : 0, edge === 'in' ? 4 : 2)
    expect(piece.transitionIn).toEqual({ type: 'pop', duration: 2 })
    expect(piece.transitionOut).toEqual({ type: 'pop', duration: 2 })
  })

  it('keeps the original easing at an exact cut and on surviving interior keyframes', () => {
    const doc = updateClip<VideoClip>(animatedDoc(), 'c1', {
      keyframes: [0, 1, 2, 4].map(t => ({
        t, x: t * 10, y: 0, scale: 1, rotation: 0, opacity: 1, ease: 'ease-out'
      }))
    })
    const [, tail] = videoClips(splitClip(doc, 'c1', 1))
    expect(tail.keyframes?.map(({ t, ease }) => [t, ease])).toEqual([
      [0, 'ease-out'], [1, 'ease-out'], [3, 'ease-out']
    ])
    expect(sampleClipProps(tail, 0.5).x).toBe(17.5)
  })

  it('removes an interior interval without adding transitions at the new seam', () => {
    const doc = animatedDoc(3)
    const [source] = videoClips(doc)
    const [head, tail] = videoClips(removeTimeRanges(doc, [{ start: 1, end: 2 }]))
    expectWindow(head, source, 0, 1)
    expectWindow(tail, source, 2, 4)
    expect(head.transitionIn).toEqual({ type: 'pop', duration: 1 })
    expect(head.transitionOut).toBeUndefined()
    expect(tail.transitionIn).toBeUndefined()
    expect(tail.transitionOut).toEqual({ type: 'pop', duration: 2 })
    expect(popScale(head, 1 - 1 / 30, 1, 30)).toBe(1)
    expect(popScale(tail, 0, 2, 30)).toBe(1)
  })

  it('preserves the eased trajectory across chained splits and trims', () => {
    const doc = animatedDoc()
    const [source] = videoClips(doc)
    const first = splitClip(doc, 'c1', 2)
    const [, firstTail] = videoClips(first)
    const second = splitClip(first, firstTail.id, 3)
    const [p1, p2, p3] = videoClips(second)
    expect(sampleClipProps(p1, 0).x).toBe(0)
    expect(sampleClipProps(p2, 0).x).toBe(25)
    expect(sampleClipProps(p3, 0).x).toBeCloseTo(56.25, 4)
    expect(sampleClipProps(p2, 0.5).x).toBeCloseTo(sampleClipProps(source, 2.5).x, 2)
    const [trimmed] = videoClips(trimClip(doc, 'c1', 'in', 2))
    expect(sampleClipProps(trimmed, 1).x).toBeCloseTo(56.25, 4)
  })

  it('discards removed outer transitions and samples both cuts on the original curve', () => {
    const doc = animatedDoc(0.5, 'ease-in-out')
    const [source] = videoClips(doc)
    const [piece] = videoClips(removeTimeRanges(doc, [{ start: 0, end: 1 }, { start: 3, end: 4 }]))
    expectWindow(piece, source, 1, 3)
    expect(sampleClipProps(piece, 0.5).x).toBeCloseTo(sampleClipProps(source, 1.5).x, 1)
    expect(sampleClipProps(piece, 1.5).x).toBeCloseTo(sampleClipProps(source, 2.5).x, 1)
    expect(piece.transitionIn).toBeUndefined()
    expect(piece.transitionOut).toBeUndefined()
  })
})

describe('temporal edit regressions', () => {
  it('reports the binding source, minimum duration and linked track constraints', () => {
    let doc = baseDoc()
    expect(trimClipWithResult(doc, 'c1', 'out', 1)).toMatchObject({ doc, limit: 'source-end' })
    doc = updateClip(doc, 'c1', { start: 2, outPoint: 3 })
    expect(trimClipWithResult(doc, 'c1', 'in', -1)).toMatchObject({ doc, limit: 'source-start' })
    expect(trimClipWithResult(doc, 'c1', 'in', 5).limit).toBe('minimum-duration')
    const audio = doc.tracks.find(t => t.kind === 'audio')!
    doc = addClipToTrack(doc, audio.id, { id: 'voice', assetId: 'a1', start: 2, inPoint: 0, outPoint: 3 })
    doc = addClipToTrack(doc, audio.id, { id: 'next', assetId: 'a1', start: 7, inPoint: 0, outPoint: 1 })
    doc = setClipLink(doc, ['c1', 'voice'], 'pair')
    const partial = trimClipWithResult(doc, 'c1', 'out', 4)
    expect(partial).toMatchObject({ limit: 'neighbor', linked: true })
    expect(videoClips(partial.doc)[0].outPoint).toBe(5)
    doc = updateTrackState(doc, audio.id, { locked: true })
    expect(trimClipWithResult(doc, 'c1', 'out', -1)).toMatchObject({ doc, limit: 'locked', linked: true })
    expect(trimClipWithResult(doc, 'voice', 'out', -1)).toMatchObject({ doc, limit: 'locked', linked: false })
  })

  it('extends stills up to a distant neighbor and text across another title', () => {
    let doc = baseDoc()
    doc = { ...doc, assets: [{ id: 'a1', type: 'image', path: 'still.png', duration: 0 }] }
    doc = addClipToTrack(doc, doc.tracks[0].id, { id: 'next', assetId: 'a1', start: 100, inPoint: 0, outPoint: 3 })
    const result = trimClipWithResult(doc, 'c1', 'out', 1000, 0)
    expect(result.limit).toBe('neighbor')
    expect(videoClips(result.doc)[0].outPoint).toBe(100)
    const track = doc.tracks.find(t => t.kind === 'text')!
    const text = { start: 0, end: 2, text: 'Título', source: 'manual' as const,
      style: { fontFamily: 'Roboto', fontSize: 40, x: 0.5, y: 0.5, color: '#ffffff', italic: false, align: 'center' as const } }
    doc = addClipToTrack(doc, track.id, { ...text, id: 'one' })
    doc = addClipToTrack(doc, track.id, { ...text, id: 'two', start: 50, end: 52 })
    const title = trimClipWithResult(doc, 'one', 'out', 1000)
    expect(title.limit).toBeUndefined()
    expect(title.doc.tracks.find(t => t.id === track.id)!.clips[0]).toMatchObject({ end: 1002 })
  })

  function shortClipWithNeighbor(): ProjectDocument {
    const doc = updateClip(baseDoc(), 'c1', { outPoint: 2 })
    return addClipToTrack(doc, doc.tracks[0].id, {
      id: 'next', assetId: 'a1', start: 2, inPoint: 0, outPoint: 2
    })
  }

  it('opens no time when an insert move would shift or split a locked overlay', () => {
    for (const start of [0, 3]) {
      let doc = addTrack(shortClipWithNeighbor(), 'effect')
      const track = doc.tracks.find((item) => item.kind === 'effect')!
      doc = addClipToTrack(doc, track.id, { id: 'locked', start, end: 4, effect: { type: 'blur' } })
      doc = updateTrackState(doc, track.id, { locked: true })
      const result = moveClipsWithPolicy(doc, { clipId: 'c1', start: 1, collision: 'insert' })
      expect(result).toMatchObject({ applied: false, reason: 'locked-track', blockers: [{ clipId: 'locked', trackId: track.id }] })
      expect(result.doc).toBe(doc)
    }
  })

  it.each([
    [{ start: 2.5 }, 4],
    [{ outPoint: 3 }, 4],
    [{ inPoint: 0 }, 0]
  ])('moves a source timing update %j to the nearest gap', (patch, expectedStart) => {
    let doc = shortClipWithNeighbor()
    if ('inPoint' in patch) doc = updateClip(doc, 'c1', { start: 1, inPoint: 1 })
    const edited = updateClip(doc, 'c1', patch)
    expect(videoClips(edited).find((clip) => clip.id === 'c1')!.start).toBe(expectedStart)
    expect(videoClips(edited).find((clip) => clip.id === 'next')!.start).toBe(2)
  })

  it('rejects an inverted source window', () => {
    const doc = shortClipWithNeighbor()
    expect(updateClip(doc, 'c1', { inPoint: 2 })).toBe(doc)
  })

  it('keeps the requested window when a range clip grows over its neighbor', () => {
    const doc = addTrack(baseDoc(), 'effect')
    const track = doc.tracks.find((item) => item.kind === 'effect')!
    const withFirst = addClipToTrack(doc, track.id, { id: 'first', start: 0, end: 2, effect: { type: 'blur' } })
    const withBoth = addClipToTrack(withFirst, track.id, { id: 'next', start: 2, end: 4, effect: { type: 'blur' } })
    const updated = updateClip(withBoth, 'first', { end: 3 })
    expect(updated.tracks.find((item) => item.id === track.id)!.clips).toEqual([
      expect.objectContaining({ id: 'first', start: 0, end: 3 }),
      expect.objectContaining({ id: 'next', start: 2, end: 4 })
    ])
  })

  it('keeps the existing timeline when a ramp does not fit before the neighbor', () => {
    const doc = shortClipWithNeighbor()
    expect(applySpeedRamp(doc, 'c1', [0.5, 0.5])).toBe(doc)
  })

  it('allows roll and slide to extend either image edge without source headroom', () => {
    const doc = addAsset(baseDoc(), { id: 'still', type: 'image', path: 'still.png', duration: 0 })
    const track = doc.tracks.find((item) => item.kind === 'video')!
    let timeline = updateClip(doc, 'c1', { start: 2, inPoint: 1, outPoint: 3 })
    timeline = addClipToTrack(timeline, track.id, { id: 'head', assetId: 'still', start: 0, inPoint: 0, outPoint: 2 })
    timeline = addClipToTrack(timeline, track.id, { id: 'tail', assetId: 'still', start: 4, inPoint: 0, outPoint: 2 })
    const rolled = rollEdit(timeline, 'head', 'c1', 0.5)
    expect(videoClips(rolled).map(({ start, inPoint, outPoint }) => [start, inPoint, outPoint]))
      .toEqual([[0, 0, 2.5], [2.5, 1.5, 3], [4, 0, 2]])
    const slid = slideClip(timeline, 'c1', -0.5)
    expect(videoClips(slid).map(({ start, inPoint, outPoint }) => [start, inPoint, outPoint]))
      .toEqual([[0, 0, 1.5], [1.5, 1, 3], [3.5, 0, 2.5]])
  })

  it('crops and retimes ramp transforms, gain and exterior transitions', () => {
    let doc = updateClip<VideoClip>(baseDoc(), 'c1', {
      outPoint: 4,
      keyframes: [0, 2, 4].map((t) => ({ t, x: t * 10, y: 0, scale: 1, rotation: 0, opacity: 1 })),
      volumeKeyframes: [{ t: 0, value: 0 }, { t: 4, value: 1 }],
      imageEffect: { type: 'grayscale', intensityKeyframes: [{ t: 0, value: 0 }, { t: 4, value: 1 }] },
      transitionIn: { type: 'fade', duration: 1 },
      transitionOut: { type: 'fade', duration: 1 }
    })
    doc = applySpeedRamp(doc, 'c1', [0.5, 2])
    const [head, tail] = videoClips(doc)
    expect(head.keyframes?.map(({ t, x }) => [t, x])).toEqual([[0, 0], [4, 20]])
    expect(tail.keyframes?.map(({ t, x }) => [t, x])).toEqual([[0, 20], [1, 40]])
    expect(head.volumeKeyframes).toEqual([{ t: 0, value: 0 }, { t: 4, value: 0.5 }])
    expect(tail.volumeKeyframes).toEqual([{ t: 0, value: 0.5 }, { t: 1, value: 1 }])
    expect(head.imageEffect?.intensityKeyframes).toEqual(head.volumeKeyframes)
    expect(tail.imageEffect?.intensityKeyframes).toEqual(tail.volumeKeyframes)
    expect(head.transitionIn?.duration).toBe(2)
    expect(head.transitionOut).toBeUndefined()
    expect(tail.transitionIn).toBeUndefined()
    expect(tail.transitionOut?.duration).toBe(0.5)
  })

  it('crops timed words and an intensity curve through opposite trim edges', () => {
    let doc = addTrack(baseDoc(), 'effect')
    const text = doc.tracks.find((track) => track.kind === 'text')!
    const effect = doc.tracks.find((track) => track.kind === 'effect')!
    doc = addClipToTrack(doc, text.id, {
      id: 'caption', start: 0, end: 2, text: 'old new', source: 'transcription',
      style: { fontFamily: 'Arial', fontSize: 48, color: '#fff', bold: false, italic: false, x: 0.5, y: 0.5, align: 'center' },
      words: [{ text: 'old', start: 0, end: 0.5 }, { text: 'new', start: 0.5, end: 1.5 }]
    })
    doc = addClipToTrack(doc, effect.id, {
      id: 'fx', start: 0, end: 2, effect: { type: 'blur', intensityKeyframes: [{ t: 0, value: 0 }, { t: 2, value: 1 }] }
    })
    doc = trimClip(doc, 'caption', 'in', 0.75)
    doc = trimClip(doc, 'fx', 'out', -0.5)
    expect(doc.tracks.find((track) => track.kind === 'text')!.clips[0]).toMatchObject({
      start: 0.75, text: 'new', words: [{ text: 'new', start: 0, end: 0.75 }]
    })
    expect(doc.tracks.find((track) => track.kind === 'effect')!.clips[0].effect.intensityKeyframes)
      .toEqual([{ t: 0, value: 0 }, { t: 1.5, value: 0.75 }])
  })
})

describe('policy-driven movement', () => {
  function policyDoc(): ProjectDocument {
    let doc = createProject({ name: 'moves', width: 1920, height: 1080, fps: 30 })
    doc = addAsset(doc, { id: 'asset', type: 'video', path: 'x.mp4', duration: 20, hasAudio: true })
    const track = doc.tracks.find((item) => item.kind === 'video')!
    doc = addClipToTrack(doc, track.id, {
      id: 'moving', assetId: 'asset', start: 0, inPoint: 0, outPoint: 3
    })
    doc = addClipToTrack(doc, track.id, {
      id: 'blocking', assetId: 'asset', start: 5, inPoint: 0, outPoint: 3
    })
    return doc
  }

  it('rejects an exact collision and reports the requested destination and blocker', () => {
    const doc = policyDoc()
    const trackId = doc.tracks.find((track) => track.kind === 'video')!.id
    const result = moveClipsWithPolicy(doc, {
      clipId: 'moving', start: 5, trackId, collision: 'reject'
    })
    expect(result.applied).toBe(false)
    expect(result.reason).toBe('collision')
    expect(result.requested).toEqual({ start: 5, trackId, collision: 'reject' })
    expect(result.actual).toEqual({ start: 0, trackId })
    expect(result.blockers).toEqual([
      { clipId: 'blocking', trackId, start: 5, end: 8 }
    ])
    expect(result.doc).toBe(doc)
  })

  it('moves to another compatible track without changing the requested time', () => {
    let doc = policyDoc()
    doc = addTrack(doc, 'video')
    const tracks = doc.tracks.filter((track) => track.kind === 'video')
    const result = moveClipsWithPolicy(doc, {
      clipId: 'moving', start: 5, trackId: tracks[1].id, collision: 'reject'
    })
    expect(result.applied).toBe(true)
    expect(result.actual).toEqual({ start: 5, trackId: tracks[1].id })
    expect((result.doc.tracks.find((track) => track.id === tracks[0].id)!.clips as AnyClip[])
      .some((clip) => clip.id === 'moving')).toBe(false)
    expect((result.doc.tracks.find((track) => track.id === tracks[1].id)!.clips as AnyClip[])
      .find((clip) => clip.id === 'moving')?.start).toBe(5)
  })

  it('overwrites only the occupied destination interval', () => {
    const doc = policyDoc()
    const result = moveClipsWithPolicy(doc, {
      clipId: 'moving', start: 6, collision: 'overwrite'
    })
    expect(result.applied).toBe(true)
    expect(result.blockers.map((blocker) => blocker.clipId)).toEqual(['blocking'])
    const clips = videoClips(result.doc)
    expect(clips.find((clip) => clip.id === 'moving')?.start).toBe(6)
    expect(clips.find((clip) => clip.id === 'blocking')).toMatchObject({ start: 5, outPoint: 1 })
  })

  it('inserts a gap across the active sequence before moving', () => {
    const doc = policyDoc()
    const result = moveClipsWithPolicy(doc, {
      clipId: 'moving', start: 5, collision: 'insert'
    })
    expect(result.applied).toBe(true)
    expect(videoClips(result.doc).find((clip) => clip.id === 'moving')?.start).toBe(5)
    expect(videoClips(result.doc).find((clip) => clip.id === 'blocking')?.start).toBe(8)
  })

  it('stacks onto a newly-created lane when every existing lane is occupied', () => {
    let doc = policyDoc()
    doc = addClipToTrack(doc, doc.tracks.find((track) => track.kind === 'video')!.id, {
      id: 'source-block', assetId: 'asset', start: 8, inPoint: 0, outPoint: 3
    })
    doc = addTrack(doc, 'video')
    const videoTracks = doc.tracks.filter((track) => track.kind === 'video')
    doc = addClipToTrack(doc, videoTracks[1].id, {
      id: 'target-block', assetId: 'asset', start: 8, inPoint: 0, outPoint: 3
    })
    const result = moveClipsWithPolicy(doc, {
      clipId: 'moving', start: 8, trackId: videoTracks[1].id, collision: 'stack'
    })
    expect(result.applied).toBe(true)
    expect(result.doc.tracks.filter((track) => track.kind === 'video')).toHaveLength(3)
    expect(result.actual.trackId).not.toBe(videoTracks[0].id)
    expect(result.actual.trackId).not.toBe(videoTracks[1].id)
  })

  it('swaps equal timeline slots atomically', () => {
    const doc = policyDoc()
    const result = moveClipsWithPolicy(doc, {
      clipId: 'moving', start: 5, collision: 'swap'
    })
    expect(result.applied).toBe(true)
    expect(videoClips(result.doc).find((clip) => clip.id === 'moving')?.start).toBe(5)
    expect(videoClips(result.doc).find((clip) => clip.id === 'blocking')?.start).toBe(0)
  })

  it('keeps explicitly linked video and audio synchronized', () => {
    let doc = policyDoc()
    const audioTrack = doc.tracks.find((track) => track.kind === 'audio')!
    doc = addClipToTrack(doc, audioTrack.id, {
      id: 'moving-audio', assetId: 'asset', start: 0, inPoint: 0, outPoint: 3,
      volume: 1, muted: false, linkId: 'pair'
    })
    doc = setClipLink(doc, ['moving', 'moving-audio'], 'pair')
    const result = moveClipsWithPolicy(doc, {
      clipId: 'moving', start: 9, collision: 'reject'
    })
    expect(result.applied).toBe(true)
    expect(result.movedClipIds).toEqual(expect.arrayContaining(['moving', 'moving-audio']))
    expect(result.doc.tracks.find((track) => track.kind === 'video')!.clips
      .find((clip) => clip.id === 'moving')?.start).toBe(9)
    expect(result.doc.tracks.find((track) => track.kind === 'audio')!.clips
      .find((clip) => clip.id === 'moving-audio')?.start).toBe(9)
  })

  it('does not ripple clips belonging to a nested sequence during a master insert move', () => {
    let doc = policyDoc()
    const videoTrack = doc.tracks.find((track) => track.kind === 'video')!
    doc = {
      ...doc,
      sequences: [{ id: 'nested', name: 'Nested' }],
      tracks: doc.tracks.map((track) =>
        track.id === videoTrack.id
          ? {
              ...track,
              clips: [
                ...track.clips,
                { id: 'nested-clip', assetId: 'asset', start: 5, inPoint: 0, outPoint: 3, sequenceId: 'nested' }
              ]
            } as typeof track
          : track
      )
    }
    const result = moveClipsWithPolicy(doc, { clipId: 'moving', start: 5, collision: 'insert' })
    const nested = result.doc.tracks.flatMap((track) => track.clips as AnyClip[])
      .find((clip) => clip.id === 'nested-clip')
    expect(nested?.start).toBe(5)
  })
})

describe('document ops', () => {
  it('creates a project with video/audio/text tracks and canvas', () => {
    const doc = createProject({ name: 'p', width: 1920, height: 1080 })
    expect(doc.tracks.map((t) => t.kind)).toEqual(['video', 'audio', 'text'])
    expect(doc.markers).toEqual([])
    expect(doc.snap).toMatchObject({ enabled: true, clips: true, markers: true })
    expect(doc.canvas).toMatchObject({ width: 1920, height: 1080, fps: 30 })
  })

  it('preserves omitted track mix values and clamps explicit values when reopening', () => {
    const fresh = createProject({ name: 'p', width: 1280, height: 720 })
    const doc = addTrack(addTrack(fresh, 'text'), 'effect')
    expect(JSON.stringify(normalizeProjectDocument(doc))).toBe(JSON.stringify(doc))
    const legacy = structuredClone(doc)
    Object.assign(legacy.tracks[0], { gain: 3, pan: -4 })
    Object.assign(legacy.tracks[1], { gain: Number.NaN, pan: Number.POSITIVE_INFINITY })
    const loaded = normalizeProjectDocument(legacy)
    expect(loaded.tracks[0]).toMatchObject({ gain: 2, pan: -1 })
    expect(loaded.tracks[1]).toMatchObject({ gain: 1, pan: 0 })
  })

  it('normalizes legacy defaults and removes dangling nested sequence metadata', () => {
    const current = baseDoc()
    const legacy = structuredClone(current)
    videoClips(legacy)[0].sequenceId = 'missing'
    legacy.snap = {
      enabled: true,
      clips: true,
      playhead: true,
      markers: true,
      grid: true,
      gridSeconds: Number.NaN
    }
    const textTrack = legacy.tracks.find((track) => track.kind === 'text')!
    ;(textTrack.clips as unknown as AnyClip[]).push({
      id: 'legacy-text', start: 0, end: 1, text: 'Legacy', style: {} as never
    } as unknown as AnyClip)
    const normalized = normalizeProjectDocument(legacy)
    expect(normalized.snap?.gridSeconds).toBe(1)
    expect(normalized.sequences).toEqual([])
    expect(videoClips(normalized)[0].sequenceId).toBeUndefined()
    expect(normalized.tracks.find((track) => track.kind === 'text')!.clips[0]).toMatchObject({ source: 'manual' })
  })

  it('does not infer legacy A/V links across nested sequence boundaries', () => {
    let legacy = createProject({ name: 'legacy', width: 320, height: 240, fps: 30 })
    legacy = addAsset(legacy, { id: 'a', type: 'video', path: 'x.mp4', duration: 2, hasAudio: true })
    legacy = structuredClone(legacy)
    legacy.sequences = [{ id: 'seq', name: '  ' }, { id: 'seq', name: 'duplicate' }]
    const video = legacy.tracks.find((track) => track.kind === 'video')!
    const audio = legacy.tracks.find((track) => track.kind === 'audio')!
    ;(video.clips as VideoClip[]).push({
      id: 'video', assetId: 'a', start: 0, inPoint: 0, outPoint: 2, muted: true, sequenceId: 'seq'
    })
    ;(audio.clips as AudioClip[]).push({
      id: 'audio', assetId: 'a', start: 0, inPoint: 0, outPoint: 2, volume: 1, muted: false
    })
    const normalized = normalizeProjectDocument(legacy)
    expect(normalized.sequences).toEqual([{ id: 'seq', name: 'Nested sequence' }])
    expect(findById(normalized, 'video').linkId).toBeUndefined()
    expect(findById(normalized, 'audio').linkId).toBeUndefined()
  })

  it('isolates nested sequence preview and timeline edits from master clips', () => {
    let doc = baseDoc()
    doc = { ...doc, sequences: [{ id: 'seq-1', name: 'Nested' }] }
    const videoTrack = doc.tracks.find((track) => track.kind === 'video')!
    doc = addClipToTrack(doc, videoTrack.id, {
      id: 'nested',
      assetId: 'a1',
      start: 0,
      inPoint: 0,
      outPoint: 3,
      sequenceId: 'seq-1'
    })

    const nestedView = projectSequenceView(doc, 'seq-1')
    expect(videoClips(nestedView).map((clip) => clip.id)).toEqual(['nested'])
    expect(projectDuration(nestedView)).toBe(3)

    doc = insertTime(doc, 1, 2, 'seq-1')
    expect(videoClips(doc).find((clip) => clip.id === 'c1')).toMatchObject({ start: 0, outPoint: 10 })
    expect(projectDuration(projectSequenceView(doc, 'seq-1'))).toBe(5)

    doc = removeTimeRanges(doc, [{ start: 0, end: 1 }], 'seq-1')
    expect(videoClips(doc).find((clip) => clip.id === 'c1')).toMatchObject({ start: 0, outPoint: 10 })
    expect(projectDuration(projectSequenceView(doc, 'seq-1'))).toBe(4)

    const nestedBefore = videoClips(doc).filter(clip => clip.sequenceId === 'seq-1')
    const mainCut = removeTimeRanges(doc, [{ start: 0, end: 1 }], null)
    expect(videoClips(mainCut).find(clip => clip.id === 'c1')).toMatchObject({ start: 0, inPoint: 1, outPoint: 10 })
    expect(videoClips(mainCut).filter(clip => clip.sequenceId === 'seq-1')).toEqual(nestedBefore)
  })

  it('does not overwrite clips in another sequence context', () => {
    let doc = baseDoc()
    doc = { ...doc, sequences: [{ id: 'seq-1', name: 'Nested' }] }
    const videoTrack = doc.tracks.find((track) => track.kind === 'video')!
    doc = overwriteClips(doc, [{
      trackId: videoTrack.id,
      clip: {
        id: 'nested',
        assetId: 'a1',
        start: 2,
        inPoint: 0,
        outPoint: 2,
        sequenceId: 'seq-1'
      }
    }])

    expect(videoClips(doc).find((clip) => clip.id === 'c1')).toMatchObject({ start: 0, outPoint: 10 })
    expect(videoClips(doc).find((clip) => clip.id === 'nested')).toBeTruthy()
  })

  it('splits a video clip at a global time into two contiguous clips', () => {
    let doc = baseDoc()
    doc = splitClip(doc, 'c1', 4)
    const clips = videoClips(doc)
    expect(clips).toHaveLength(2)
    expect(clips[0]).toMatchObject({ start: 0, inPoint: 0, outPoint: 4 })
    expect(clips[1]).toMatchObject({ start: 4, inPoint: 4, outPoint: 10 })
    expect(projectDuration(doc)).toBe(10)
  })

  it('rebases transform and volume automation when splitting a clip', () => {
    let doc = updateClip(baseDoc(), 'c1', {
      keyframes: [
        { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
        { t: 10, x: 100, y: 0, scale: 2, rotation: 90, opacity: 0.5 }
      ],
      volumeKeyframes: [{ t: 0, value: 0 }, { t: 10, value: 1 }]
    })
    doc = splitClip(doc, 'c1', 4)
    const [head, tail] = videoClips(doc)
    expect(head.keyframes?.at(-1)).toMatchObject({ t: 4, x: 40, scale: 1.4, rotation: 36 })
    expect(tail.keyframes?.[0]).toMatchObject({ t: 0, x: 40, scale: 1.4, rotation: 36 })
    expect(tail.keyframes?.at(-1)?.t).toBe(6)
    expect(head.volumeKeyframes?.at(-1)).toMatchObject({ t: 4, value: 0.4 })
    expect(tail.volumeKeyframes?.[0]).toMatchObject({ t: 0, value: 0.4 })
  })

  it('splitting a video clip also splits its detached audio at the same time', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, {
      id: 'a1',
      type: 'video',
      path: 'x.mp4',
      duration: 10,
      hasAudio: true
    })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10 })
    doc = detachAudio(doc, 'c1', 'audio1')
    // A text overlay spanning the cut must NOT be split.
    const tt = doc.tracks.find((t) => t.kind === 'text')!
    doc = addClipToTrack(doc, tt.id, {
      id: 'txt1',
      start: 0,
      end: 10,
      text: 'hola',
      style: {} as never,
      source: 'manual'
    })

    doc = splitClip(doc, 'c1', 4)

    const vClips = videoClips(doc)
    const aClips = (doc.tracks.find((t) => t.kind === 'audio') as { clips: AudioClip[] }).clips
    expect(vClips).toHaveLength(2)
    expect(aClips).toHaveLength(2)
    expect(aClips[0]).toMatchObject({ start: 0, inPoint: 0, outPoint: 4 })
    expect(aClips[1]).toMatchObject({ start: 4, inPoint: 4, outPoint: 10 })
    expect(doc.tracks.find((t) => t.kind === 'text')!.clips).toHaveLength(1)

    // Splitting the audio side splits the video companion too.
    doc = splitClip(doc, aClips[1].id, 7)
    expect(videoClips(doc)).toHaveLength(3)
    expect(
      (doc.tracks.find((t) => t.kind === 'audio') as { clips: AudioClip[] }).clips
    ).toHaveLength(3)
  })

  it('collapsedSeams maps removed ranges to their post-ripple seam positions', () => {
    // Removing [2,4) and [8,9): first seam at 2; second at 8 - 2 already cut = 6.
    expect(collapsedSeams([{ start: 8, end: 9 }, { start: 2, end: 4 }])).toEqual([2, 6])
    // Overlapping ranges merge first.
    expect(collapsedSeams([{ start: 1, end: 3 }, { start: 2, end: 5 }])).toEqual([1])
  })

  it('effect tracks are optional: creatable, clip ops work, fully removable', () => {
    let doc = baseDoc()
    doc = addTrack(doc, 'effect')
    const fx = doc.tracks.find((t) => t.kind === 'effect')!
    doc = addClipToTrack(doc, fx.id, { id: 'f1', start: 1, end: 4, effect: { type: 'blur' } })

    doc = moveClip(doc, 'f1', 2)
    doc = splitClip(doc, 'f1', 3)
    const clips = doc.tracks.find((t) => t.kind === 'effect')!.clips
    expect(clips).toHaveLength(2)
    expect(clips[0]).toMatchObject({ start: 2, end: 3 })
    expect(clips[1]).toMatchObject({ start: 3, end: 5 })

    // Unlike video/audio/text, the last effect track may be removed.
    doc = removeTrack(doc, fx.id)
    expect(doc.tracks.some((t) => t.kind === 'effect')).toBe(false)
  })

  it('does not split outside the clip bounds', () => {
    let doc = baseDoc()
    doc = splitClip(doc, 'c1', 20)
    expect(videoClips(doc)).toHaveLength(1)
  })

  it('trims the out edge and clamps to asset duration', () => {
    let doc = baseDoc()
    doc = trimClip(doc, 'c1', 'out', 100, 10)
    expect(videoClips(doc)[0].outPoint).toBe(10)
    doc = trimClip(doc, 'c1', 'out', -6, 10)
    expect(videoClips(doc)[0].outPoint).toBeCloseTo(4)
  })

  it('trims the in edge and clamps at zero', () => {
    let doc = baseDoc()
    doc = trimClip(doc, 'c1', 'in', -5, 10)
    expect(videoClips(doc)[0].inPoint).toBe(0)
    expect(videoClips(doc)[0].start).toBe(0)
  })

  it('moves a clip and prevents negative start', () => {
    let doc = baseDoc()
    doc = moveClip(doc, 'c1', -3)
    expect(videoClips(doc)[0].start).toBe(0)
    doc = moveClip(doc, 'c1', 5)
    expect(videoClips(doc)[0].start).toBe(5)
  })

  it('removes a clip', () => {
    let doc = baseDoc()
    doc = removeClip(doc, 'c1')
    expect(videoClips(doc)).toHaveLength(0)
  })

  it('ripple delete shifts later clips left by the removed duration', () => {
    let doc = baseDoc()
    doc = splitClip(doc, 'c1', 4) // [0,4) + [4,10)
    doc = splitClip(doc, videoClips(doc)[1].id, 6) // [0,4) [4,6) [6,10)
    const middle = videoClips(doc)[1]
    doc = rippleRemoveClip(doc, middle.id)
    const clips = videoClips(doc)
    expect(clips).toHaveLength(2)
    expect(clips[0].start).toBe(0)
    expect(clips[1].start).toBe(4) // was 6, shifted by the removed 2s
  })

  it('duplicate places the copy right after the original', () => {
    let doc = baseDoc()
    doc = duplicateClip(doc, 'c1', 'copy1')
    const clips = videoClips(doc)
    expect(clips).toHaveLength(2)
    const copy = clips.find((c) => c.id === 'copy1')!
    expect(copy.start).toBe(10)
    expect(copy.inPoint).toBe(0)
    expect(copy.outPoint).toBe(10)
  })

  it('upserts keyframes sorted and replaces within a frame epsilon', () => {
    let doc = baseDoc()
    const kf = (t: number, x: number) => ({ t, x, y: 0, scale: 1, rotation: 0, opacity: 1 })
    doc = upsertKeyframe(doc, 'c1', kf(2, 10))
    doc = upsertKeyframe(doc, 'c1', kf(1, 5))
    doc = upsertKeyframe(doc, 'c1', kf(2.01, 99)) // within epsilon of t=2 → replaces
    const kfs = videoClips(doc)[0].keyframes!
    expect(kfs.map((k) => k.t)).toEqual([1, 2.01])
    expect(kfs[1].x).toBe(99)

    doc = removeKeyframe(doc, 'c1', 1)
    expect(videoClips(doc)[0].keyframes!.map((k) => k.x)).toEqual([99])
    doc = removeKeyframe(doc, 'c1', 2.01)
    expect(videoClips(doc)[0].keyframes).toBeUndefined()
  })

  it('detach audio mutes the video clip and mirrors it on a free audio track', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, {
      id: 'a1', type: 'video', path: 'x.mp4', duration: 10, hasAudio: true
    })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c1', assetId: 'a1', start: 2, inPoint: 1, outPoint: 7, speed: 2, volume: 0.8
    })
    doc = detachAudio(doc, 'c1', 'det1')
    const video = videoClips(doc).find((c) => c.id === 'c1')!
    expect(video.muted).toBe(true)
    const audio = doc.tracks
      .filter((t) => t.kind === 'audio')
      .flatMap((t) => t.clips)
      .find((c) => c.id === 'det1')!
    expect(audio).toMatchObject({ start: 2, inPoint: 1, outPoint: 7, speed: 2, volume: 0.8 })
  })

  it('detach audio creates a new audio track when the slot is taken', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 10, hasAudio: true })
    doc = addAsset(doc, { id: 'mus', type: 'audio', path: 'm.mp3', duration: 30 })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    const at = doc.tracks.find((t) => t.kind === 'audio')!
    doc = addClipToTrack(doc, at.id, {
      id: 'm1', assetId: 'mus', start: 0, inPoint: 0, outPoint: 10, volume: 1, muted: false
    })
    doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 5 })
    doc = detachAudio(doc, 'c1', 'det1')
    const audioTracks = doc.tracks.filter((t) => t.kind === 'audio')
    expect(audioTracks).toHaveLength(2)
    const det = audioTracks[1].clips.find((c) => c.id === 'det1')!
    expect(det.start).toBe(0) // exact sync, not relocated
  })

  it('removes an asset together with its clips', () => {
    let doc = baseDoc()
    doc = removeAsset(doc, 'a1')
    expect(doc.assets).toHaveLength(0)
    expect(videoClips(doc)).toHaveLength(0)
  })

  it('updates clip fields immutably', () => {
    let doc = baseDoc()
    const before = videoClips(doc)[0]
    doc = updateClip<VideoClip>(doc, 'c1', { start: 2 })
    expect(videoClips(doc)[0].start).toBe(2)
    expect(before.start).toBe(0) // original not mutated
  })
})

describe('advanced editorial operations', () => {
  it('creates a source-contiguous speed ramp with accurate timeline starts', () => {
    const doc = applySpeedRamp(baseDoc(), 'c1', [0.5, 1, 2])
    const clips = videoClips(doc)
    expect(clips).toHaveLength(3)
    expect(clips.map((clip) => clip.speed)).toEqual([0.5, 1, 2])
    expect(clips[1].start).toBeCloseTo(20 / 3, 4)
    expect(clips[2].start).toBeCloseTo(10, 4)
    expect(clips[2].outPoint).toBe(10)
    expect(new Set(clips.map((clip) => clip.speedRampId)).size).toBe(1)
  })

  it('cuts a multicam group to a new angle without changing the earlier segment', () => {
    let doc = baseDoc()
    doc = addTrack(doc, 'video')
    const secondTrack = doc.tracks.filter((track) => track.kind === 'video')[1]
    doc = addClipToTrack(doc, secondTrack.id, {
      id: 'c2', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10
    })
    doc = createMulticamGroup(doc, ['c1', 'c2'])
    const group = videoClips(doc)[0].multicam!.groupId
    doc = cutMulticamAngle(doc, group, 2, 4)
    const allVideo = doc.tracks.filter((track) => track.kind === 'video').flatMap((track) => track.clips)
    expect(allVideo.filter((clip) => clip.start === 0 && clip.multicam?.active)).toHaveLength(1)
    expect(allVideo.filter((clip) => clip.start === 4 && clip.multicam?.active)[0].multicam?.angle).toBe(2)
  })

  it('switches explicitly linked multicam audio with its video angle', () => {
    let doc = createProject({ name: 'mc', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'one.mp4', duration: 10, hasAudio: true })
    doc = addAsset(doc, { id: 'a2', type: 'video', path: 'two.mp4', duration: 10, hasAudio: true })
    doc = addTrack(doc, 'video')
    const [firstTrack, secondTrack] = doc.tracks.filter((track) => track.kind === 'video')
    doc = addClipToTrack(doc, firstTrack.id, { id: 'c1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10 })
    doc = detachAudio(doc, 'c1', 'a1clip')
    doc = addClipToTrack(doc, secondTrack.id, { id: 'c2', assetId: 'a2', start: 0, inPoint: 0, outPoint: 10 })
    doc = detachAudio(doc, 'c2', 'a2clip')
    doc = createMulticamGroup(doc, ['c1', 'c2'])
    const groupId = videoClips(doc)[0].multicam!.groupId
    doc = cutMulticamAngle(doc, groupId, 2, 4)
    const audio = doc.tracks.filter((track) => track.kind === 'audio').flatMap((track) => track.clips)
    expect(audio.filter((clip) => clip.start === 0 && clip.multicam?.active)).toHaveLength(1)
    expect(audio.filter((clip) => clip.start === 4 && clip.multicam?.active)[0].multicam?.angle).toBe(2)
  })

  it('does not group unsynchronized multicam angles', () => {
    let doc = baseDoc()
    doc = addTrack(doc, 'video')
    const secondTrack = doc.tracks.filter((track) => track.kind === 'video')[1]
    doc = addClipToTrack(doc, secondTrack.id, {
      id: 'late', assetId: 'a1', start: 1, inPoint: 0, outPoint: 9
    })
    const grouped = createMulticamGroup(doc, ['c1', 'late'])
    expect(grouped).toBe(doc)
  })
})

describe('track management', () => {
  it('adds a track after the last track of the same kind', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addTrack(doc, 'video')
    expect(doc.tracks.map((t) => t.kind)).toEqual(['video', 'video', 'audio', 'text'])
  })

  it('removes a track but never the last one of its kind', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addTrack(doc, 'video')
    const second = doc.tracks[1].id
    doc = removeTrack(doc, second)
    expect(doc.tracks.filter((t) => t.kind === 'video')).toHaveLength(1)

    const only = doc.tracks.find((t) => t.kind === 'video')!.id
    doc = removeTrack(doc, only)
    expect(doc.tracks.filter((t) => t.kind === 'video')).toHaveLength(1) // refused
  })

  it('clips can land on a second track of the same kind independently', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 4 })
    doc = addTrack(doc, 'video')
    const [v1, v2] = doc.tracks.filter((t) => t.kind === 'video')
    doc = addClipToTrack(doc, v1.id, { id: 'c1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 4 })
    // Same time range on the second track — no cross-track collision.
    doc = addClipToTrack(doc, v2.id, { id: 'c2', assetId: 'a1', start: 0, inPoint: 0, outPoint: 4 })
    const find = (id: string) =>
      doc.tracks.flatMap((t) => t.clips as { id: string; start: number }[]).find((c) => c.id === id)!
    expect(find('c1').start).toBe(0)
    expect(find('c2').start).toBe(0)
  })
})

describe('professional timeline relationships and state', () => {
  it('upgrades legacy documents with defaults and strict detached A/V links', () => {
    let legacy = createProject({ name: 'legacy', width: 1920, height: 1080 })
    legacy = addAsset(legacy, {
      id: 'a1', type: 'video', path: 'legacy.mp4', duration: 10, hasAudio: true
    })
    const videoTrack = legacy.tracks.find((track) => track.kind === 'video')!
    const audioTrack = legacy.tracks.find((track) => track.kind === 'audio')!
    legacy = addClipToTrack(legacy, videoTrack.id, {
      id: 'video', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10, muted: true
    })
    legacy = addClipToTrack(legacy, audioTrack.id, {
      id: 'audio', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10,
      volume: 1, muted: false
    })
    legacy = { ...legacy, markers: undefined, snap: undefined }

    const upgraded = normalizeProjectDocument(legacy)
    expect(upgraded.markers).toEqual([])
    expect(upgraded.snap).toMatchObject(DEFAULT_SNAP_SETTINGS)
    expect(findById(upgraded, 'video').linkId).toBeTruthy()
    expect(findById(upgraded, 'audio').linkId).toBe(findById(upgraded, 'video').linkId)
  })

  it('expands selections through groups and explicit A/V links', () => {
    let doc = baseDoc()
    const at = doc.tracks.find((track) => track.kind === 'audio')!
    doc = addClipToTrack(doc, at.id, {
      id: 'audioclip', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10,
      volume: 1, muted: false
    })
    const tt = doc.tracks.find((track) => track.kind === 'text')!
    doc = addClipToTrack(doc, tt.id, {
      id: 'textclip', start: 1, end: 3, text: 'note', style: {} as never, source: 'manual'
    })
    doc = setClipLink(doc, ['c1', 'audioclip'], 'link-1')
    doc = setClipGroup(doc, ['audioclip', 'textclip'], 'group-1')

    expect(new Set(relatedClipIds(doc, ['c1']))).toEqual(
      new Set(['c1', 'audioclip', 'textclip'])
    )
    expect(relatedClipIds(doc, ['c1'], { groups: false, links: true })).toEqual([
      'c1',
      'audioclip'
    ])
  })

  it('moves a multi-track selection rigidly and clamps all members together', () => {
    let doc = baseDoc()
    const tt = doc.tracks.find((track) => track.kind === 'text')!
    doc = addClipToTrack(doc, tt.id, {
      id: 'textclip', start: 2, end: 4, text: 'note', style: {} as never, source: 'manual'
    })
    doc = moveClips(doc, ['c1', 'textclip'], 5)
    expect(findById(doc, 'c1').start).toBe(5)
    expect(findById(doc, 'textclip').start).toBe(7)

    doc = moveClips(doc, ['c1', 'textclip'], -99)
    expect(findById(doc, 'c1').start).toBe(0)
    expect(findById(doc, 'textclip').start).toBe(2)
  })

  it('detached A/V receives an explicit link and split creates matching linked halves', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, {
      id: 'a1', type: 'video', path: 'x.mp4', duration: 10, hasAudio: true
    })
    const vt = doc.tracks.find((track) => track.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'video1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10
    })
    doc = detachAudio(doc, 'video1', 'audio1')
    const firstLink = findById(doc, 'video1').linkId
    expect(firstLink).toBeTruthy()
    expect(findById(doc, 'audio1').linkId).toBe(firstLink)

    doc = splitClip(doc, 'video1', 4)
    const videos = doc.tracks.find((track) => track.kind === 'video')!.clips as VideoClip[]
    const audios = doc.tracks.find((track) => track.kind === 'audio')!.clips as AudioClip[]
    expect(videos).toHaveLength(2)
    expect(audios).toHaveLength(2)
    expect(videos[0].linkId).toBe(audios[0].linkId)
    expect(videos[1].linkId).toBe(audios[1].linkId)
    expect(videos[1].linkId).not.toBe(videos[0].linkId)
  })

  it('does not inherit group or link relationships when duplicating one clip', () => {
    let doc = setClipGroup(setClipLink(baseDoc(), ['c1'], 'link-1'), ['c1'], 'group-1')
    doc = duplicateClip(doc, 'c1', 'copy')
    expect(findById(doc, 'c1')).toMatchObject({ groupId: 'group-1', linkId: 'link-1' })
    expect(findById(doc, 'copy').groupId).toBeUndefined()
    expect(findById(doc, 'copy').linkId).toBeUndefined()
  })

  it('persists track state, snap settings and editable markers', () => {
    let doc = baseDoc()
    const vt = doc.tracks.find((track) => track.kind === 'video')!
    doc = updateTrackState(doc, vt.id, { locked: true, hidden: true, muted: true })
    expect(doc.tracks.find((track) => track.id === vt.id)).toMatchObject({
      locked: true, hidden: true, muted: true
    })
    doc = updateSnapSettings(doc, { grid: true, gridSeconds: 0.5, playhead: false })
    expect(doc.snap).toMatchObject({ grid: true, gridSeconds: 0.5, playhead: false })
    doc = addMarker(doc, { id: 'm1', time: 3, label: 'Beat' })
    doc = updateMarker(doc, 'm1', { time: 2.5, label: 'Drop' })
    expect(doc.markers).toEqual([{ id: 'm1', time: 2.5, label: 'Drop' }])
    doc = removeMarker(doc, 'm1')
    expect(doc.markers).toEqual([])
  })
})

describe('professional trim and placement tools', () => {
  it('inserts time across tracks, splits linked clips and shifts markers', () => {
    let doc = baseDoc()
    const audioTrack = doc.tracks.find((track) => track.kind === 'audio')!
    doc = addClipToTrack(doc, audioTrack.id, {
      id: 'audio', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10,
      volume: 1, muted: false
    })
    doc = setClipLink(doc, ['c1', 'audio'], 'link-1')
    doc = addMarker(doc, { id: 'm1', time: 5, label: 'after' })
    doc = insertTime(doc, 4, 2)

    const videos = doc.tracks.find((track) => track.kind === 'video')!.clips as VideoClip[]
    const audios = doc.tracks.find((track) => track.kind === 'audio')!.clips as AudioClip[]
    expect(videos.map((clip) => [clip.start, clip.inPoint, clip.outPoint])).toEqual([
      [0, 0, 4], [6, 4, 10]
    ])
    expect(audios.map((clip) => [clip.start, clip.inPoint, clip.outPoint])).toEqual([
      [0, 0, 4], [6, 4, 10]
    ])
    expect(videos[0].linkId).toBe(audios[0].linkId)
    expect(videos[1].linkId).toBe(audios[1].linkId)
    expect(videos[1].linkId).not.toBe(videos[0].linkId)
    expect(doc.markers).toMatchObject([{ time: 7 }])
  })

  it('overwrites only the target window and preserves source timing in the tail', () => {
    let doc = baseDoc()
    const videoTrack = doc.tracks.find((track) => track.kind === 'video')!
    doc = overwriteClips(doc, [{
      trackId: videoTrack.id,
      clip: { id: 'replacement', assetId: 'a1', start: 3, inPoint: 0, outPoint: 2 }
    }])
    const clips = doc.tracks.find((track) => track.kind === 'video')!.clips as VideoClip[]
    expect(clips.map((clip) => [clip.id, clip.start, clip.inPoint, clip.outPoint])).toEqual([
      ['c1', 0, 0, 3],
      ['replacement', 3, 0, 2],
      [expect.stringMatching(/^clip_/), 5, 5, 10]
    ])
  })

  it('slips source media without changing its timeline window', () => {
    let doc = baseDoc()
    doc = updateClip(doc, 'c1', { outPoint: 6 })
    doc = slipClip(doc, 'c1', 2)
    expect(findById(doc, 'c1')).toMatchObject({ start: 0, inPoint: 2, outPoint: 8 })
    doc = slipClip(doc, 'c1', 99)
    expect(findById(doc, 'c1')).toMatchObject({ start: 0, inPoint: 4, outPoint: 10 })
  })

  it('rolls a shared cut without changing the outer timeline edges', () => {
    let doc = baseDoc()
    doc = updateClip(doc, 'c1', { outPoint: 4 })
    const videoTrack = doc.tracks.find((track) => track.kind === 'video')!
    doc = addClipToTrack(doc, videoTrack.id, {
      id: 'c2', assetId: 'a1', start: 4, inPoint: 4, outPoint: 8
    })
    doc = rollEdit(doc, 'c1', 'c2', 1)
    expect(findById(doc, 'c1')).toMatchObject({ start: 0, inPoint: 0, outPoint: 5 })
    expect(findById(doc, 'c2')).toMatchObject({ start: 5, inPoint: 5, outPoint: 8 })
    expect(projectDuration(doc)).toBe(8)
  })

  it('slides a clip by rolling both neighboring cuts', () => {
    let doc = baseDoc()
    doc = updateClip(doc, 'c1', { outPoint: 3 })
    const videoTrack = doc.tracks.find((track) => track.kind === 'video')!
    doc = addClipToTrack(doc, videoTrack.id, {
      id: 'middle', assetId: 'a1', start: 3, inPoint: 3, outPoint: 6
    })
    doc = addClipToTrack(doc, videoTrack.id, {
      id: 'right', assetId: 'a1', start: 6, inPoint: 6, outPoint: 9
    })
    doc = slideClip(doc, 'middle', 1)
    expect(findById(doc, 'c1')).toMatchObject({ outPoint: 4 })
    expect(findById(doc, 'middle')).toMatchObject({ start: 4, inPoint: 3, outPoint: 6 })
    expect(findById(doc, 'right')).toMatchObject({ start: 7, inPoint: 7, outPoint: 9 })
    expect(projectDuration(doc)).toBe(9)
  })
})

function findById(doc: ProjectDocument, id: string) {
  return doc.tracks
    .flatMap((track) => track.clips as AnyClip[])
    .find((clip) => clip.id === id)!
}

describe('clip speed', () => {
  // 8s of source at 2x = 4s on the timeline
  function speedDoc(): ProjectDocument {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 8 })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c1',
      assetId: 'a1',
      start: 0,
      inPoint: 0,
      outPoint: 8,
      speed: 2
    })
    return doc
  }

  it('timeline duration is source duration over speed', () => {
    expect(projectDuration(speedDoc())).toBe(4)
  })

  it('split converts the timeline point to a source point', () => {
    let doc = speedDoc()
    doc = splitClip(doc, 'c1', 1) // 1s on timeline = 2s of source
    const clips = videoClips(doc)
    expect(clips[0]).toMatchObject({ start: 0, inPoint: 0, outPoint: 2, speed: 2 })
    expect(clips[1]).toMatchObject({ start: 1, inPoint: 2, outPoint: 8, speed: 2 })
    expect(projectDuration(doc)).toBe(4)
  })

  it('trimming the out edge by timeline seconds moves the source point by speed', () => {
    let doc = speedDoc()
    doc = trimClip(doc, 'c1', 'out', -1, 8) // -1s timeline = -2s source
    expect(videoClips(doc)[0].outPoint).toBe(6)
    expect(projectDuration(doc)).toBe(3)
  })

  it('trimming the in edge keeps start in timeline units', () => {
    let doc = speedDoc()
    doc = trimClip(doc, 'c1', 'in', 1, 8) // +1s timeline = +2s source
    const c = videoClips(doc)[0]
    expect(c.inPoint).toBe(2)
    expect(c.start).toBe(1)
  })
})

describe('overlap prevention', () => {
  // Two 4s clips: c1 at [0,4), c2 at [6,10)
  function twoClipDoc(): ProjectDocument {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 4 })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 4 })
    doc = addClipToTrack(doc, vt.id, { id: 'c2', assetId: 'a1', start: 6, inPoint: 0, outPoint: 4 })
    return doc
  }

  it('clamps a rightward move against the next clip', () => {
    let doc = twoClipDoc()
    doc = moveClip(doc, 'c1', 3) // would overlap c2 at [6,10) → lands at 2
    expect(videoClips(doc).find((c) => c.id === 'c1')!.start).toBe(2)
  })

  it('clamps a leftward move against the previous clip', () => {
    let doc = twoClipDoc()
    doc = moveClip(doc, 'c2', 2) // would overlap c1 at [0,4) → lands at 4
    expect(videoClips(doc).find((c) => c.id === 'c2')!.start).toBe(4)
  })

  it('allows a move into an exact-fit gap', () => {
    let doc = twoClipDoc()
    doc = addClipToTrack(doc, doc.tracks[0].id, {
      id: 'c3',
      assetId: 'a1',
      start: 20,
      inPoint: 0,
      outPoint: 2
    })
    doc = moveClip(doc, 'c3', 4) // 2s clip into the [4,6) gap
    expect(videoClips(doc).find((c) => c.id === 'c3')!.start).toBe(4)
  })

  it('jumps across a clip when the target is past it', () => {
    let doc = twoClipDoc()
    doc = moveClip(doc, 'c1', 11) // fully past c2 → allowed at 11
    expect(videoClips(doc).find((c) => c.id === 'c1')!.start).toBe(11)
  })

  it('clamps out-trim against the next clip', () => {
    let doc = twoClipDoc()
    // c1 trimmed shorter first so we can extend it
    doc = trimClip(doc, 'c1', 'out', -2, 4) // c1 now [0,2)
    doc = trimClip(doc, 'c1', 'out', 100, 4) // wants source end (4) but also can't pass c2 start (6) — asset clamps at 4
    expect(videoClips(doc).find((c) => c.id === 'c1')!.outPoint).toBe(4)
    // move c2 closer so the neighbor is the binding constraint
    doc = trimClip(doc, 'c1', 'out', -2, 4) // c1 [0,2) again
    doc = moveClip(doc, 'c2', 3)
    doc = trimClip(doc, 'c1', 'out', 100, 4)
    const c1 = videoClips(doc).find((c) => c.id === 'c1')!
    expect(c1.start + (c1.outPoint - c1.inPoint)).toBe(3) // stops at c2.start
  })

  it('clamps in-trim against the previous clip', () => {
    let doc = twoClipDoc()
    // c2 has 3s of source headroom (inPoint 3) but only 2s of gap before c1's end
    doc = updateClip<VideoClip>(doc, 'c2', { inPoint: 3, outPoint: 4, start: 6 })
    doc = trimClip(doc, 'c2', 'in', -10, 4)
    const c2 = videoClips(doc).find((c) => c.id === 'c2')!
    expect(c2.start).toBe(4) // stopped by c1's end, not by source inPoint
    expect(c2.inPoint).toBe(1)
  })

  it('adding a clip lands on the nearest free slot instead of overlapping', () => {
    let doc = twoClipDoc()
    doc = addClipToTrack(doc, doc.tracks[0].id, {
      id: 'c3',
      assetId: 'a1',
      start: 1, // inside c1 [0,4) — nearest fit for a 2s clip is the [4,6) gap
      inPoint: 0,
      outPoint: 2
    })
    expect(videoClips(doc).find((c) => c.id === 'c3')!.start).toBe(4)
  })

  it('text clips may overlap freely', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    const tt = doc.tracks.find((t) => t.kind === 'text')!
    const style = {
      fontFamily: 'Arial',
      fontSize: 48,
      color: '#ffffff',
      bold: false,
      italic: false,
      x: 0.5,
      y: 0.5,
      align: 'center' as const
    }
    doc = addClipToTrack(doc, tt.id, {
      id: 't1',
      start: 0,
      end: 5,
      text: 'a',
      style,
      source: 'manual'
    })
    doc = addClipToTrack(doc, tt.id, {
      id: 't2',
      start: 10,
      end: 15,
      text: 'b',
      style,
      source: 'manual'
    })
    doc = moveClip(doc, 't2', 2)
    const clips = doc.tracks.find((t) => t.kind === 'text')!.clips
    expect(clips.find((c) => c.id === 't2')!.start).toBe(2) // overlap allowed
  })
})

describe('unlimited splitting', () => {
  it('splits the same source clip into many contiguous pieces', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 10 })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10 })

    // Cut at every second: 9 cuts -> 10 pieces, no limit.
    for (let t = 1; t < 10; t++) {
      const clips = doc.tracks.find((tr) => tr.kind === 'video')!.clips as VideoClip[]
      const target = clips.find((c) => t > c.start && t < c.start + (c.outPoint - c.inPoint))!
      doc = splitClip(doc, target.id, t)
    }
    const clips = (doc.tracks.find((tr) => tr.kind === 'video')!.clips as VideoClip[]).slice()
    clips.sort((a, b) => a.start - b.start)
    expect(clips).toHaveLength(10)
    // Pieces are contiguous and cover the original source exactly.
    clips.forEach((c, i) => {
      expect(c.start).toBeCloseTo(i)
      expect(c.inPoint).toBeCloseTo(i)
      expect(c.outPoint).toBeCloseTo(i + 1)
    })
  })
})

describe('removeTimeRanges', () => {
  // Video 0..10 with a matching detached-style audio clip, text at 4..6.
  function fullDoc(): ProjectDocument {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    const at = doc.tracks.find((t) => t.kind === 'audio')!
    const tt = doc.tracks.find((t) => t.kind === 'text')!
    doc = addClipToTrack(doc, vt.id, { id: 'v1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10 })
    doc = addClipToTrack(doc, at.id, {
      id: 'au1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10, volume: 1, muted: false
    })
    doc = addClipToTrack(doc, tt.id, {
      id: 't1', start: 4, end: 6, text: 'hi',
      style: {
        fontFamily: 'Arial', fontSize: 48, color: '#fff',
        bold: false, italic: false, x: 0.5, y: 0.5, align: 'center' as const
      },
      source: 'manual'
    })
    return doc
  }
  const kinds = (doc: ProjectDocument, kind: string) =>
    doc.tracks.find((t) => t.kind === kind)!.clips as VideoClip[]

  it('keeps existing one-frame clips before, after and outside the selected sequence', () => {
    const doc = structuredClone(fullDoc())
    const text = doc.tracks.find(t => t.kind === 'text')!
    const title = text.clips[0]
    const frame = 1 / 30
    text.clips = [
      { ...title, id: 'early', start: 0, end: frame },
      { ...title, id: 'side', sequenceId: 'other', start: 2, end: 2 + frame },
      { ...title, id: 'late', start: 5, end: 5 + frame }
    ]
    const cut = removeTimeRanges(doc, [{ start: 2, end: 3 }], null)
    const result = cut.tracks.find(t => t.kind === 'text')!.clips
    expect(result).toHaveLength(3)
    expect(result[0]).toBe(text.clips[0])
    expect(result[1]).toBe(text.clips[1])
    expect(result[2]).toMatchObject({ id: 'late', start: 4, end: 4 + frame })
  })

  it('discards only freshly trimmed slivers and keeps the minimum duration at a decimal boundary', () => {
    const cut = removeTimeRanges(fullDoc(), [{ start: 0.02, end: 9.95 }])
    expect(kinds(cut, 'video')).toHaveLength(1)
    expect(kinds(cut, 'video')[0]).toMatchObject({ inPoint: 9.95, outPoint: 10 })
    expect(kinds(cut, 'audio')).toHaveLength(1)
    const trimmed = removeTimeRanges(fullDoc(), [{ start: 4.01, end: 6 }])
    expect(kinds(trimmed, 'text')).toHaveLength(0)
  })

  it('leaves document identity and markers intact for an out-of-range or out-of-sequence cut', () => {
    const doc = { ...fullDoc(), markers: [{ id: 'mark', time: 1, label: 'Inicio' }] }
    expect(removeTimeRanges(doc, [{ start: 10, end: 12 }])).toBe(doc)
    expect(removeTimeRanges(doc, [{ start: 0, end: 1 }], 'other')).toBe(doc)
    const changed = removeTimeRanges(doc, [{ start: 0, end: 0.25 }])
    expect(changed.markers?.[0].time).toBe(0.75)
  })

  it('cuts a mid-clip range and keeps video/audio in sync', () => {
    const doc = removeTimeRanges(fullDoc(), [{ start: 2, end: 3 }])
    for (const kind of ['video', 'audio']) {
      const clips = kinds(doc, kind)
      expect(clips).toHaveLength(2)
      expect(clips[0]).toMatchObject({ inPoint: 0, outPoint: 2, start: 0 })
      expect(clips[1].start).toBeCloseTo(2)
      expect(clips[1].inPoint).toBeCloseTo(3)
      expect(clips[1].outPoint).toBeCloseTo(10)
    }
    // Text after the cut shifts left with everything else.
    const text = doc.tracks.find((t) => t.kind === 'text')!.clips[0]
    expect(text.start).toBeCloseTo(3)
    expect(text.end).toBeCloseTo(5)
  })

  it('gives linked A/V tails a new shared link and crops their automation', () => {
    let doc = fullDoc()
    doc = setClipLink(doc, ['v1', 'au1'], 'pair')
    doc = updateClip(doc, 'v1', { volumeKeyframes: [{ t: 0, value: 0 }, { t: 10, value: 1 }] })
    doc = updateClip(doc, 'au1', { volumeKeyframes: [{ t: 0, value: 0 }, { t: 10, value: 1 }] })
    doc = removeTimeRanges(doc, [{ start: 2, end: 3 }])
    const [videoHead, videoTail] = kinds(doc, 'video')
    const [audioHead, audioTail] = kinds(doc, 'audio') as unknown as AudioClip[]
    expect(videoHead.linkId).toBe('pair')
    expect(audioHead.linkId).toBe('pair')
    expect(videoTail.linkId).toBeTruthy()
    expect(videoTail.linkId).toBe(audioTail.linkId)
    expect(videoTail.linkId).not.toBe('pair')
    expect(videoHead.volumeKeyframes?.at(-1)).toMatchObject({ t: 2, value: 0.2 })
    expect(videoTail.volumeKeyframes?.[0]).toMatchObject({ t: 0, value: 0.3 })
    expect(audioTail.volumeKeyframes?.[0]).toMatchObject({ t: 0, value: 0.3 })
  })

  it('removes several ranges at once (silence-removal shape)', () => {
    const doc = removeTimeRanges(fullDoc(), [
      { start: 1, end: 2 },
      { start: 5, end: 7 }
    ])
    const clips = kinds(doc, 'video')
    expect(clips).toHaveLength(3)
    expect(clips.map((c) => [c.inPoint, c.outPoint])).toEqual([
      [0, 1],
      [2, 5],
      [7, 10]
    ])
    // Total kept: 10 - 3 = 7 seconds, contiguous.
    expect(clips[2].start + (clips[2].outPoint - clips[2].inPoint)).toBeCloseTo(7)
  })

  it('drops clips fully inside a range and merges overlapping ranges', () => {
    const doc = removeTimeRanges(fullDoc(), [
      { start: 3.5, end: 5 },
      { start: 4.5, end: 6.5 } // overlaps the first -> merged 3.5..6.5
    ])
    // Text (4..6) was fully swallowed.
    expect(doc.tracks.find((t) => t.kind === 'text')!.clips).toHaveLength(0)
    const clips = kinds(doc, 'video')
    expect(clips).toHaveLength(2)
    expect(clips[1].inPoint).toBeCloseTo(6.5)
  })

  it('respects clip speed when mapping timeline cuts to source time', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 8 })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    // 8s of source at 2x = 4s timeline (0..4)
    doc = addClipToTrack(doc, vt.id, {
      id: 'v1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 8, speed: 2
    })
    doc = removeTimeRanges(doc, [{ start: 1, end: 2 }])
    const clips = kinds(doc, 'video')
    expect(clips[0]).toMatchObject({ inPoint: 0, outPoint: 2 })
    expect(clips[1].inPoint).toBeCloseTo(4)
    expect(clips[1].start).toBeCloseTo(1)
  })
})
