import { describe, expect, it } from 'vitest'
import { cameraSourceTime, multicamAt, planMulticamGroup } from '@shared/document/multicam'
import { createMulticamGroup, createProject, cutMulticamAngle, removeTimeRanges, splitClip, updateTrackState } from '@shared/document/ops'
import type { ProjectDocument, VideoClip } from '@shared/types/document'
import { visibleVideoLayers } from '@renderer/player/program-layers'
import { transcriptionSources } from '@shared/subtitles/transcription-sources'
import { useEditorStore } from './editor-store'

const ids = ['one', 'two']
function fixture(sequenceId?: string): ProjectDocument {
  const doc = createProject({ name: 'Multicámara', width: 320, height: 180, fps: 30 })
  if (sequenceId) doc.sequences = [{ id: sequenceId, name: 'Interior' }]
  doc.assets = ids.map(id => ({ id, path: id + '.mp4', type: 'video', duration: 20, hasAudio: true }))
  for (const id of ids) {
    const clip = { id, assetId: id, start: 1, sequenceId, linkId: 'pair-' + id, muted: true,
      ...(id === 'one' ? { speed: 1, inPoint: 3, outPoint: 9 } : { speed: 2, inPoint: 1, outPoint: 13 }) }
    doc.tracks.push({ id, kind: 'video', clips: [{ ...clip, transitionIn: { type: 'fade', duration: 0.4 } }] })
    doc.tracks.push({ id: 'mic-' + id, kind: 'audio', clips: [
      { ...clip, id: 'audio-' + id, muted: false, volume: 0.7, fadeIn: 0.3, fadeOut: 0.6 }
    ] })
  }
  return doc
}
const videos = (doc: ProjectDocument) => doc.tracks.filter(t => t.kind === 'video').flatMap(t => t.clips)
const audio = (doc: ProjectDocument) => doc.tracks.filter(t => t.kind === 'audio').flatMap(t => t.clips)
const group = (doc: ProjectDocument) => videos(doc)[0].multicam!.groupId

