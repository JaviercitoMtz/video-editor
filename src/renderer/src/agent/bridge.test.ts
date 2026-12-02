import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProject } from '@shared/document/ops'
import { isProjectDocument } from '@shared/document/validation'
import { useEditorStore } from '@renderer/store/editor-store'
import { handleAgentAction } from './bridge'
import { requestedFontWeight } from '@shared/subtitles/text-style'

beforeEach(() => {
  useEditorStore.getState().setDoc(createProject({ name: 'Before', width: 1920, height: 1080, fps: 30 }))
})
afterEach(() => vi.unstubAllGlobals())

describe('agent command transactions', () => {
  const apply = async (...commands: object[]) =>
    await handleAgentAction('apply', { commands }) as {
      doc: ReturnType<typeof createProject>
      commandResults: Array<{ applied: boolean; clipId?: string; trackId?: string; start?: number; reason?: string }>
    }

  it('merges a partial style and rejects incomplete text styles on load', async () => {
    const { doc } = await apply({ op: 'addText', text: 'Safe', at: 0 })
    const track = doc.tracks.find(t => t.kind === 'text')!
    const clip = track.clips[0]
    const edited = await apply({ op: 'update', clipId: clip.id, patch: { style: { color: '#ff0000' } } })
    expect(edited.doc.tracks.find(t => t.kind === 'text')!.clips[0].style)
      .toEqual({ ...clip.style, color: '#ff0000' })
    const malformed = { ...doc, tracks: [{ ...track, clips: [{ ...clip, style: { color: '#ff0000' } }] }] }
    expect(isProjectDocument(malformed)).toBe(false)
  })

  it('validates numeric weight from creation and patches and still honors legacy bold patches', async () => {
    const created = await apply({ op: 'addText', text: 'Hola', at: 0, style: { fontFamily: 'Montserrat', fontWeight: 900 } })
    const title = (doc: ReturnType<typeof createProject>) => doc.tracks.find(t => t.kind === 'text')!.clips[0]
    const clipId = title(created.doc).id
    expect(requestedFontWeight(title(created.doc).style)).toBe(900)
    const changed = await apply({ op: 'update', clipId, patch: { style: { bold: true } } })
    expect(requestedFontWeight(title(changed.doc).style)).toBe(700)
    const withBoth = await apply({ op: 'update', clipId, patch: { style: { bold: false, fontWeight: 775 } } })
    expect(requestedFontWeight(title(withBoth.doc).style)).toBe(775)
    for (const fontWeight of [99, 901, '900', Infinity, null]) {
      await expect(apply({ op: 'update', clipId, patch: { style: { fontWeight } } })).rejects.toThrow(/style|finite/)
      await expect(apply({ op: 'addText', text: 'Invalid', at: 2, style: { fontWeight } })).rejects.toThrow(/style|finite/)
    }
    expect(useEditorStore.getState().doc).toBe(withBoth.doc)
  })

  it('leaves a concurrent edit open even when the recovery copy succeeds', async () => {
    let finish!: (result: { id: string }) => void
    const preserved = vi.fn(() => new Promise<{ id: string }>(resolve => { finish = resolve }))
    vi.stubGlobal('window', { api: { preserveProject: preserved } })
    const opened = useEditorStore.getState()
    const replacement = createProject({ name: 'Other', width: 1280, height: 720 })
    const load = handleAgentAction('apply', { force: true, commands: [{ op: 'setDoc', doc: replacement }] })
    opened.setProjectName('Edit while backing up')
    finish({ id: 'open-test' })
    await expect(load).rejects.toMatchObject({ code: 'revision_conflict' })
    expect(preserved).toHaveBeenCalledWith(opened.doc, null, true)
    expect(useEditorStore.getState().doc.name).toBe('Edit while backing up')
    expect(useEditorStore.getState().doc.id).toBe(opened.doc.id)
  })

  it('fails the entire batch when a locked track prevents text creation', async () => {
    const store = useEditorStore.getState()
    store.updateTrackState(store.doc.tracks.find(t => t.kind === 'text')!.id, { locked: true })
    const before = useEditorStore.getState()
    await expect(apply(
      { op: 'setProjectName', name: 'Incomplete batch' },
      { op: 'addText', text: 'Blocked', at: 0 }
    )).rejects.toThrow(/locked/i)
    expect(useEditorStore.getState()).toBe(before)
  })

  it('reports actual media placement and rejects unknown fields and zero scale', async () => {
    const asset = { id: 'image', type: 'image', path: 'C:/source.png', duration: 0 }
    await apply({ op: 'addAsset', asset }, { op: 'addMedia', assetId: asset.id, at: 4 })
    const edited = await apply({ op: 'addMedia', assetId: asset.id, at: 5 })
    const track = edited.doc.tracks.find(t => t.kind === 'video')!
    const clip = track.clips[1]
    expect(edited.commandResults[0]).toMatchObject({
      applied: true, clipId: clip.id, trackId: track.id, start: clip.start, reason: expect.any(String)
    })
    expect(clip.start).not.toBe(5)
    for (const patch of [{ crop: { width: 0 } }, { foo: true }, { transform: { x: 0, y: 0, scale: 0, rotation: 0 } }]) {
      await expect(apply({ op: 'update', clipId: clip.id, patch })).rejects.toThrow(Object.keys(patch)[0])
    }
  })

  it('creates a fileless color clip, updates its color and preserves it in roundtrips', async () => {
    const added = await apply({ op: 'addColor', color: '#102030', at: 1, duration: 2, ref: 'reel:background' })
    const track = added.doc.tracks.find(t => t.kind === 'video')!
    const clip = track.clips[0]
    expect(clip.origin).toMatchObject({ by: 'agent', ref: 'reel:background' })
    expect(added.doc.assets[0]).toMatchObject({ type: 'color', color: '#102030', duration: 0 })
    expect(added.doc.assets[0]).not.toHaveProperty('path')
    const edited = await apply({ op: 'update', clipId: clip.id, patch: { color: '#ff3300', opacity: 0.5, outPoint: 5 } })
    expect(edited.doc.tracks.find(t => t.kind === 'video')!.clips[0]).toMatchObject({
      color: '#ff3300', opacity: 0.5, outPoint: 5
    })
    expect(isProjectDocument(JSON.parse(JSON.stringify(edited.doc)))).toBe(true)
    const before = useEditorStore.getState()
    for (const command of [
      { op: 'addColor', color: 'red', duration: 1 },
      { op: 'addColor', color: '#123456', duration: 0 },
      { op: 'update', clipId: clip.id, patch: { color: '#xyz123' } },
      { op: 'update', clipId: clip.id, patch: { speed: 2 } }
    ]) await expect(apply(command)).rejects.toMatchObject({ details: { index: 0 } })
    expect(useEditorStore.getState()).toBe(before)
  })

  it('creates a timeline vignette and rejects per-clip use or invalid intensity', async () => {
    const asset = { id: 'still', type: 'image', path: 'C:/still.png', duration: 0 }
    const added = await apply(
      { op: 'addAsset', asset },
      { op: 'addMedia', assetId: asset.id },
      { op: 'addEffect', type: 'vignette', intensity: 0.75, at: 2, duration: 1, ref: 'reel:fx' }
    )
    expect(added.doc.tracks.find(t => t.kind === 'effect')?.clips[0]).toMatchObject({
      start: 2, end: 3, effect: { type: 'vignette', intensity: 0.75 }, origin: { by: 'agent', ref: 'reel:fx' }
    })
    await expect(apply({ op: 'addEffect', type: 'vignette', intensity: 2 })).rejects.toThrow(/range/)
    await expect(apply({ op: 'update', clipId: added.commandResults[1].clipId, patch: { effect: { type: 'vignette' } } })).rejects.toMatchObject({ details: { index: 0 } })
  })

  it('merges, validates and clears the normalized source crop', async () => {
    const asset = { id: 'still', type: 'image', path: 'C:/still.png', duration: 0 }
    const added = await apply({ op: 'addAsset', asset }, { op: 'addMedia', assetId: asset.id })
    const clipId = added.commandResults[1].clipId
    const video = (doc: ReturnType<typeof createProject>) => doc.tracks.find(t => t.kind === 'video')!.clips[0]
    const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.7 }
    await apply({ op: 'update', clipId, patch: { crop } })
    const edited = await apply({ op: 'update', clipId, patch: { crop: { x: 0.25 } } })
    expect(video(edited.doc).crop).toEqual({ ...crop, x: 0.25 })
    await expect(apply({ op: 'update', clipId, patch: { crop: { width: 0.9 } } })).rejects.toThrow(/crop/)
    await expect(apply({ op: 'update', clipId, patch: { crop: { height: 0 } } })).rejects.toThrow(/crop/)
    expect(video((await apply({ op: 'update', clipId, patch: { crop: null } })).doc).crop).toBeUndefined()
  })

  it('appends a silent hold from a trimmed, sped-up linked video in one undo step', async () => {
    const asset = { id: 'movie', type: 'video', path: 'C:/movie.mp4', duration: 6, hasAudio: true }
    const added = await apply({ op: 'addAsset', asset }, { op: 'addMedia', assetId: asset.id })
    const clipId = added.commandResults[1].clipId
    await apply({ op: 'update', clipId, patch: { inPoint: 2, outPoint: 5, speed: 2 } })
    const before = useEditorStore.getState().doc
    const audio = before.tracks.find(t => t.kind === 'audio')
    const frozen = await apply({ op: 'freezeFrame', clipId, at: 1.25, duration: 1, ref: 'reel:tail' })
    const track = frozen.doc.tracks.find(t => t.kind === 'video')!
    expect(track.clips[1]).toMatchObject({
      assetId: asset.id, start: 1.5, inPoint: 0, outPoint: 1, freezeFrame: 4.5, muted: true,
      origin: { by: 'agent', ref: 'reel:tail' }
    })
    expect(track.clips[1].linkId).toBeUndefined()
    expect(frozen.doc.tracks.find(t => t.kind === 'audio')).toBe(audio)
    expect(isProjectDocument(frozen.doc)).toBe(true)
    const store = useEditorStore.getState()
    store.trim(track.clips[1].id, 'out', 7)
    expect(useEditorStore.getState().doc.tracks.find(t => t.kind === 'video')!.clips[1].outPoint).toBe(8)
    store.undo()
    store.undo()
    expect(useEditorStore.getState().doc).toEqual(before)
    await expect(apply({ op: 'freezeFrame', clipId, at: 0.5, start: 0.5, duration: 0.25 })).rejects.toThrow(/overlaps/)
    store.updateTrackState(track.id, { locked: true })
    await expect(apply({ op: 'freezeFrame', clipId, at: 1.5, duration: 0.5 })).rejects.toThrow(/locked/)
  })

  it('merges media properties and clears optional objects with null', async () => {
    const asset = { id: 'image', type: 'image', path: 'C:/source.png', duration: 0 }
    const added = await apply({ op: 'addAsset', asset }, { op: 'addMedia', assetId: asset.id })
    const clipId = added.commandResults[1].clipId
    const video = (doc: ReturnType<typeof createProject>) => doc.tracks.find(track => track.kind === 'video')!.clips[0]
    await apply({ op: 'update', clipId, patch: {
      transform: { scale: 1.5 }, adjust: { gamma: 1.2 }, audio: { pan: -0.2 }, effect: { type: 'shake', freq: 3 }
    } })
    const merged = await apply({ op: 'update', clipId, patch: {
      transform: { x: 12 }, adjust: { saturation: 1.2 }, audio: { normalize: true }, effect: { intensity: 0.4 }
    } })
    expect(video(merged.doc)).toMatchObject({
      transform: { x: 12, y: 0, scale: 1.5, rotation: 0 },
      adjust: { saturation: 1.2, gamma: 1.2 }, audio: { normalize: true, pan: -0.2 },
      effect: { type: 'shake', intensity: 0.4, freq: 3 }
    })
    const cleared = await apply({ op: 'update', clipId, patch: {
      transform: null, adjust: null, audio: null, effect: null
    } })
    expect(video(cleared.doc)).toMatchObject({ transform: undefined, adjust: undefined, audio: undefined, effect: undefined })
  })

  it('rejects cuts outside the requested clip and splits only its descendants', async () => {
    const { doc } = await apply(
      { op: 'addText', text: 'A', at: 0, duration: 1 },
      { op: 'addText', text: 'B', at: 2, duration: 2 },
      { op: 'addText', text: 'Overlap', at: 0.2, duration: 0.8 }
    )
    const [a] = doc.tracks.find(t => t.kind === 'text')!.clips
    await expect(apply({ op: 'split', clipId: a.id, times: [0.3, 3] })).rejects.toThrow(/strictly between/)
    expect(useEditorStore.getState().doc).toBe(doc)
    const result = await apply({ op: 'split', clipId: a.id, times: [0.3, 0.6] })
    const clips = result.doc.tracks.find(t => t.kind === 'text')!.clips
    expect(clips.filter(clip => clip.text === 'A').map(clip => clip.start)).toEqual([0, 0.3, 0.6])
    expect(clips.filter(clip => clip.text !== 'A')).toEqual(doc.tracks.find(t => t.kind === 'text')!.clips.slice(1))
  })

  it('reports rejected linked moves and ripple removals and rolls back their batch', async () => {
    const one = { id: 'plain', type: 'video', path: 'C:/plain.mp4', duration: 2 }
    const two = { id: 'linked', type: 'video', path: 'C:/linked.mp4', duration: 2, hasAudio: true }
    const { doc, commandResults } = await apply({ op: 'addAsset', asset: one }, { op: 'addAsset', asset: two },
      { op: 'addMedia', assetId: one.id, at: 0 }, { op: 'addMedia', assetId: two.id, at: 2 })
    const plain = commandResults[2].clipId
    const linked = commandResults[3].clipId
    for (const command of [
      { op: 'move', clipId: linked, start: 7, includeLinked: false },
      { op: 'remove', clipId: plain, ripple: true }
    ]) {
      await expect(apply({ op: 'setProjectName', name: 'Uncommitted' }, command)).rejects.toMatchObject({
        details: { index: 1, commandResults: [{ applied: false, reason: 'rolled_back' }, { applied: false, reason: 'incompatible-link' }] }
      })
      expect(useEditorStore.getState().doc).toBe(doc)
    }
    const removed = await apply({ op: 'remove', clipId: linked, ripple: true })
    expect(removed.commandResults[0]).toEqual({ applied: true, reason: 'removed' })
    expect(removed.doc.tracks.find(track => track.kind === 'audio')!.clips).toHaveLength(0)
  })

  it('records agent batch provenance, subtitle metadata and subsequent user edits', async () => {
    const words = [{ text: 'Hola', start: 0, end: 0.5 }]
    await handleAgentAction('apply', {
      origin: { batch: 'reel', label: 'Captions' },
      commands: [{ op: 'addText', text: 'Hola', at: 0, source: 'transcription', speaker: 'A', words, ref: 'reel:subs:12' }]
    })
    const store = useEditorStore.getState()
    const track = store.doc.tracks.find(t => t.kind === 'text')!
    const [clip] = track.clips
    const origin = { by: 'agent', batch: 'reel', label: 'Captions', ref: 'reel:subs:12' }
    expect(clip).toMatchObject({ origin, source: 'transcription', speaker: 'A', words })
    await apply({ op: 'update', clipId: clip.id, patch: { text: 'Hola de nuevo' } })
    const current = () => useEditorStore.getState().doc.tracks.find(t => t.kind === 'text')!.clips
    expect(current()[0].origin).toEqual(origin)
    store.updateClip(clip.id, { text: 'Corrección' })
    expect(current()[0].origin).toEqual({ ...origin, touchedByUser: true })
    store.addClip(track.id, { ...clip, id: 'from-ui', start: 3, end: 4, origin: undefined })
    expect(current().find(item => item.id === 'from-ui')?.origin).toEqual({ by: 'user' })
  })

  it('lets only the owner accept agent clips: update and batch origin cannot set or clear accepted', async () => {
    await apply({ op: 'addText', text: 'Revisar', at: 0, ref: 'reel:subs:1' })
    const clipId = useEditorStore.getState().doc.tracks.find(t => t.kind === 'text')!.clips[0].id
    const before = useEditorStore.getState().doc
    await expect(apply({ op: 'update', clipId, patch: { origin: { by: 'agent', accepted: true } } })).rejects.toThrow(/origin/)
    await expect(handleAgentAction('apply', {
      origin: { batch: 'reel', accepted: true }, commands: [{ op: 'setProjectName', name: 'x' }]
    })).rejects.toThrow(/origin/)
    expect(useEditorStore.getState().doc).toBe(before)

    expect(useEditorStore.getState().setAgentClipsAccepted([clipId], true)).toBe(1)
    const accepted = useEditorStore.getState().doc
    await expect(apply({ op: 'update', clipId, patch: { origin: { by: 'agent' } } })).rejects.toThrow(/origin/)
    expect(useEditorStore.getState().doc).toBe(accepted)
    const { doc } = await handleAgentAction('getDoc', {}) as { doc: typeof accepted }
    expect(doc.tracks.find(t => t.kind === 'text')!.clips[0].origin).toMatchObject({ by: 'agent', ref: 'reel:subs:1', accepted: true })
  })

  it('adds regional censorship atomically and rejects invalid rectangles without changing history', async () => {
    const region = { mode: 'pixelate', x: 0.2, y: 0.1, width: 0.5, height: 0.6 }
    const before = useEditorStore.getState().doc
    await handleAgentAction('apply', { commands: [{ op: 'addEffect', type: 'blur', at: 1, duration: 2, region }] })
    const clip = useEditorStore.getState().doc.tracks.find(t => t.kind === 'effect')!.clips[0]
    expect(clip.effect.region).toEqual(region)
    expect(clip.end).toBe(3)
    const valid = useEditorStore.getState()
    await expect(handleAgentAction('apply', { commands: [{ op: 'update', clipId: clip.id, patch: { effect: { type: 'blur', region: { ...region, x: 0.8 } } } }] })).rejects.toThrow(/update\.result\.doc\.tracks\[3\]\.clips\[0\]\.effect\.region\.width/)
    expect(useEditorStore.getState().doc).toBe(valid.doc)
    expect(useEditorStore.getState().past).toBe(valid.past)
    useEditorStore.getState().undo()
    expect(useEditorStore.getState().doc).toEqual(before)
    useEditorStore.getState().redo()
    expect(useEditorStore.getState().doc).toEqual(valid.doc)
  })

  it('rejects invalid updates and preserves the exact state for apply and preview', async () => {
    await handleAgentAction('apply', { commands: [{ op: 'addText', text: 'Safe', at: 0, duration: 2 }] })
    const before = useEditorStore.getState()
    const clip = before.doc.tracks.find(t => t.kind === 'text')!.clips[0]
    for (const action of ['apply', 'preview']) {
      for (const start of [-2, 3]) {
        await expect(handleAgentAction(action, { commands: [{ op: 'update', clipId: clip.id, patch: { start } }] })).rejects.toThrow(/update\.patch\.start/)
      }
      expect(useEditorStore.getState().doc).toBe(before.doc)
      expect(useEditorStore.getState().past).toBe(before.past)
    }
  })

  it('reports where an update landed in both apply and preview', async () => {
    await handleAgentAction('apply', { commands: [
      { op: 'addText', text: 'First', at: 0, duration: 2 },
      { op: 'addText', text: 'Next', at: 2, duration: 2 }
    ] })
    const clip = useEditorStore.getState().doc.tracks.find((track) => track.kind === 'text')!.clips[0]
    for (const action of ['preview', 'apply']) {
      const result = await handleAgentAction(action, {
        commands: [{ op: 'update', clipId: clip.id, patch: { end: 3 } }]
      })
      expect(result).toMatchObject({ commandResults: [{ applied: true, reason: 'updated', actual: { start: 0, end: 3 } }] })
    }
  })

  it('marks only the saved snapshot clean, including an agent round-trip', () => {
    const store = useEditorStore.getState()
    const written = store.doc
    store.setProjectName('New edit')
    store.markSaved('C:/project.json', structuredClone(written))
    expect(useEditorStore.getState().savedDoc).not.toBe(useEditorStore.getState().doc)
    store.markSaved('C:/project.json', structuredClone(useEditorStore.getState().doc))
    expect(useEditorStore.getState().savedDoc).toBe(useEditorStore.getState().doc)
  })
  it('rolls back earlier commands when a later command fails', async () => {
    const before = useEditorStore.getState()
    await expect(handleAgentAction('apply', {
      commands: [
        { op: 'setProjectName', name: 'Partial edit' },
        { op: 'update', clipId: 'missing', patch: { volume: 0.5 } }
      ]
    })).rejects.toThrow('update.clipId must be an existing clip ID')
    const after = useEditorStore.getState()
    expect(after.doc).toBe(before.doc)
    expect(after.doc.name).toBe('Before')
    expect(after.past).toEqual(before.past)
  })

  it('previews a batch without changing document or history', async () => {
    const before = useEditorStore.getState()
    const preview = await handleAgentAction('preview', {
      commands: [{ op: 'setProjectName', name: 'Hypothetical' }]
    }) as { doc: { name: string } }
    expect(preview.doc.name).toBe('Hypothetical')
    const after = useEditorStore.getState()
    expect(after.doc).toBe(before.doc)
    expect(after.past).toEqual(before.past)
  })
})
