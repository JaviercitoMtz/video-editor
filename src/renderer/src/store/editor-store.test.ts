import { describe, it, expect, beforeEach } from 'vitest'
import { useEditorStore } from './editor-store'
import {
  createProject,
  addAsset,
  addClipToTrack,
  addTrack,
  setClipGroup,
  setClipLink,
  clipTimelineEnd,
  updateClip as updateDocumentClip
} from '@shared/document/ops'
import type { AnyClip, EffectClip, ProjectDocument, VideoClip } from '@shared/types/document'
import { mediaTarget, nearestMediaLane } from '../timeline/media-target'
import { timelineLanes } from '../timeline/track-names'

function seeded(): ProjectDocument {
  let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
  doc = addAsset(doc, { id: 'a1', type: 'video', path: 'x.mp4', duration: 10 })
  const vt = doc.tracks.find((t) => t.kind === 'video')!
  doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10 })
  return doc
}

const videoClips = (): VideoClip[] =>
  (useEditorStore.getState().doc.tracks.find((t) => t.kind === 'video') as { clips: VideoClip[] })
    .clips

const allClips = (): AnyClip[] =>
  useEditorStore.getState().doc.tracks.flatMap((track) => track.clips as AnyClip[])

describe('editor store', () => {
  beforeEach(() => {
    useEditorStore.getState().setDoc(seeded())
  })

  it('preserves an earlier locked one-frame effect and does not record cuts after the end', () => {
    const st = useEditorStore.getState()
    st.addEffect({ type: 'flash' }, 0, 1 / 30)
    const fx = useEditorStore.getState().doc.tracks.find(t => t.kind === 'effect')!
    st.updateTrackState(fx.id, { locked: true })
    const before = useEditorStore.getState()
    st.removeRanges([{ start: 20, end: 21 }])
    expect(useEditorStore.getState().past).toBe(before.past)
    expect(useEditorStore.getState().doc).toBe(before.doc)
    st.removeRanges([{ start: 2, end: 3 }])
    expect(videoClips()).toHaveLength(2)
    expect(useEditorStore.getState().doc.tracks.find(t => t.id === fx.id)?.clips).toEqual(fx.clips)
    st.undo()
    expect(useEditorStore.getState().doc).toEqual(before.doc)
  })

  it('distinguishes an incidental ripple move from a direct owner move of an agent clip', () => {
    const doc = structuredClone(seeded())
    const track = doc.tracks.find(t => t.kind === 'text')!
    track.clips = [
      { id: 'remove', start: 0, end: 1, text: 'first', source: 'manual',
        style: { fontFamily: 'Arial', fontSize: 80, x: 0.5, y: 0.5, color: '#ffffff', italic: false, align: 'center' } },
      { id: 'agent', start: 2, end: 3, text: 'agent', source: 'agent', origin: { by: 'agent', ref: 'subs:2' },
        style: { fontFamily: 'Arial', fontSize: 80, x: 0.5, y: 0.5, color: '#ffffff', italic: false, align: 'center' } }
    ]
    const store = useEditorStore.getState()
    store.setDoc(doc)
    expect(store.rippleRemove('remove')).toBe('removed')
    expect(allClips().find(clip => clip.id === 'agent')).toMatchObject({ start: 1, end: 2, origin: { by: 'agent', ref: 'subs:2' } })
    expect(allClips().find(clip => clip.id === 'agent')?.origin?.touchedByUser).toBeUndefined()
    store.move('agent', 2)
    expect(allClips().find(clip => clip.id === 'agent')?.origin?.touchedByUser).toBe(true)
    store.undo()
    expect(allClips().find(clip => clip.id === 'agent')?.origin?.touchedByUser).toBeUndefined()
    store.removeRanges([{ start: 1.5, end: 1.75 }])
    expect(allClips().find(clip => clip.id === 'agent')?.origin?.touchedByUser).toBe(true)
  })

  function stillProject(speed?: number): ProjectDocument {
    const doc = structuredClone(seeded())
    doc.assets = [{ id: 'a1', type: 'image', path: 'still.png', duration: 0 }]
    const track = doc.tracks.find((item) => item.kind === 'video')!
    track.clips = [{ id: 'c1', assetId: 'a1', start: 2, inPoint: 0, outPoint: 3, speed }]
    return doc
  }

  it('extends both edges of a still whose imported duration is zero', () => {
    const store = useEditorStore.getState()
    store.setDoc(stillProject())
    store.trim('c1', 'out', 1)
    store.trim('c1', 'in', -1)
    expect(videoClips()[0]).toMatchObject({ start: 1, inPoint: 0, outPoint: 5 })
    expect(clipTimelineEnd(videoClips()[0])).toBe(6)
  })

  it('normalizes a legacy still to 1x and refuses later rate changes', () => {
    const store = useEditorStore.getState()
    store.setDoc(stillProject(2))
    expect(videoClips()[0].speed ?? 1).toBe(1)
    store.updateClip('c1', { speed: 2 })
    store.applySpeedRamp('c1', [0.5, 2])
    expect(videoClips()).toHaveLength(1)
    expect(videoClips()[0].speed ?? 1).toBe(1)
    expect(clipTimelineEnd(videoClips()[0])).toBe(5)
  })

  it('keeps a normalized still from expanding into a neighboring clip', () => {
    const doc = stillProject(2)
    const track = doc.tracks.find((item) => item.kind === 'video')!
    track.clips.push({ id: 'next', assetId: 'a1', start: 3.5, inPoint: 0, outPoint: 2 })
    useEditorStore.getState().setDoc(doc)
    expect(videoClips().map((clip) => [clip.id, clip.start, clipTimelineEnd(clip)]))
      .toEqual([['c1', 0.5, 3.5], ['next', 3.5, 5.5]])
  })

  function linkedVideo() {
    const store = useEditorStore.getState()
    store.updateAsset('a1', { duration: 12, hasAudio: true })
    store.detachAudio('c1')
    return useEditorStore.getState().doc.tracks.find((track) => track.kind === 'audio' && track.clips.length)!
  }

  it('changes scalar speed for both members of a detached A/V pair', () => {
    linkedVideo()
    const store = useEditorStore.getState()
    store.updateClip('c1', { speed: 2 })
    const linked = allClips().filter((clip) => clip.linkId === videoClips()[0].linkId)
    expect(linked).toHaveLength(2)
    expect(linked.map(clipTimelineEnd)).toEqual([5, 5])
  })

  it('validates speed changes against both lanes and pairs each ramp segment', () => {
    const audio = linkedVideo()
    const store = useEditorStore.getState()
    store.addClip(audio.id, { id: 'neighbor', assetId: 'a1', start: 10, inPoint: 0, outPoint: 1, volume: 1, muted: false })
    const before = useEditorStore.getState().doc
    expect(store.updateClip('c1', { speed: 0.5 })).toMatchObject({ applied: false, reason: 'collision' })
    expect(store.applySpeedRamp('c1', [0.5, 0.5])).toMatchObject({ applied: false, reason: 'collision' })
    expect(useEditorStore.getState().doc).toBe(before)

    const { applied, actual } = store.applySpeedRamp('c1', [2, 1])
    expect({ applied, actual }).toEqual({ applied: true, actual: { start: 0, end: 7.5 } })
    expect(videoClips()).toHaveLength(2)
    for (const video of videoClips()) {
      expect(video.linkId).toBeTruthy()
      const audio = allClips().find((clip) => clip.id !== video.id && clip.linkId === video.linkId)
      expect(audio).toMatchObject({ start: video.start, inPoint: video.inPoint, outPoint: video.outPoint, speed: video.speed })
    }
    expect(videoClips()[0].linkId).not.toBe(videoClips()[1].linkId)
  })

  it('keeps linked trims aligned when only the companion has a neighbor', () => {
    const audio = linkedVideo()
    const store = useEditorStore.getState()
    store.addClip(audio.id, { id: 'neighbor', assetId: 'a1', start: 10, inPoint: 0, outPoint: 1, volume: 1, muted: false })
    store.trim('c1', 'out', -2)
    store.trim('c1', 'out', 3, 11)
    const linked = allClips().filter((clip) => clip.linkId === videoClips()[0].linkId)
    expect(linked.map(clipTimelineEnd)).toEqual([10, 10])
  })

  it('blocks both speed operations when the linked track is locked', () => {
    const audio = linkedVideo()
    const store = useEditorStore.getState()
    store.updateTrackState(audio.id, { locked: true })
    const before = useEditorStore.getState().doc
    const scalar = store.updateClipCoalesced('c1', { speed: 2 }, 'speed')
    const ramp = store.applySpeedRamp('c1', [1, 2])
    expect(scalar).toMatchObject({ applied: false, reason: 'locked-track' })
    expect(ramp).toMatchObject({ applied: false, reason: 'locked-track' })
    expect(useEditorStore.getState().doc).toBe(before)
  })

  it('rejects invalid text timings from both inspector and command actions', () => {
    const store = useEditorStore.getState()
    store.addClip(store.doc.tracks.find((track) => track.kind === 'text')!.id, {
      id: 'title', start: 0, end: 2, text: 'title', source: 'manual',
      style: { fontFamily: 'Arial', fontSize: 48, color: '#fff', bold: false, italic: false, x: 0.5, y: 0.5, align: 'center' }
    })
    const before = useEditorStore.getState()
    store.updateClipCoalesced('title', { start: 3 }, 'start')
    store.updateClip('title', { end: 0 })
    store.trim('title', 'in', Number.NaN)
    expect(useEditorStore.getState().doc).toBe(before.doc)
    expect(useEditorStore.getState().past).toBe(before.past)
  })

  it('splits and supports undo/redo', () => {
    useEditorStore.getState().split('c1', 4)
    expect(videoClips()).toHaveLength(2)

    useEditorStore.getState().undo()
    expect(videoClips()).toHaveLength(1)

    useEditorStore.getState().redo()
    expect(videoClips()).toHaveLength(2)
  })

  it('adds censorship on a visible unlocked FX track without editing a locked one', () => {
    const store = useEditorStore.getState()
    store.addEffect({ type: 'blur' }, 0, 1)
    const locked = useEditorStore.getState().doc.tracks.find(t => t.kind === 'effect')!
    store.updateTrackState(locked.id, { locked: true })
    store.addEffect({ type: 'blur', region: { mode: 'blur', x: 0.2, y: 0.2, width: 0.4, height: 0.4 } }, 1, 1)
    const effects = useEditorStore.getState().doc.tracks.filter(t => t.kind === 'effect')
    expect(effects).toHaveLength(2)
    expect(effects[0].clips).toHaveLength(1)
    expect(effects[1].clips[0].effect.region).toBeDefined()
  })

  it('clears selection when removing the selected clip', () => {
    useEditorStore.getState().select('c1')
    expect(useEditorStore.getState().selectedClipId).toBe('c1')

    useEditorStore.getState().remove('c1')
    expect(useEditorStore.getState().selectedClipId).toBeNull()
  })

  it('does not undo past the initial state', () => {
    useEditorStore.getState().undo()
    expect(videoClips()).toHaveLength(1)
  })

  it('restores referenced media in both directions across a checkpoint with another bin', () => {
    const before = seeded()
    const other = {
      ...before,
      assets: [{ ...before.assets[0], id: 'a2' }],
      tracks: before.tracks.map(track => track.kind === 'video'
        ? { ...track, clips: [{ ...track.clips[0], assetId: 'a2' }] }
        : track)
    }
    const store = useEditorStore.getState()
    store.replaceDoc(other)
    store.undo()
    expect(videoClips()[0].assetId).toBe('a1')
    expect(useEditorStore.getState().doc.assets.map(asset => asset.id)).toContain('a1')
    store.redo()
    expect(videoClips()[0].assetId).toBe('a2')
    expect(useEditorStore.getState().doc.assets.map(asset => asset.id)).toContain('a2')
  })

  it('tracks dirty state around save/load without touching history', () => {
    const st = useEditorStore.getState()
    // setDoc (load) resets save identity — dirty until markSaved.
    expect(st.projectPath).toBeNull()
    expect(st.doc !== st.savedDoc).toBe(true)

    st.markSaved('C:/p/proj.json')
    let s = useEditorStore.getState()
    expect(s.projectPath).toBe('C:/p/proj.json')
    expect(s.doc === s.savedDoc).toBe(true)

    // An edit makes it dirty. Undo keeps it dirty (it rebuilds the doc
    // object to carry assets across, so reference equality is lost) — a
    // conservative false-dirty, never a false-clean.
    useEditorStore.getState().split('c1', 4)
    useEditorStore.getState().undo()
    s = useEditorStore.getState()
    expect(s.doc === s.savedDoc).toBe(false)
    // markSaved never touched the undo stacks.
    expect(s.future).toHaveLength(1)
  })

  it('restores autosave identity without falsely marking unsaved recovery clean', () => {
    const recovered = seeded()
    useEditorStore.getState().restoreAutosave(recovered, 'C:/p/proj.json', true)
    let state = useEditorStore.getState()
    expect(state.projectPath).toBe('C:/p/proj.json')
    expect(state.savedDoc).toBeNull()
    expect(state.doc !== state.savedDoc).toBe(true)

    useEditorStore.getState().restoreAutosave(recovered, 'C:/p/proj.json', false)
    state = useEditorStore.getState()
    expect(state.projectPath).toBe('C:/p/proj.json')
    expect(state.doc).toBe(state.savedDoc)
  })

  it('ignores a save from an earlier load of the same project id', () => {
    const prior = useEditorStore.getState()
    prior.restoreAutosave({ ...prior.doc, name: 'Newly opened' }, 'C:/p/current.json', false)
    prior.markSaved('C:/p/old-save.json', prior.doc, prior.documentSession)
    expect(useEditorStore.getState().projectPath).toBe('C:/p/current.json')
    expect(useEditorStore.getState().savedDoc).toBe(useEditorStore.getState().doc)
  })

  it('coalesces a drag gesture into a single undo step', () => {
    const st = useEditorStore.getState()
    st.beginGesture()
    // Simulate a drag: many incremental moves while the pointer is down.
    for (let i = 1; i <= 20; i++) useEditorStore.getState().move('c1', i * 0.1)
    useEditorStore.getState().endGesture()

    expect(videoClips()[0].start).toBeCloseTo(2)
    expect(useEditorStore.getState().past).toHaveLength(1)

    useEditorStore.getState().undo()
    expect(videoClips()[0].start).toBe(0)
  })

  it('a no-op gesture leaves history untouched', () => {
    useEditorStore.getState().beginGesture()
    useEditorStore.getState().endGesture()
    expect(useEditorStore.getState().past).toHaveLength(0)
  })

  it('closes a UI gesture before deleting and ignores repeated cleanup', () => {
    const st = useEditorStore.getState()
    let cleanupCount = 0
    const finish = st.beginUiGesture(() => cleanupCount++)
    st.move('c1', 2)
    st.select('c1')
    st.removeSelection()
    finish?.()
    expect(cleanupCount).toBe(1)
    expect(useEditorStore.getState().gestureBase).toBeNull()
    expect(useEditorStore.getState().past).toHaveLength(2)
    st.undo()
    expect(videoClips()[0].start).toBe(2)
    st.undo()
    expect(videoClips()[0].start).toBe(0)
  })

  it('does not let a stale UI gesture cleanup end a different gesture', () => {
    const st = useEditorStore.getState()
    const first = st.beginUiGesture(() => undefined)
    const second = st.beginUiGesture(() => undefined)
    first?.()
    expect(useEditorStore.getState().gestureBase).toBe(st.doc)
    second?.()
    st.beginGesture()
    expect(st.beginUiGesture(() => undefined)).toBeUndefined()
    st.finishUiGesture()
    expect(useEditorStore.getState().gestureBase).toBe(st.doc)
    st.endGesture()
  })

  it('replaces a document transactionally so complex agent macros remain undoable', () => {
    const before = useEditorStore.getState().doc
    const next = structuredClone(before)
    next.name = 'Macro result'
    useEditorStore.getState().beginGesture()
    useEditorStore.getState().replaceDoc(next)
    useEditorStore.getState().endGesture()

    expect(useEditorStore.getState().doc.name).toBe('Macro result')
    expect(useEditorStore.getState().past).toHaveLength(1)
    useEditorStore.getState().undo()
    expect(useEditorStore.getState().doc.name).toBe(before.name)
  })

  it('previews a move without mutating and exposes structured destination feedback', () => {
    const before = useEditorStore.getState().doc
    const result = useEditorStore.getState().previewMove('c1', 4)
    expect(result.applied).toBe(true)
    expect(result.requested.start).toBe(4)
    expect(result.actual.start).toBe(4)
    expect(result.blockers).toEqual([])
    expect(useEditorStore.getState().doc).toBe(before)
    expect(useEditorStore.getState().moveFeedback?.actual.start).toBe(4)
    expect(useEditorStore.getState().movePreviewActive).toBe(true)
  })

  it('cannot paste a dangling asset after project replacement, asset deletion or history navigation', () => {
    const store = useEditorStore.getState()
    const empty = createProject({ name: 'Other', width: 1920, height: 1080 })
    store.copy('c1')
    const stale = useEditorStore.getState().clipboard
    store.setDoc(empty)
    expect(useEditorStore.getState().clipboard).toBeNull()
    useEditorStore.setState({ clipboard: stale })
    const active = useEditorStore.getState()
    store.paste()
    expect(useEditorStore.getState()).toMatchObject({ clipboard: null, selectedClipId: null, past: [], timelineEditError: expect.any(String) })
    expect(useEditorStore.getState().doc).toBe(active.doc)
    store.replaceDoc(seeded())
    store.copy('c1')
    store.undo()
    expect(useEditorStore.getState().clipboard).toBeNull()
    store.redo()
    store.copy('c1')
    store.removeAsset('a1')
    expect(useEditorStore.getState().clipboard).toBeNull()
    store.setDoc(seeded())
    store.copy('c1')
    store.replaceDoc(empty)
    expect(useEditorStore.getState().clipboard).toBeNull()
  })

  it('copy/paste clones the clip at the playhead on the same track', () => {
    useEditorStore.getState().copy('c1')
    useEditorStore.getState().setPlayhead(20)
    useEditorStore.getState().paste()
    const clips = videoClips()
    expect(clips).toHaveLength(2)
    const pasted = clips.find((c) => c.id !== 'c1')!
    expect(pasted.start).toBe(20)
    expect(useEditorStore.getState().selectedClipId).toBe(pasted.id)
  })

  it('ripple remove clears selection and closes the gap', () => {
    useEditorStore.getState().split('c1', 4)
    const [first, second] = videoClips()
    useEditorStore.getState().select(first.id)
    useEditorStore.getState().rippleRemove(first.id)
    expect(useEditorStore.getState().selectedClipId).toBeNull()
    expect(videoClips()).toHaveLength(1)
    expect(videoClips()[0].id).toBe(second.id)
    expect(videoClips()[0].start).toBe(0)
  })

  it('duplicate selects the new copy', () => {
    useEditorStore.getState().duplicate('c1')
    const clips = videoClips()
    expect(clips).toHaveLength(2)
    expect(useEditorStore.getState().selectedClipId).toBe(clips.find((c) => c.id !== 'c1')!.id)
  })

  it('adding a video clip with audio auto-detaches it as one undo step', () => {
    useEditorStore.getState().addAsset({
      id: 'a3',
      type: 'video',
      path: 'y.mp4',
      duration: 8,
      hasAudio: true
    })
    const vt = useEditorStore.getState().doc.tracks.find((t) => t.kind === 'video')!
    useEditorStore
      .getState()
      .addClip(vt.id, { id: 'c2', assetId: 'a3', start: 20, inPoint: 0, outPoint: 8 })

    const added = videoClips().find((c) => c.id === 'c2')!
    expect(added.muted).toBe(true)
    const audioClips = useEditorStore
      .getState()
      .doc.tracks.filter((t) => t.kind === 'audio')
      .flatMap((t) => t.clips)
    expect(audioClips).toHaveLength(1)
    expect(audioClips[0].assetId).toBe('a3')
    expect(audioClips[0].start).toBe(20)

    // One undo removes both the clip and its detached audio.
    useEditorStore.getState().undo()
    expect(videoClips().find((c) => c.id === 'c2')).toBeUndefined()
    expect(
      useEditorStore
        .getState()
        .doc.tracks.filter((t) => t.kind === 'audio')
        .flatMap((t) => t.clips)
    ).toHaveLength(0)
  })

  it('adding a video clip without audio does not create an audio clip', () => {
    const vt = useEditorStore.getState().doc.tracks.find((t) => t.kind === 'video')!
    useEditorStore
      .getState()
      .addClip(vt.id, { id: 'c3', assetId: 'a1', start: 30, inPoint: 0, outPoint: 5 })
    expect(videoClips().find((c) => c.id === 'c3')!.muted).toBeUndefined()
    expect(
      useEditorStore
        .getState()
        .doc.tracks.filter((t) => t.kind === 'audio')
        .flatMap((t) => t.clips)
    ).toHaveLength(0)
  })

  it('importing an asset is not undoable', () => {
    useEditorStore.getState().split('c1', 4) // one undoable edit on the stack
    useEditorStore.getState().addAsset({ id: 'a2', type: 'audio', path: 'm.mp3', duration: 5 })
    expect(useEditorStore.getState().doc.assets).toHaveLength(2)

    // Undo should revert the split, not the import.
    useEditorStore.getState().undo()
    expect(videoClips()).toHaveLength(1)
    expect(useEditorStore.getState().doc.assets).toHaveLength(2)
  })

  it('supports additive multi-selection, grouping and rigid movement', () => {
    const tt = useEditorStore.getState().doc.tracks.find((track) => track.kind === 'text')!
    useEditorStore.getState().addClip(tt.id, {
      id: 't1', start: 2, end: 4, text: 'note', style: {} as never, source: 'manual'
    })
    useEditorStore.getState().select('c1')
    useEditorStore.getState().select('t1', 'add')
    expect(new Set(useEditorStore.getState().selectedClipIds)).toEqual(new Set(['c1', 't1']))

    useEditorStore.getState().groupSelected()
    const grouped = useEditorStore
      .getState()
      .selectedClipIds.map((id) => allClips().find((clip) => clip.id === id))
    expect(grouped[0]?.groupId).toBeTruthy()
    expect(grouped[1]?.groupId).toBe(grouped[0]?.groupId)

    useEditorStore.getState().move('c1', 5)
    expect(videoClips()[0].start).toBe(5)
    const text = useEditorStore
      .getState()
      .doc.tracks.find((track) => track.kind === 'text')!.clips.find((clip) => clip.id === 't1')!
    expect(text.start).toBe(7)

    useEditorStore.getState().ungroupSelected()
    expect(
      allClips().every((clip) => !clip.groupId)
    ).toBe(true)
  })

  it('locked tracks block clip edits until unlocked', () => {
    const track = useEditorStore.getState().doc.tracks.find((item) => item.kind === 'video')!
    useEditorStore.getState().updateTrackState(track.id, { locked: true })
    useEditorStore.getState().move('c1', 4)
    expect(videoClips()[0].start).toBe(0)
    useEditorStore.getState().remove('c1')
    expect(videoClips()).toHaveLength(1)
    useEditorStore.getState().updateClip('c1', { opacity: 0.25 })
    expect(videoClips()[0].opacity).toBeUndefined()

    useEditorStore.getState().updateTrackState(track.id, { locked: false })
    useEditorStore.getState().move('c1', 4)
    expect(videoClips()[0].start).toBe(4)
  })

  it('links exactly one video/audio pair and keeps it selected and moving together', () => {
    const audioTrack = useEditorStore.getState().doc.tracks.find((track) => track.kind === 'audio')!
    useEditorStore.getState().addClip(audioTrack.id, {
      id: 'audio1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10,
      volume: 1, muted: false
    })
    useEditorStore.getState().select('c1')
    useEditorStore.getState().select('audio1', 'add')
    useEditorStore.getState().linkSelected()

    const linkId = allClips().find((clip) => clip.id === 'c1')?.linkId
    expect(linkId).toBeTruthy()
    expect(allClips().find((clip) => clip.id === 'audio1')?.linkId).toBe(linkId)
    useEditorStore.getState().select('c1')
    expect(new Set(useEditorStore.getState().selectedClipIds)).toEqual(new Set(['c1', 'audio1']))

    useEditorStore.getState().move('c1', 3)
    expect(allClips().find((clip) => clip.id === 'c1')?.start).toBe(3)
    expect(allClips().find((clip) => clip.id === 'audio1')?.start).toBe(3)
  })

  it('does not keep stale relationships when duplicating or pasting a clip', () => {
    let related = setClipGroup(useEditorStore.getState().doc, ['c1'], 'g1')
    related = setClipLink(related, ['c1'], 'l1')
    useEditorStore.getState().setDoc(related)

    useEditorStore.getState().duplicate('c1')
    const duplicate = allClips().find((clip) => clip.id !== 'c1')!
    expect(duplicate.groupId).toBeUndefined()
    expect(duplicate.linkId).toBeUndefined()
    useEditorStore.getState().copy('c1')
    useEditorStore.getState().setPlayhead(25)
    useEditorStore.getState().paste()
    const pasted = allClips().find((clip) => clip.start === 25)!
    expect(pasted.groupId).toBeUndefined()
    expect(pasted.linkId).toBeUndefined()
  })

  it('stores snap preferences and markers in undoable project state', () => {
    useEditorStore.getState().updateSnapSettings({ grid: true, gridSeconds: 0.5 })
    useEditorStore.getState().setPlayhead(3.25)
    useEditorStore.getState().addMarker(undefined, 'Review')
    expect(useEditorStore.getState().doc.snap).toMatchObject({ grid: true, gridSeconds: 0.5 })
    expect(useEditorStore.getState().doc.markers).toMatchObject([
      { time: 3.25, label: 'Review' }
    ])
    useEditorStore.getState().undo()
    expect(useEditorStore.getState().doc.markers).toEqual([])
  })

  it('targets the selected clip, remembered lane or first unlocked lane of that kind', () => {
    const doc = addTrack(seeded(), 'video')
    const [base, overlay] = doc.tracks.filter(t => t.kind === 'video')
    const targets = { video: overlay.id }
    expect(mediaTarget(doc.tracks, 'video', 'c1', targets)?.id).toBe(base.id)
    expect(mediaTarget(doc.tracks, 'video', null, targets)?.id).toBe(overlay.id)
    expect(mediaTarget(doc.tracks, 'video', null, {})?.id).toBe(base.id)
    const lanes = timelineLanes(doc.tracks)
    const text = doc.tracks.find(t => t.kind === 'text')!
    expect(nearestMediaLane(lanes, 'video', text.id)?.id).toBe(overlay.id)
    const locked = doc.tracks.map(t => t.id === overlay.id ? { ...t, locked: true } : t)
    expect(nearestMediaLane(timelineLanes(locked), 'video', overlay.id)?.id).toBe(base.id)
    expect(mediaTarget(locked, 'video', null, targets)?.id).toBe(base.id)
  })

  it('places an overlay and linked audio at the requested time in one undo step', () => {
    const store = useEditorStore.getState()
    let doc = addTrack(addTrack(seeded(), 'video'), 'audio')
    doc = addAsset(doc, { id: 'av', type: 'video', path: 'av.mp4', duration: 2, hasAudio: true })
    const [base, overlay] = doc.tracks.filter(t => t.kind === 'video')
    const [voice, alternate] = doc.tracks.filter(t => t.kind === 'audio')
    store.setDoc(doc)
    store.setPlacementMode('free')
    useEditorStore.setState({ mediaTargets: { audio: alternate.id } })
    const before = useEditorStore.getState().doc
    store.placeClip(base.id, { id: 'cutaway', assetId: 'av', start: 4, inPoint: 0, outPoint: 2 })
    const after = useEditorStore.getState()
    const video = after.doc.tracks.find(t => t.id === overlay.id)!.clips[0]
    expect(video).toMatchObject({ id: 'cutaway', start: 4, muted: true, linkId: expect.any(String) })
    expect(after.doc.tracks.find(t => t.id === alternate.id)!.clips).toMatchObject([{ start: 4, linkId: video.linkId }])
    for (const id of [base.id, voice.id]) {
      expect(after.doc.tracks.find(t => t.id === id)).toEqual(before.tracks.find(t => t.id === id))
    }
    expect(after.past).toHaveLength(1)
    store.undo()
    expect(useEditorStore.getState().doc.tracks).toEqual(before.tracks)
  })

  it('creates free tracks for long music and stills without moving existing pieces', () => {
    const store = useEditorStore.getState()
    let doc = addAsset(seeded(), { id: 'music', type: 'audio', path: 'music.wav', duration: 1680 })
    doc = addAsset(doc, { id: 'still', type: 'image', path: 'still.png', duration: 0 })
    const audio = doc.tracks.find(t => t.kind === 'audio')!
    doc = addClipToTrack(doc, audio.id, { id: 'sound', assetId: 'music', start: 50, inPoint: 0, outPoint: 2 })
    store.setDoc(doc)
    store.setPlacementMode('free')
    const before = useEditorStore.getState().doc
    store.placeClip(audio.id, { id: 'song', assetId: 'music', start: 3, inPoint: 0, outPoint: 1680 })
    store.placeClip(doc.tracks[0].id, { id: 'image', assetId: 'still', start: 3, inPoint: 0, outPoint: 5 })
    const after = useEditorStore.getState().doc
    expect(after.tracks).toHaveLength(doc.tracks.length + 2)
    for (const track of before.tracks) expect(after.tracks.find(t => t.id === track.id)).toEqual(track)
    expect(allClips().filter(c => c.id === 'song' || c.id === 'image').map(c => c.start)).toEqual([3, 3])
  })

  it('treats visible nested clips as occupied in the root view and respects a nested edit scope', () => {
    const store = useEditorStore.getState()
    const doc = structuredClone(seeded())
    const base = doc.tracks[0]
    base.clips[0].sequenceId = 'first'
    doc.tracks.find(t => t.kind === 'audio')!.clips.push({
      id: 'narration', assetId: 'a1', start: 0, inPoint: 0, outPoint: 1,
      muted: false, volume: 1, sequenceId: 'second'
    })
    doc.sequences = [{ id: 'first', name: 'Primera' }, { id: 'second', name: 'Segunda' }]
    store.setDoc(doc)
    store.setPlacementMode('free')
    const clip = { id: 'root', assetId: 'a1', start: 2, inPoint: 0, outPoint: 1 }
    store.placeClip(base.id, clip)
    expect(videoClips()).toHaveLength(1)
    store.enterSequence('second')
    store.placeClip(base.id, { ...clip, id: 'nested' })
    expect(videoClips()[1]).toMatchObject({ id: 'nested', start: 2, sequenceId: 'second' })
  })

  it('inserts placed media as one undoable edit and opens a cross-track gap', () => {
    useEditorStore.getState().addAsset({
      id: 'a2', type: 'video', path: 'insert.mp4', duration: 2
    })
    const videoTrack = useEditorStore.getState().doc.tracks.find((track) => track.kind === 'video')!
    useEditorStore.getState().setPlacementMode('insert')
    useEditorStore.getState().placeClip(videoTrack.id, {
      id: 'inserted', assetId: 'a2', start: 4, inPoint: 0, outPoint: 2
    })
    expect(videoClips().map((clip) => [clip.id, clip.start, clipTimelineEndForTest(clip)])).toEqual([
      ['c1', 0, 4],
      ['inserted', 4, 6],
      [expect.stringMatching(/^clip_/), 6, 12]
    ])
    useEditorStore.getState().undo()
    expect(videoClips()).toMatchObject([{ id: 'c1', start: 0, inPoint: 0, outPoint: 10 }])
  })

  it('overwrites placed media without changing the project duration', () => {
    useEditorStore.getState().addAsset({
      id: 'a2', type: 'video', path: 'overwrite.mp4', duration: 2
    })
    const videoTrack = useEditorStore.getState().doc.tracks.find((track) => track.kind === 'video')!
    useEditorStore.getState().setPlacementMode('overwrite')
    useEditorStore.getState().placeClip(videoTrack.id, {
      id: 'replacement', assetId: 'a2', start: 3, inPoint: 0, outPoint: 2
    })
    expect(videoClips().map((clip) => [clip.id, clip.start, clip.inPoint, clip.outPoint])).toEqual([
      ['c1', 0, 0, 3],
      ['replacement', 3, 0, 2],
      [expect.stringMatching(/^clip_/), 5, 5, 10]
    ])
    expect(Math.max(...videoClips().map(clipTimelineEndForTest))).toBe(10)
  })

  it('reports a rejected overwrite in the timeline without changing the selection or history', () => {
    let doc = seeded()
    const video = doc.tracks.find(track => track.kind === 'video')!
    const audio = doc.tracks.find(track => track.kind === 'audio')!
    doc = addClipToTrack(doc, audio.id, {
      id: 'attached', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10, volume: 1, muted: false
    })
    useEditorStore.getState().setDoc(setClipLink(doc, ['c1', 'attached'], 'av'))
    useEditorStore.getState().setPlacementMode('overwrite')
    useEditorStore.getState().select('c1')
    const before = useEditorStore.getState()
    before.placeClip(video.id, { id: 'replacement', assetId: 'a1', start: 3, inPoint: 0, outPoint: 2 })
    const after = useEditorStore.getState()
    expect(after.doc).toBe(before.doc)
    expect(after.past).toBe(before.past)
    expect(after.selectedClipIds).toEqual(before.selectedClipIds)
    expect(after.timelineEditError).toMatch(/misma ventana/)
  })

  it('tracks edit tools and normalized In/Out points as transient state', () => {
    useEditorStore.getState().setTimelineTool('blade')
    useEditorStore.getState().setPlayhead(5)
    useEditorStore.getState().markOut()
    useEditorStore.getState().setPlayhead(2)
    useEditorStore.getState().markIn()
    expect(useEditorStore.getState()).toMatchObject({
      timelineTool: 'blade', editIn: 2, editOut: 5
    })
    useEditorStore.getState().markIn(6)
    expect(useEditorStore.getState()).toMatchObject({ editIn: 6, editOut: null })
    useEditorStore.getState().clearEditRange()
    expect(useEditorStore.getState()).toMatchObject({ editIn: null, editOut: null })
  })

  it('rolls matching linked A/V cuts together', () => {
    let doc = updateDocumentClip(seeded(), 'c1', { outPoint: 4 })
    const videoTrack = doc.tracks.find((track) => track.kind === 'video')!
    const audioTrack = doc.tracks.find((track) => track.kind === 'audio')!
    doc = addClipToTrack(doc, videoTrack.id, {
      id: 'c2', assetId: 'a1', start: 4, inPoint: 4, outPoint: 8
    })
    doc = addClipToTrack(doc, audioTrack.id, {
      id: 'a-left', assetId: 'a1', start: 0, inPoint: 0, outPoint: 4,
      volume: 1, muted: false
    })
    doc = addClipToTrack(doc, audioTrack.id, {
      id: 'a-right', assetId: 'a1', start: 4, inPoint: 4, outPoint: 8,
      volume: 1, muted: false
    })
    doc = setClipLink(setClipLink(doc, ['c1', 'a-left'], 'left-link'), ['c2', 'a-right'], 'right-link')
    useEditorStore.getState().setDoc(doc)
    useEditorStore.getState().roll('c1', 'out', 1)

    expect(allClips().find((clip) => clip.id === 'c1')).toMatchObject({ outPoint: 5 })
    expect(allClips().find((clip) => clip.id === 'c2')).toMatchObject({ start: 5, inPoint: 5 })
    expect(allClips().find((clip) => clip.id === 'a-left')).toMatchObject({ outPoint: 5 })
    expect(allClips().find((clip) => clip.id === 'a-right')).toMatchObject({ start: 5, inPoint: 5 })
  })

  it('overwrites a video with linked detached audio on the targeted audio track', () => {
    useEditorStore.getState().addAsset({
      id: 'a2', type: 'video', path: 'av.mp4', duration: 2, hasAudio: true
    })
    const videoTrack = useEditorStore.getState().doc.tracks.find((track) => track.kind === 'video')!
    useEditorStore.getState().setPlacementMode('overwrite')
    useEditorStore.getState().placeClip(videoTrack.id, {
      id: 'new-video', assetId: 'a2', start: 2, inPoint: 0, outPoint: 2
    })
    const newVideo = allClips().find((clip) => clip.id === 'new-video')!
    const newAudio = allClips().find(
      (clip) => clip.id !== 'new-video' && 'assetId' in clip && clip.assetId === 'a2'
    )!
    expect(newVideo).toMatchObject({ muted: true })
    expect(newVideo.linkId).toBeTruthy()
    expect(newAudio.linkId).toBe(newVideo.linkId)
    expect(newAudio).toMatchObject({ start: 2, inPoint: 0, outPoint: 2 })
  })

  it('coalesces rapid changes from one field into a single undo step', () => {
    useEditorStore.getState().updateClipCoalesced('c1', { opacity: 0.8 }, 'opacity')
    useEditorStore.getState().updateClipCoalesced('c1', { opacity: 0.5 }, 'opacity')
    useEditorStore.getState().updateClipCoalesced('c1', { opacity: 0.25 }, 'opacity')
    expect(useEditorStore.getState().past).toHaveLength(1)
    expect(videoClips()[0].opacity).toBe(0.25)

    useEditorStore.getState().undo()
    expect(videoClips()[0].opacity).toBeUndefined()
    useEditorStore.getState().redo()
    expect(videoClips()[0].opacity).toBe(0.25)
  })

  it('keeps different coalescing fields as distinct undo steps', () => {
    useEditorStore.getState().updateClipCoalesced('c1', { opacity: 0.5 }, 'opacity')
    useEditorStore.getState().updateClipCoalesced('c1', { speed: 2 }, 'speed')
    expect(useEditorStore.getState().past).toHaveLength(2)
    useEditorStore.getState().undo()
    expect(videoClips()[0]).toMatchObject({ opacity: 0.5 })
    expect(videoClips()[0].speed).toBeUndefined()
  })

  it('creates and isolates a nested sequence as one undoable edit', () => {
    const track = useEditorStore.getState().doc.tracks.find((item) => item.kind === 'video')!
    useEditorStore.getState().addClip(track.id, {
      id: 'c2', assetId: 'a1', start: 10, inPoint: 0, outPoint: 2
    })
    useEditorStore.getState().selectMany(['c1', 'c2'])
    useEditorStore.getState().createNestedSequence('Interview selects')
    const state = useEditorStore.getState()
    expect(state.doc.sequences).toHaveLength(1)
    expect(state.activeSequenceId).toBe(state.doc.sequences![0].id)
    expect(videoClips().every((clip) => clip.sequenceId === state.activeSequenceId)).toBe(true)
    state.undo()
    expect(useEditorStore.getState().doc.sequences).toHaveLength(0)
  })

  it('drops a reselected clip on redo of a partial unnest before Delete can remove it', () => {
    const st = useEditorStore.getState()
    st.split('c1', 5)
    const [first, second] = videoClips()
    st.selectMany([first.id, second.id])
    st.createNestedSequence('Interview')
    const sequenceId = useEditorStore.getState().activeSequenceId!
    st.select(first.id)
    st.unnestSelection()
    st.undo()
    expect(videoClips()[0].sequenceId).toBe(sequenceId)
    st.select(first.id)
    expect(useEditorStore.getState().selectedClipId).toBe(first.id)
    st.redo()
    const restored = useEditorStore.getState()
    expect(restored.activeSequenceId).toBe(sequenceId)
    expect(videoClips()[0].sequenceId).toBeUndefined()
    expect(videoClips()[1].sequenceId).toBe(sequenceId)
    st.removeSelection()
    expect(useEditorStore.getState().doc).toBe(restored.doc)
    expect(restored.selectedClipId).toBeNull()
    expect(restored.selectedClipIds).toEqual([])
  })

  it('clears an unnested selection immediately while keeping visible main-timeline selection on undo', () => {
    const st = useEditorStore.getState()
    st.split('c1', 5)
    st.selectMany(videoClips().map(clip => clip.id))
    st.createNestedSequence('Interview')
    st.select('c1')
    st.unnestSelection()
    expect(useEditorStore.getState().selectedClipIds).toEqual([])
    st.enterSequence(null)
    st.select('c1')
    st.undo()
    expect(useEditorStore.getState()).toMatchObject({
      activeSequenceId: null, selectedClipId: 'c1', selectedClipIds: ['c1']
    })
  })

  it('rejects stale deletion targets outside the active nested sequence and scopes ripple deletion to it', () => {
    const doc = structuredClone(seeded())
    doc.sequences = [{ id: 'nested', name: 'Interview' }]
    const video = doc.tracks.find(track => track.kind === 'video')!
    video.clips.push({ ...video.clips[0], id: 'inside', sequenceId: 'nested' })
    const st = useEditorStore.getState()
    st.setDoc(doc)
    st.enterSequence('nested')
    const before = useEditorStore.getState().doc
    useEditorStore.setState({ selectedClipId: 'c1', selectedClipIds: ['c1'] })
    st.remove('c1')
    st.removeSelection()
    st.removeSelection(true)
    expect(st.rippleRemove('c1')).toBe('clip-not-found')
    expect(useEditorStore.getState().doc).toBe(before)
    st.select('inside')
    st.removeSelection(true)
    expect(videoClips().map(clip => clip.id)).toEqual(['c1'])
  })

  it('keeps only surviving visible clips in a nested sequence after track removal and group expansion', () => {
    const doc = structuredClone(addTrack(seeded(), 'video'))
    doc.sequences = [{ id: 'nested', name: 'Interview' }]
    const videos = doc.tracks.filter(track => track.kind === 'video')
    const video = videos.find(track => track.clips.length)!
    const other = videos.find(track => !track.clips.length)!
    video.clips[0].groupId = 'shared'
    video.clips.push({ ...video.clips[0], id: 'inside', sequenceId: 'nested' })
    other.clips.push({ ...video.clips[0], id: 'removed', sequenceId: 'nested', groupId: undefined })
    const st = useEditorStore.getState()
    st.setDoc(doc)
    st.enterSequence('nested')
    st.selectMany(['removed', 'inside'])
    st.removeTrack(other.id)
    expect(useEditorStore.getState()).toMatchObject({ selectedClipId: 'inside', selectedClipIds: ['inside'] })
    st.removeSelection()
    expect(videoClips().map(clip => clip.id)).toEqual(['c1'])
  })

  it('removes empty nested sequence metadata and rejects unknown sequence views', () => {
    const track = useEditorStore.getState().doc.tracks.find((item) => item.kind === 'video')!
    useEditorStore.getState().addClip(track.id, {
      id: 'c2', assetId: 'a1', start: 10, inPoint: 0, outPoint: 2
    })
    useEditorStore.getState().selectMany(['c1', 'c2'])
    useEditorStore.getState().createNestedSequence('Temporary')
    const sequenceId = useEditorStore.getState().activeSequenceId!
    useEditorStore.getState().enterSequence('missing')
    expect(useEditorStore.getState().activeSequenceId).toBe(sequenceId)
    useEditorStore.getState().unnestSelection()
    expect(useEditorStore.getState().doc.sequences).toEqual([])
    expect(useEditorStore.getState().activeSequenceId).toBeNull()
  })

  it('tags edits made inside a nested sequence and clamps navigation to its duration', () => {
    const track = useEditorStore.getState().doc.tracks.find((item) => item.kind === 'video')!
    useEditorStore.getState().addClip(track.id, {
      id: 'c2', assetId: 'a1', start: 10, inPoint: 0, outPoint: 2
    })
    useEditorStore.getState().selectMany(['c1', 'c2'])
    useEditorStore.getState().createNestedSequence('Nested edit')
    const sequenceId = useEditorStore.getState().activeSequenceId!

    useEditorStore.getState().addClip(track.id, {
      id: 'inside', assetId: 'a1', start: 0, inPoint: 0, outPoint: 1
    })
    expect(videoClips().find((clip) => clip.id === 'inside')).toMatchObject({
      start: 12,
      sequenceId
    })

    useEditorStore.getState().enterSequence(null)
    useEditorStore.getState().setPlayhead(50)
    useEditorStore.getState().enterSequence(sequenceId)
    expect(useEditorStore.getState().playhead).toBe(13)
  })

  it('applies a stepped speed ramp as one history action', () => {
    useEditorStore.getState().applySpeedRamp('c1', [0.5, 1, 2])
    expect(videoClips()).toHaveLength(3)
    expect(useEditorStore.getState().past).toHaveLength(1)
    useEditorStore.getState().undo()
    expect(videoClips()).toHaveLength(1)
  })

  it('copies and pastes a mixed multi-clip block preserving relative timing, renewed groups/links, deep clone and single undo', () => {
    const store = useEditorStore.getState()
    let doc = createProject({ name: 'multi', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/v.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    const at = doc.tracks.find((t) => t.kind === 'audio')!
    const tt = doc.tracks.find((t) => t.kind === 'text')!
    doc = addTrack(doc, 'effect')
    const fxTrack = doc.tracks.find((t) => t.kind === 'effect')!

    doc = addClipToTrack(doc, vt.id, {
      id: 'v1', assetId: 'a1', start: 2, inPoint: 0, outPoint: 3, muted: true,
      speedRampId: 'ramp-orig', speedRampStep: 0, speedRampTotal: 2,
      multicam: { groupId: 'mc-1', segmentId: 'seg-1', angle: 0, active: true }
    })
    doc = addClipToTrack(doc, at.id, {
      id: 'au1', assetId: 'a1', start: 2, inPoint: 0, outPoint: 3, volume: 1, muted: false
    })
    doc = addClipToTrack(doc, tt.id, {
      id: 't1', start: 2.5, end: 4, text: 'Título', source: 'manual',
      style: { fontFamily: 'Arial', fontSize: 64, color: '#ffffff', italic: false, x: 0.5, y: 0.5, align: 'center' }
    })
    doc = addClipToTrack(doc, fxTrack.id, {
      id: 'fx1', start: 3.2, end: 4.7, effect: { type: 'glitch', intensity: 0.6 }
    })
    doc = setClipLink(doc, ['v1', 'au1'], 'link-orig')
    doc = setClipGroup(doc, ['v1', 'au1', 't1', 'fx1'], 'group-orig')
    store.setDoc(doc)

    store.selectMany(['v1', 'au1', 't1', 'fx1'])
    store.copy('v1')

    // Clipboard remains compatible with single-clip consumers (e.g. PasteAttributes).
    const clipBoard = useEditorStore.getState().clipboard!
    expect(clipBoard.clip.id).toBe('v1')
    expect(clipBoard.trackId).toBe(vt.id)
    expect(clipBoard.trackKind).toBe('video')
    expect(clipBoard.items).toHaveLength(4)

    // Editing the original after copying must not mutate the clipboard snapshot.
    store.updateClip('t1', { text: 'Editado después' })
    const pastBeforePaste = useEditorStore.getState().past.length

    store.setPlayhead(10)
    store.paste()

    const after = useEditorStore.getState()
    expect(after.past).toHaveLength(pastBeforePaste + 1)
    expect(after.selectedClipIds).toHaveLength(4)
    expect(after.selectedClipId).toBe(after.selectedClipIds[0])

    const pasted = after.selectedClipIds.map((id) => allClips().find((c) => c.id === id)!)
    expect(pasted).toHaveLength(4)
    const originalIds = new Set(['v1', 'au1', 't1', 'fx1'])
    for (const c of pasted) expect(originalIds.has(c.id)).toBe(false)

    const pastedVideo = pasted.find((c) => 'assetId' in c && c.muted === true)!
    const pastedAudio = pasted.find((c) => 'assetId' in c && c.muted === false)!
    const pastedText = pasted.find((c) => 'text' in c)!
    const pastedFx = pasted.find((c): c is EffectClip => 'effect' in c && !('assetId' in c))!

    expect(pastedVideo.start).toBeCloseTo(10)
    expect(clipTimelineEnd(pastedVideo)).toBeCloseTo(13)
    expect(pastedAudio.start).toBeCloseTo(10)
    expect(clipTimelineEnd(pastedAudio)).toBeCloseTo(13)
    expect(pastedText.start).toBeCloseTo(10.5)
    expect(pastedText.end).toBeCloseTo(12)
    expect(pastedText.text).toBe('Título')
    expect(pastedFx.start).toBeCloseTo(11.2)
    expect(pastedFx.end).toBeCloseTo(12.7)

    // Renewed groupId and linkId shared internally, distinct from originals.
    expect(pastedVideo.groupId).toBeTruthy()
    expect(pastedVideo.groupId).not.toBe('group-orig')
    expect(pasted.every((c) => c.groupId === pastedVideo.groupId)).toBe(true)

    expect(pastedVideo.linkId).toBeTruthy()
    expect(pastedVideo.linkId).not.toBe('link-orig')
    expect(pastedAudio.linkId).toBe(pastedVideo.linkId)
    expect(pastedText.linkId).toBeUndefined()
    expect(pastedFx.linkId).toBeUndefined()

    // Partial multicam / speedRamp metadata stripped.
    expect('multicam' in pastedVideo && pastedVideo.multicam).toBeFalsy()
    expect(pastedVideo.speedRampId).toBeUndefined()
    expect(pastedVideo.speedRampStep).toBeUndefined()
    expect(pastedVideo.speedRampTotal).toBeUndefined()

    // Single undo removes the entire pasted block at once.
    store.undo()
    expect(allClips().map((c) => c.id).sort()).toEqual(['au1', 'fx1', 't1', 'v1'])
  })

  it('strips orphan linkId when only one side of a linked pair is in the copied block', () => {
    const store = useEditorStore.getState()
    let doc = seeded()
    const audioTrack = doc.tracks.find((t) => t.kind === 'audio')!
    const textTrack = doc.tracks.find((t) => t.kind === 'text')!
    doc = addClipToTrack(doc, audioTrack.id, {
      id: 'au1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10, volume: 1, muted: false
    })
    doc = addClipToTrack(doc, textTrack.id, {
      id: 't1', start: 1, end: 3, text: 'hola', source: 'manual',
      style: { fontFamily: 'Arial', fontSize: 48, color: '#ffffff', italic: false, x: 0.5, y: 0.5, align: 'center' }
    })
    doc = setClipLink(doc, ['c1', 'au1'], 'av-link')
    store.setDoc(doc)

    // Simulate selecting only the video side + text (excluding the linked audio clip).
    useEditorStore.setState({ selectedClipId: 'c1', selectedClipIds: ['c1', 't1'] })
    store.copy('c1')
    store.setPlayhead(15)
    store.paste()

    const pasted = useEditorStore.getState().selectedClipIds.map((id) => allClips().find((c) => c.id === id)!)
    expect(pasted).toHaveLength(2)
    const pastedVideo = pasted.find((c) => 'assetId' in c)!
    const pastedText = pasted.find((c) => 'text' in c)!
    expect(pastedVideo.start).toBeCloseTo(15)
    expect(pastedText.start).toBeCloseTo(16)
    expect(pastedVideo.linkId).toBeUndefined()
    expect(pastedText.linkId).toBeUndefined()
  })

  it('respects locked tracks and avoids collisions by using free or newly created tracks, reverting cleanly on undo', () => {
    const store = useEditorStore.getState()
    let doc = seeded()
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    const at = doc.tracks.find((t) => t.kind === 'audio')!
    const tt = doc.tracks.find((t) => t.kind === 'text')!
    doc = addClipToTrack(doc, at.id, {
      id: 'au1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 10, volume: 1, muted: false
    })
    doc = addClipToTrack(doc, tt.id, {
      id: 't1', start: 1, end: 2, text: 'nota', source: 'manual',
      style: { fontFamily: 'Arial', fontSize: 48, color: '#ffffff', italic: false, x: 0.5, y: 0.5, align: 'center' }
    })
    doc = setClipLink(doc, ['c1', 'au1'], 'link-1')
    store.setDoc(doc)

    store.selectMany(['c1', 'au1', 't1'])
    store.copy('c1')

    // Lock the original video and text tracks; leave audio unlocked (but occupied at t = 0).
    store.updateTrackState(vt.id, { locked: true })
    store.updateTrackState(tt.id, { locked: true })
    const beforePaste = useEditorStore.getState().doc

    // Paste at t = 0 where original audio is also occupied and video/text tracks are locked.
    store.setPlayhead(0)
    store.paste()

    const afterPaste = useEditorStore.getState().doc
    // Locked original video and text tracks were not modified.
    expect(afterPaste.tracks.find((t) => t.id === vt.id)?.clips).toEqual(beforePaste.tracks.find((t) => t.id === vt.id)?.clips)
    expect(afterPaste.tracks.find((t) => t.id === tt.id)?.clips).toEqual(beforePaste.tracks.find((t) => t.id === tt.id)?.clips)
    // Original audio clip on occupied track stays untouched; pasted audio lands on a new track at t = 0.
    expect(afterPaste.tracks.find((t) => t.id === at.id)?.clips).toEqual(beforePaste.tracks.find((t) => t.id === at.id)?.clips)

    const pasted = useEditorStore.getState().selectedClipIds.map((id) => allClips().find((c) => c.id === id)!)
    expect(pasted).toHaveLength(3)
    const pastedVideo = pasted.find((c) => 'assetId' in c && !('volume' in c && 'muted' in c && c.muted === false))!
    const pastedAudio = pasted.find((c) => 'assetId' in c && c.id !== pastedVideo.id)!
    const pastedText = pasted.find((c) => 'text' in c)!
    expect(pastedVideo.start).toBeCloseTo(0)
    expect(pastedAudio.start).toBeCloseTo(0)
    expect(pastedText.start).toBeCloseTo(1)
    expect(pastedVideo.linkId).toBeTruthy()
    expect(pastedVideo.linkId).toBe(pastedAudio.linkId)
    expect(pastedVideo.linkId).not.toBe('link-1')

    // Single undo reverts all pasted clips and newly created tracks cleanly.
    store.undo()
    expect(useEditorStore.getState().doc.tracks).toEqual(beforePaste.tracks)
  })

  it('invalidates multi-clip clipboard when any item references a removed or missing asset, while keeping self-contained text/effect blocks', () => {
    const store = useEditorStore.getState()
    let doc = seeded()
    const tt = doc.tracks.find((t) => t.kind === 'text')!
    doc = addTrack(doc, 'effect')
    const fxt = doc.tracks.find((t) => t.kind === 'effect')!
    doc = addClipToTrack(doc, tt.id, {
      id: 't1', start: 0, end: 2, text: 'hi', source: 'manual',
      style: { fontFamily: 'Arial', fontSize: 48, color: '#ffffff', italic: false, x: 0.5, y: 0.5, align: 'center' }
    })
    doc = addClipToTrack(doc, fxt.id, {
      id: 'fx1', start: 0.5, end: 1.5, effect: { type: 'flash', intensity: 0.5 }
    })
    store.setDoc(doc)

    // Primary clip is text, secondary clip is media ('a1'). Deleting 'a1' must invalidate clipboard.
    useEditorStore.setState({ selectedClipId: 't1', selectedClipIds: ['t1', 'c1'] })
    store.copy('t1')
    expect(useEditorStore.getState().clipboard?.items).toHaveLength(2)
    store.removeAsset('a1')
    expect(useEditorStore.getState().clipboard).toBeNull()

    // Self-contained text + effect block survives switching to another project.
    useEditorStore.setState({ selectedClipId: 't1', selectedClipIds: ['t1', 'fx1'] })
    store.copy('t1')
    expect(useEditorStore.getState().clipboard?.items).toHaveLength(2)
    store.setDoc(createProject({ name: 'Other', width: 1920, height: 1080 }))
    expect(useEditorStore.getState().clipboard?.items).toHaveLength(2)
  })
})

function clipTimelineEndForTest(clip: VideoClip): number {
  return clip.start + (clip.outPoint - clip.inPoint) / (clip.speed ?? 1)
}