describe('multicam monitor and edits', () => {
  it('transcribes only the active linked mic at each camera cut, or a single explicit recording', () => {
    const grouped = createMulticamGroup(fixture(), ids)
    const id = group(grouped)
    const cuts = cutMulticamAngle(cutMulticamAngle(grouped, id, 2, 3), id, 1, 5)
    const sources = transcriptionSources(cuts, null)
    expect(sources.map(c => [c.assetId, c.start, c.inPoint, c.outPoint])).toEqual([
      ['one', 1, 3, 5], ['two', 3, 5, 9], ['one', 5, 7, 9]
    ])
    expect(sources.every(c => !c.muted)).toBe(true)
    expect(transcriptionSources(cuts, null, undefined, 'two').map(c => c.assetId)).toEqual(['two', 'two', 'two'])
    expect(() => transcriptionSources(cuts, 'other')).toThrow(/No video clips/)
  })

  it('can still switch cameras on each side of a transcript cut or an ordinary split', () => {
    const grouped = createMulticamGroup(fixture(), ids)
    const id = group(grouped)
    const shortened = removeTimeRanges(grouped, [{ start: 2, end: 3 }, { start: 4, end: 5 }], null)
    const active = (d: ProjectDocument, at: number) =>
      multicamAt(d, id, at, null).cameras!.find(camera => camera.video.multicam!.active)!
    expect([1.1, 2, 3].map(t => active(shortened, t).video.inPoint)).toEqual([3, 5, 7])
    const switched = cutMulticamAngle(shortened, id, 2, 2, null)
    const second = active(switched, 2)
    expect(second.angle).toBe(2)
    const split = splitClip(switched, second.audio!.id, 2.5)
    expect(split).not.toBe(switched)
    expect(videos(split)).toHaveLength(8)
    expect(audio(split)).toHaveLength(8)
    expect(new Set(videos(split).map(c => c.multicam!.segmentId)).size).toBe(4)
    expect([1, 2, 2.5, 3].map(t => active(split, t).angle)).toEqual([1, 2, 2, 1])
    const back = cutMulticamAngle(split, id, 1, 2.5)
    expect([1, 2, 2.5, 3].map(t => active(back, t).angle)).toEqual([1, 2, 1, 1])
    for (const t of [1, 2, 2.5, 3]) {
      const { video, audio: mic } = active(back, t)
      expect(mic!.multicam).toEqual(video.multicam)
      expect(mic!.linkId).toBe(video.linkId)
    }
    const locked = updateTrackState(switched, 'mic-one', { locked: true })
    expect(splitClip(locked, second.video.id, 2.5)).toBe(locked)
    expect(splitClip(switched, second.video.id, 3.5)).toBe(switched)
  })

  it('maps source time and splits each explicit link once, with no new fade at internal edges', () => {
    const grouped = createMulticamGroup(fixture(), ids)
    const id = group(grouped)
    const after = cutMulticamAngle(grouped, id, 2, 2.625)
    const cameras = multicamAt(after, id, 2.625).cameras!
    expect(cameras.map(c => cameraSourceTime(c, 3))).toEqual([5, 5])
    expect(cameras.map(c => c.video.inPoint)).toEqual([4.625, 4.25])
    expect(cameras.map(c => c.video.multicam?.active)).toEqual([false, true])
    expect(videos(after)).toHaveLength(4)
    expect(audio(after)).toHaveLength(4)
    for (const { video, audio: mic } of cameras) {
      expect(video.linkId).toBe(mic!.linkId)
      expect(video.linkId).not.toBe('pair-' + video.assetId)
      expect(mic!.multicam).toEqual(video.multicam)
      expect(mic!.inPoint).toBe(video.inPoint)
      expect(video.transitionIn).toBeUndefined()
      expect(mic!.fadeIn).toBeUndefined()
      expect(mic!.fadeOut).toBe(0.6)
    }
    const assets = new Map(after.assets.map(a => [a.id, a]))
    expect([1, 2.625, 5].map(t => visibleVideoLayers(after, assets, t).map(l => l.asset.id))).toEqual([['one'], ['two'], ['two']])
    const back = cutMulticamAngle(after, id, 1, 2.625)
    expect(videos(back)).toHaveLength(4)
    expect(multicamAt(back, id, 3).cameras![0].video.multicam!.active).toBe(true)
    for (const time of [-1, 0, 7, NaN, Infinity]) expect(cutMulticamAngle(after, id, 1, time)).toBe(after)
    expect(cutMulticamAngle(after, id, 2, 3)).toBe(after)
  })

  it('never guesses a companion for independent audio of the same file and timing', () => {
    const doc = fixture()
    videos(doc)[0].linkId = undefined
    audio(doc)[0].linkId = undefined
    doc.tracks.find(t => t.id === 'mic-one')!.locked = true
    const grouped = createMulticamGroup(doc, ids)
    const cut = cutMulticamAngle(grouped, group(grouped), 2, 2)
    expect(audio(cut)[0]).toBe(audio(doc)[0])
    expect(audio(cut)).toHaveLength(3)
    expect(videos(cut)).toHaveLength(4)
  })

  it('only trims on request and applies signed source offsets to the linked pair', () => {
    const doc = fixture()
    videos(doc)[1].start = audio(doc)[1].start = 2
    expect(createMulticamGroup(doc, ids)).toBe(doc)
    expect(createMulticamGroup(doc, ids, { one: 12 })).toBe(doc)
    expect(createMulticamGroup(doc, ids, { two: NaN })).toBe(doc)
    expect(createMulticamGroup(doc, ids, { unknown: 0 })).toBe(doc)
    const offsets = { one: 1, two: -1 }
    const plan = planMulticamGroup(doc, ids, offsets)
    expect(plan).toMatchObject({ start: 2.5, end: 6 })
    const after = createMulticamGroup(doc, ids, offsets)
    for (const clips of [videos(after), audio(after)]) {
      expect(clips.map(c => [c.start, c.inPoint, c.outPoint])).toEqual([[2.5, 5.5, 9], [2.5, 1, 8]])
    }
    expect(multicamAt(after, group(after), 3).cameras!.map(c => cameraSourceTime(c, 3))).toEqual([6, 2])
  })

  it('rejects invalid sources, reused clips and broken A/V families atomically', () => {
    for (const broken of [
      (doc: ProjectDocument) => { videos(doc)[1].freezeFrame = 3 },
      (doc: ProjectDocument) => { videos(doc)[1].speed = -1 },
      (doc: ProjectDocument) => { doc.assets[0].duration = 3 },
      (doc: ProjectDocument) => { audio(doc)[0].start = 1.1 },
      (doc: ProjectDocument) => { audio(doc)[0].linkId = undefined },
      (doc: ProjectDocument) => { videos(doc)[1].linkId = videos(doc)[0].linkId },
      (doc: ProjectDocument) => { videos(doc)[1].sequenceId = 'nested' }
    ]) {
      const doc = fixture()
      broken(doc)
      expect(createMulticamGroup(doc, ids)).toBe(doc)
    }
    const grouped = createMulticamGroup(fixture(), ids)
    expect(createMulticamGroup(grouped, ids)).toBe(grouped)
    const malformed = structuredClone(grouped)
    audio(malformed)[1].multicam = undefined
    expect(cutMulticamAngle(malformed, group(malformed), 2, 2)).toBe(malformed)
  })

  it('honors locked tracks and hidden destinations and never changes the other sequence', () => {
    const doc = fixture('nested')
    const grouped = createMulticamGroup(doc, ids, undefined, 'nested')
    expect(createMulticamGroup(doc, ids, undefined, null)).toBe(doc)
    expect(cutMulticamAngle(grouped, group(grouped), 2, 3, null)).toBe(grouped)
    expect(cutMulticamAngle(grouped, group(grouped), 2, 3, 'nested')).not.toBe(grouped)
    for (const [track, patch] of [['one', { locked: true }], ['mic-two', { locked: true }], ['two', { hidden: true }]] as const) {
      const initial = updateTrackState(doc, track, patch)
      expect(createMulticamGroup(initial, ids)).toBe(initial)
      const blocked = updateTrackState(grouped, track, patch)
      expect(cutMulticamAngle(blocked, group(grouped), 2, 3)).toBe(blocked)
    }
  })

  it('keeps the playhead running, records one undo per change and reuses the correct segment after a seek', () => {
    const state = useEditorStore.getState
    state().setDoc(fixture('nested'))
    state().selectMany(ids)
    state().createMulticamFromSelection()
    expect(state().past).toHaveLength(0)
    state().enterSequence('nested')
    state().selectMany(ids)
    state().createMulticamFromSelection()
    const before = state().doc
    const id = group(before)
    state().setPlaying(true)
    state().setPlayhead(4)
    state().cutMulticamAngle(id, 2)
    expect(state().isPlaying).toBe(true)
    state().cutMulticamAngle(id, 2)
    expect(state().past).toHaveLength(2)
    const cut = state().doc
    state().cutMulticamAngle(id, 2, 2)
    const live = (t: number): VideoClip => multicamAt(state().doc, id, t).cameras!.find(c => c.video.multicam?.active)!.video
    expect([1, 2, 4].map(t => live(t).assetId)).toEqual(['one', 'two', 'two'])
    expect(live(4)).toBe(videos(cut).find(c => c.start === 4 && c.assetId === 'two'))
    state().undo()
    expect(state().doc).toEqual(cut)
    state().undo()
    expect(state().doc).toEqual(before)
    state().setPlaying(false)
  })
})
