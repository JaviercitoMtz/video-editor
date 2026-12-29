import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProject, projectSequenceView } from '@shared/document/ops'
import { bindFramePreview } from '@renderer/player/frame-capture'
import { isProjectDocument } from '@shared/document/validation'
import { useEditorStore } from '@renderer/store/editor-store'
import { handleAgentAction } from './bridge'
import { requestedFontWeight } from '@shared/subtitles/text-style'
import { TITLE_TEMPLATES, titleTemplateFields } from '@shared/subtitles/title-templates'
import { TEXT_PRESETS } from '@shared/subtitles/text-presets'

beforeEach(() => {
  useEditorStore.getState().setDoc(createProject({ name: 'Before', width: 1920, height: 1080, fps: 30 }))
})
afterEach(() => vi.unstubAllGlobals())

describe('program frame capture', () => {
  let unbind: () => void
  afterEach(() => unbind?.())

  function viewer() {
    const { doc, activeSequenceId } = useEditorStore.getState()
    const canvas = { width: doc.canvas.width, height: doc.canvas.height } as HTMLCanvasElement
    const overlay = { name: 'libass' } as unknown as HTMLCanvasElement
    const ctx = { drawImage: vi.fn(), fillRect: vi.fn(), fillText: vi.fn() }
    const draw = vi.fn(async (_time: number): Promise<HTMLCanvasElement | null> => overlay)
    const restore = vi.fn()
    const controller = {
      renderAt: vi.fn(), pause: vi.fn(), play: vi.fn(),
      getVideoFrame: vi.fn(() => ({ color: '#112233', srcW: 1920, srcH: 1080 }))
    }
    vi.stubGlobal('document', { createElement: () => ({
      getContext: () => ctx, toDataURL: () => 'data:image/png;base64,iVBORw0KGgo='
    }) })
    unbind = bindFramePreview({
      doc, activeSequenceId, viewDoc: projectSequenceView(doc, activeSequenceId), canvas, controller,
      subtitles: () => ({ draw, restore }), lutMissing: () => false, showingReference: () => false
    })
    return { ctx, draw, restore, controller, canvas, overlay }
  }

  const capture = (request: object) => handleAgentAction('capturePreview', { request })

  it('composites the awaited subtitle canvas before the program fade and leaves the store untouched', async () => {
    await handleAgentAction('apply', { commands: [
      { op: 'addText', text: 'Title', at: 1, duration: 2 },
      { op: 'addEffect', type: 'program-fade', at: 1, duration: 2, intensity: 1 },
      { op: 'setPlayhead', t: 2 }
    ] })
    const before = useEditorStore.getState()
    const { ctx, canvas, overlay, draw, restore, controller } = viewer()
    draw.mockImplementationOnce(async () => {
      await Promise.resolve()
      expect(ctx.drawImage).not.toHaveBeenCalled()
      return overlay
    })
    expect(await capture({ kind: 'frame' })).toEqual({
      time: 2, width: 1280, height: 720, base64: 'iVBORw0KGgo=', approximations: []
    })
    expect(ctx.drawImage.mock.calls).toEqual([[canvas, 0, 0, 1280, 720], [overlay, 0, 0, 1280, 720]])
    expect(ctx.fillRect.mock.invocationCallOrder.at(-1)).toBeGreaterThan(ctx.drawImage.mock.invocationCallOrder.at(-1)!)
    expect(restore).toHaveBeenCalledWith(2)
    expect(controller.play).not.toHaveBeenCalled()
    draw.mockResolvedValueOnce(null)
    expect(await capture({ kind: 'frame', t: 1.5 })).toMatchObject({ approximations: ['basic-text-and-ass-animations'] })
    expect(useEditorStore.getState()).toBe(before)
  })

  it('samples visible nested cuts, labels the grid and reports only active approximations', async () => {
    const doc = createProject({ name: 'Nested', width: 1920, height: 1080 })
    doc.sequences = [{ id: 'nested', name: 'Nested' }]
    doc.assets.push({ id: 'source', type: 'color', color: '#112233', duration: 0 })
    const clip = { id: 'cut', assetId: 'source', start: 1, inPoint: 0, outPoint: 1, sequenceId: 'nested' }
    doc.tracks.push({ kind: 'video', id: 'layer', locked: true, clips: [
      { ...clip, adjust: { lutPath: 'grade.cube' }, stabilization: { enabled: true, smoothing: 0.4, strength: 0.5 } },
      { ...clip, id: 'second', start: 2 },
      { ...clip, id: 'other', start: 3, sequenceId: undefined },
      { ...clip, id: 'inactive', start: 4, multicam: { groupId: 'g', segmentId: 's', angle: 2, active: false } }
    ] }, { kind: 'video', id: 'hidden', hidden: true, clips: [{ ...clip, id: 'hidden-clip', start: 5 }] })
    useEditorStore.getState().setDoc(doc)
    useEditorStore.getState().enterSequence('nested')
    const before = useEditorStore.getState()
    const { ctx, controller } = viewer()
    const approximations = ['lut-3d', 'stabilization']
    expect(await capture({ kind: 'contactSheet', cuts: true, columns: 2 })).toMatchObject({
      columns: 2, width: 640, height: 408, approximations,
      frames: [{ time: 1, approximations }, { time: 1.5, approximations }, { time: 2, approximations: [] }, { time: 2.5, approximations: [] }]
    })
    expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual(['0:01.00', '0:01.50', '0:02.00', '0:02.50'])
    expect(await capture({ kind: 'contactSheet', maxFrames: 2 })).toMatchObject({ frames: [{ time: 1 }, { time: 2.5 }] })
    expect(controller.renderAt).toHaveBeenLastCalledWith(before.playhead)
    expect(useEditorStore.getState()).toBe(before)
  })

  it('restores playback after errors, and preserves an intervening owner seek', async () => {
    await handleAgentAction('apply', { commands: [{ op: 'addText', text: 'Title', at: 0, duration: 4 }] })
    useEditorStore.getState().setPlaying(true)
    const before = useEditorStore.getState()
    const { draw, controller } = viewer()
    draw.mockRejectedValueOnce(new Error('worker failed'))
    await expect(capture({ kind: 'frame', t: 1 })).rejects.toThrow('worker failed')
    expect(controller.pause).toHaveBeenCalledOnce()
    expect(controller.play).toHaveBeenCalledOnce()
    expect(controller.renderAt).toHaveBeenLastCalledWith(before.playhead)
    expect(useEditorStore.getState()).toBe(before)
    draw.mockImplementationOnce(async () => { before.setPlayhead(3); return null })
    await expect(capture({ kind: 'frame', t: 2 })).rejects.toMatchObject({ code: 'revision_conflict' })
    expect(controller.renderAt).toHaveBeenLastCalledWith(3)
    expect(useEditorStore.getState().playhead).toBe(3)
    before.setPlaying(false)
  })
})

describe('agent command transactions', () => {
  const apply = async (...commands: object[]) =>
    await handleAgentAction('apply', { commands }) as {
      doc: ReturnType<typeof createProject>
      commandResults: Array<{ applied: boolean; clipId?: string; trackId?: string; markerId?: string; groupId?: string; start?: number; reason?: string }>
    }

  it('previews and commits markers, track state, canvas and grouping as one undo step', async () => {
    const { commandResults } = await apply({ op: 'addText', text: 'A', at: 0 }, { op: 'addText', text: 'B', at: 3 },
      { op: 'addMarker', time: 2 })
    const clipIds = commandResults.slice(0, 2).map(item => item.clipId!)
    const markerId = commandResults[2].markerId!
    const before = useEditorStore.getState()
    const trackId = before.doc.tracks[1].id
    const patch = { name: 'Voice', locked: true, hidden: false, muted: true, gain: 2, pan: -1 }
    const canvas = { width: 1080, height: 1920, fps: 29.97 }
    const commands = [
      { op: 'addMarker', time: 0, color: '#1234ab', label: 'Start' },
      { op: 'updateMarker', markerId, patch: { time: 4, label: 'End', color: '#abcdef' } },
      { op: 'updateTrack', trackId, patch }, { op: 'setCanvas', ...canvas }, { op: 'groupClips', clipIds }
    ]
    const preview = await handleAgentAction('preview', { commands })
    expect(preview).toMatchObject({ doc: { canvas, markers: [{ time: 0 }, { time: 4 }] } })
    expect(useEditorStore.getState()).toBe(before)
    const result = await apply(...commands)
    const groupId = result.commandResults[4].groupId
    expect(groupId).toEqual(expect.any(String))
    expect(result.doc.markers).toEqual([
      { id: result.commandResults[0].markerId, time: 0, color: '#1234ab', label: 'Start' },
      { id: markerId, time: 4, label: 'End', color: '#abcdef' }
    ])
    expect(result.doc.tracks[1]).toMatchObject(patch)
    expect(result.doc.tracks[2].clips.map(clip => clip.groupId)).toEqual([groupId, groupId])
    expect(result.doc.canvas).toEqual(canvas)
    const grouped = useEditorStore.getState()
    expect(grouped.past.length).toBe(before.past.length + 1)
    expect(grouped.selectedClipIds).toEqual(before.selectedClipIds)
    expect(grouped.documentRevision).toBeGreaterThan(before.documentRevision)
    const edits = [{ op: 'removeMarker', markerId }, { op: 'ungroupClips', groupId }]
    await expect(handleAgentAction('preview', { commands: edits })).resolves.toMatchObject({
      doc: { markers: [{ time: 0 }] }, commandResults: [{ applied: true }, { updatedClipIds: clipIds }]
    })
    expect(useEditorStore.getState()).toBe(grouped)
    const ungrouped = await apply(...edits)
    expect(ungrouped.doc.tracks[2].clips.every(clip => !clip.groupId)).toBe(true)
    expect(ungrouped.doc.markers).toHaveLength(1)
    await apply({ op: 'undo' })
    expect((await apply({ op: 'ungroupClips', clipIds: [clipIds[0]] })).doc.tracks[2].clips.every(clip => !clip.groupId)).toBe(true)
    await apply({ op: 'undo' }, { op: 'undo' })
    expect(useEditorStore.getState().doc).toEqual(before.doc)
  })

  it('rolls back locked groups, unknown references and invalid fields in both modes', async () => {
    const { commandResults } = await apply({ op: 'addText', text: 'A', at: 0 }, { op: 'addColor', color: '#123456', duration: 3 },
      { op: 'addMarker', time: 0 })
    const [a, b] = commandResults.map(item => item.clipId!)
    const markerId = commandResults[2].markerId!
    const trackId = commandResults[1].trackId!
    const group = { op: 'groupClips', clipIds: [a, b] }
    const groupId = (await apply(group)).commandResults[0].groupId
    const before = useEditorStore.getState()
    for (const action of ['apply', 'preview']) {
      for (const command of [group, { op: 'ungroupClips', groupId }, { op: 'ungroupClips', clipIds: [a] },
        { op: 'removeMarker', markerId: 'absent' }, { op: 'updateMarker', markerId: 'absent', patch: { time: 1 } },
        { op: 'updateTrack', trackId: 'absent', patch: { locked: false } }, { op: 'groupClips', clipIds: [a, 'absent'] },
        { op: 'ungroupClips', groupId: 'absent' }]) {
        await expect(handleAgentAction(action, { commands: [
          { op: 'updateTrack', trackId, patch: { locked: true } }, command, { op: 'removeMarker', markerId }
        ] })).rejects.toMatchObject({ details: { index: 1, commandResults: [
          { reason: 'rolled_back' }, { applied: false }, { reason: 'not_run' }
        ] } })
        expect(useEditorStore.getState()).toBe(before)
      }
      for (const command of [
        { op: 'addMarker', time: -1 }, { op: 'addMarker', time: Infinity }, { op: 'addMarker', time: 1, color: 'blue' },
        ...[{}, null, { id: 'x' }, { time: -0.1 }, { color: '#xyz' }, { label: true }].map(patch => ({ op: 'updateMarker', markerId, patch })),
        ...[{}, { clips: [] }, { gain: 2.1 }, { gain: -1 }, { pan: -1.1 }, { pan: 2 }, { hidden: 1 }, { name: 0 },
          { muted: 'false' }, { locked: null }].map(patch => ({ op: 'updateTrack', trackId, patch })),
        ...[{ width: 63 }, { height: 65 }, { width: 7682 }, { height: 64.5 }, { fps: 0 }, { fps: 241 }, { fps: NaN }]
          .map(patch => ({ op: 'setCanvas', width: 64, height: 7680, ...patch })),
        { op: 'groupClips', clipIds: [a] }, { op: 'groupClips', clipIds: [a, a] },
        { op: 'ungroupClips' }, { op: 'ungroupClips', groupId, clipIds: [a] }, { op: 'ungroupClips', clipIds: [] }
      ]) {
        await expect(handleAgentAction(action, { commands: [command] })).rejects.toMatchObject({ details: { index: 0 } })
        expect(useEditorStore.getState()).toBe(before)
      }
    }
  })

  it('keeps project controls on the main timeline and validates group membership against the active sequence', async () => {
    const doc = createProject({ name: 'Nested', width: 1920, height: 1080 })
    doc.sequences = [{ id: 'seq', name: 'Seq' }]
    doc.markers = [{ id: 'm', label: 'Main', time: 0 }]
    doc.assets.push({ id: 'source', type: 'color', color: '#123456', duration: 0 })
    const clip = { assetId: 'source', inPoint: 0, outPoint: 1, sequenceId: 'seq' }
    doc.tracks.push({ id: 'v', kind: 'video', clips: [
      { ...clip, id: 'a', start: 0 }, { ...clip, id: 'b', start: 1 },
      { ...clip, id: 'c', start: 2, sequenceId: undefined },
      { ...clip, id: 'd', start: 3, origin: { by: 'agent', accepted: true } }
    ] })
    useEditorStore.getState().setDoc(doc)
    await expect(apply({ op: 'groupClips', clipIds: ['a', 'b'] })).rejects.toMatchObject({ details: { index: 0 } })
    useEditorStore.getState().enterSequence('seq')
    const before = useEditorStore.getState()
    for (const command of [{ op: 'addMarker', time: 2 }, { op: 'removeMarker', markerId: 'm' },
      { op: 'updateMarker', markerId: 'm', patch: { time: 2 } }, { op: 'setCanvas', width: 64, height: 64 }]) {
      await expect(apply(command)).rejects.toMatchObject({ details: { commandResults: [{ reason: 'sequence_scope' }] } })
      expect(useEditorStore.getState()).toBe(before)
    }
    for (const id of ['c', 'd']) await expect(apply({ op: 'groupClips', clipIds: ['a', id] })).rejects.toMatchObject({ details: { index: 0 } })
    const grouped = await apply({ op: 'groupClips', clipIds: ['a', 'b'] })
    expect(grouped.commandResults[0].groupId).toEqual(expect.any(String))
    expect(useEditorStore.getState().activeSequenceId).toBe('seq')
  })

  it('cuts words by inclusive index, cleans up captions, previews and undoes in one step', async () => {
    const words = ['Mi', 'pues', 'idea'].map((text, i) => ({ text, start: i, end: i + 1 }))
    await apply({ op: 'addColor', at: 0, duration: 5, color: '#334455' },
      { op: 'addText', text: 'Mi pues idea', source: 'transcription', at: 1, duration: 3, words })
    const before = useEditorStore.getState()
    const cut = { op: 'cutTranscript', anchor: 1 }
    const preview = await handleAgentAction('preview', { commands: [cut] })
    expect(preview).toMatchObject({ duration: 4, commandResults: [{ applied: true, range: { start: 2, end: 3 } }] })
    expect(useEditorStore.getState()).toBe(before)
    for (const [range, reason] of [
      [{ start: 2.1, end: 3 }, 'partial_word'],
      [{ start: 0, end: 5 }, 'empty_sequence'],
      [{ start: 6, end: 7 }, 'outside_media']
    ] as const) {
      await expect(apply({ op: 'setProjectName', name: 'Rollback' }, { op: 'cutTranscript', range }))
        .rejects.toMatchObject({ details: {
          index: 1, reason, commandResults: [{ reason: 'rolled_back' }, { applied: false, reason }]
        } })
      expect(useEditorStore.getState()).toBe(before)
    }
    for (const invalid of [{ anchor: -1 }, { anchor: 1.3 }, { focus: 3 }, { focus: '1' },
        { range: { start: 2, end: 3 } }, { anchor: undefined, range: { start: 3, end: 2 } }]) {
      await expect(apply({ op: 'setProjectName', name: 'Rollback' }, { ...cut, ...invalid }))
        .rejects.toMatchObject({ details: { index: 1 } })
      expect(useEditorStore.getState()).toBe(before)
    }
    const { doc } = await apply(cut, { op: 'setProjectName', name: 'Interview' })
    expect(doc.tracks.find(t => t.kind === 'text')!.clips.map(c => c.text)).toEqual(['Mi', 'idea'])
    expect(useEditorStore.getState().past.length).toBe(before.past.length + 1)
    useEditorStore.getState().undo()
    expect(useEditorStore.getState().doc).toEqual(before.doc)
  })

  it('creates and cuts a multicam group in one batch and rolls back invalid cuts', async () => {
    const doc = createProject({ name: 'Angles', width: 320, height: 180 })
    for (const id of ['A', 'B']) {
      doc.assets.push({ id, type: 'video', path: 'C:/video/' + id + '.mp4', duration: 5 })
      doc.tracks.push({ kind: 'video', id: 'track-' + id, clips: [{ id, start: 0, assetId: id, inPoint: 0, outPoint: 5 }] })
    }
    useEditorStore.getState().setDoc(doc)
    const before = useEditorStore.getState()
    const create = { op: 'createMulticam', clipIds: ['B', 'A'], offsets: { B: 0.25 } }
    const cut = { op: 'cutMulticam', clipId: 'B', at: 1.5, angle: 2 }
    const preview = await handleAgentAction('preview', { commands: [create, cut] })
    expect(preview).toMatchObject({ commandResults: [
      { groupId: expect.any(String), cameras: [{ angle: 1, clipId: 'A' }, { angle: 2, clipId: 'B' }], range: { start: 0, end: 4.75 } },
      { applied: true, createdClips: [{ start: 1.5 }, { start: 1.5 }] }
    ] })
    expect(useEditorStore.getState()).toBe(before)
    for (const invalid of [{ angle: 1 }, { angle: 0 }, { angle: 3 }, { groupId: 'other' }, { clipId: 'other' }, { at: 5 }]) {
      await expect(apply(create, { ...cut, ...invalid })).rejects.toMatchObject({ details: { index: 1 } })
      expect(useEditorStore.getState()).toBe(before)
    }
    const done = await apply(create, cut)
    const cameras = done.doc.tracks.filter(t => t.kind === 'video').flatMap(t => t.clips)
    expect(cameras.map(c => c.multicam?.active)).toEqual([true, false, false, true])
    expect(cameras.at(-1)?.inPoint).toBeCloseTo(1.75)
    expect(useEditorStore.getState().past).toHaveLength(1)
    const groupId = cameras[0].multicam?.groupId
    expect(await apply({ op: 'cutMulticam', groupId, at: 3, angle: 1 })).toMatchObject({ commandResults: [{ applied: true, groupId }] })
    useEditorStore.getState().undo()
    useEditorStore.getState().undo()
    expect(useEditorStore.getState().doc).toEqual(before.doc)
  })

  it('validates editable title paths and elliptical region keyframes including patches', async () => {
    const rect = { x: 0.2, y: 0.1, width: 0.25, height: 0.3 }
    const region = { ...rect, shape: 'ellipse', mode: 'pixelate', keyframes: [{ ...rect, t: 0 }, { ...rect, t: 1, x: 0.7 }] }
    const motionPath = [{ t: 0, dx: -0.1, dy: 0 }, { t: 1, dx: 0.1, dy: -0.25 }]
    const { commandResults: [text, mask], doc } = await apply(
      { op: 'addText', text: 'Equipo', at: 0, duration: 2, motionPath },
      { op: 'addEffect', type: 'blur', at: 0, duration: 2, region })
    expect(doc.tracks.find(t => t.kind === 'text')!.clips[0].motionPath).toEqual(motionPath)
    expect(doc.tracks.find(t => t.kind === 'effect')!.clips[0].effect.region).toEqual(region)
    for (const bad of [{ motionPath: [...motionPath].reverse() }, { motionPath: [{ t: 0, dx: -2, dy: 0 }] }]) {
      await expect(apply({ op: 'update', clipId: text.clipId, patch: bad })).rejects.toMatchObject({ details: { index: 0 } })
    }
    await expect(apply({ op: 'update', clipId: mask.clipId, patch: { effect: { region: {
      keyframes: [{ ...rect, t: 0, x: 0.9 }]
    } } } })).rejects.toMatchObject({ details: { index: 0 } })
    const cleared = await apply({ op: 'update', clipId: text.clipId, patch: { motionPath: null } })
    expect(cleared.doc.tracks.find(t => t.kind === 'text')!.clips[0].motionPath).toBeUndefined()
  })

  it('previews and pastes chosen attributes to multiple clips in one undo step', async () => {
    const { commandResults } = await apply(
      { op: 'addText', template: 'chapter', text: 'Fuente', at: 0 },
      { op: 'addText', text: 'Uno', at: 3, duration: 1, animIn: 'pop', source: 'subtitle' },
      { op: 'addText', text: 'Dos', at: 6, duration: 4, animIn: 'typewriter' }
    )
    const [sourceClipId, ...clipIds] = commandResults.map(r => r.clipId!)
    const paste = { op: 'pasteAttributes', sourceClipId, clipIds, groups: ['style'] }
    const before = useEditorStore.getState()
    const expected = { commandResults: [{ applied: true, updatedClipIds: clipIds }] }
    expect(await handleAgentAction('preview', { commands: [paste] })).toMatchObject(expected)
    expect(useEditorStore.getState()).toBe(before)
    const done = await apply(paste)
    expect(done).toMatchObject(expected)
    const [source, ...targets] = done.doc.tracks.find(t => t.kind === 'text')!.clips
    expect(targets).toMatchObject([
      { text: 'Uno', start: 3, end: 4, source: 'subtitle', animIn: 'pop', style: source.style },
      { text: 'Dos', start: 6, end: 10, animIn: 'typewriter', style: source.style }
    ])
    expect(targets.every(clip => !clip.origin?.touchedByUser)).toBe(true)
    expect(await apply(paste)).toMatchObject({ commandResults: [{ reason: 'unchanged', updatedClipIds: [] }] })
    expect(useEditorStore.getState().past).toHaveLength(before.past.length + 1)
    useEditorStore.getState().undo()
    expect(useEditorStore.getState().doc).toEqual(before.doc)
  })

  it('rejects incomplete or incompatible attribute selections and rolls back earlier commands', async () => {
    const { commandResults } = await apply(
      { op: 'addText', template: 'chapter', text: 'Fuente', at: 0 },
      { op: 'addText', text: 'Uno', at: 3 }
    )
    const [sourceClipId, id] = commandResults.map(r => r.clipId!)
    const paste = { op: 'pasteAttributes', sourceClipId, clipIds: [id], groups: ['style'] }
    const before = useEditorStore.getState()
    for (const patch of [
      { sourceClipId: 'missing' }, { clipIds: [id, 'missing'] }, { clipIds: [id, id] },
      { clipIds: [sourceClipId] }, { groups: ['color'] }, { groups: [] }, { groups: 'animation' }
    ]) {
      await expect(apply({ op: 'setProjectName', name: 'Rollback' }, { ...paste, ...patch }))
        .rejects.toMatchObject({ details: { index: 1 } })
      expect(useEditorStore.getState()).toBe(before)
    }
  })

  it('imports captions as one undoable track with preview, placement and provenance', async () => {
    const before = useEditorStore.getState()
    const command = {
      op: 'importSubtitles', format: 'vtt', at: 3, preset: 'mtz-reel',
      content: 'WEBVTT\n\n00:00.125 --> 00:01.300\nEspaña 🎬\n\n00:03.000 --> 00:04.000\nSegunda'
    }
    const batch = { commands: [command], origin: { batch: 'interview' } }
    const preview = await handleAgentAction('preview', batch)
    expect(preview).toMatchObject({ commandResults: [{ applied: true, start: 3.125, createdClips: [{ start: 3.125 }, { start: 6 }] }] })
    expect(useEditorStore.getState()).toBe(before)
    const result = await handleAgentAction('apply', batch)
    const state = useEditorStore.getState()
    const track = state.doc.tracks.filter(t => t.kind === 'text').at(-1)!
    expect(result).toMatchObject({ commandResults: [{ applied: true, trackId: track.id }] })
    expect(isProjectDocument(state.doc)).toBe(true)
    expect(track.clips).toMatchObject([
      { text: 'España 🎬', start: 3.125, end: 4.3, source: 'subtitle', style: { fontWeight: 900 }, origin: { by: 'agent', batch: 'interview' } },
      { text: 'Segunda', start: 6, end: 7, source: 'subtitle', origin: { by: 'agent', batch: 'interview' } }
    ])
    expect(state.past.length).toBe(before.past.length + 1)
    state.undo()
    expect(useEditorStore.getState().doc.tracks).toEqual(before.doc.tracks)
    state.redo()
    expect(useEditorStore.getState().doc.tracks).toEqual(state.doc.tracks)
  })

  it('rolls back an invalid subtitle import and redacts file contents', async () => {
    const before = useEditorStore.getState()
    const command = { op: 'importSubtitles', format: 'srt', content: '1\n00:00:00,000 --> 00:00:01,000\nOne' }
    for (const [field, value] of [['format', 'ass'], ['at', -1], ['preset', 'missing'], ['content', 'private caption']]) {
      const failed = apply({ op: 'setProjectName', name: 'Rollback' }, { ...command, [field]: value })
      await expect(failed).rejects.toMatchObject({ details: { index: 1, field: 'importSubtitles.' + field } })
      await expect(failed).rejects.not.toThrow(/private caption/)
      expect(useEditorStore.getState()).toBe(before)
    }
  })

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

  it('protects a command dispatched before the editor reloaded even when local counters match', async () => {
    const before = useEditorStore.getState()
    const { target } = await handleAgentAction('getDoc', {}) as { target: object }
    for (const action of ['apply', 'preview']) {
      await expect(handleAgentAction(action, {
        expectedTarget: { ...target, rendererSession: 'old-renderer' },
        commands: [{ op: 'setProjectName', name: 'Stale' }]
      })).rejects.toMatchObject({ code: 'revision_conflict' })
      expect(useEditorStore.getState()).toBe(before)
    }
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

  it('places text on the first editable track or exactly the explicit text track', async () => {
    const { doc } = await apply({ op: 'addTrack', kind: 'text' }, { op: 'addTrack', kind: 'text' })
    const [locked, first, second] = doc.tracks.filter(t => t.kind === 'text')
    useEditorStore.getState().updateTrackState(locked.id, { locked: true })
    const title = { op: 'addText', at: 1, text: 'Title' }
    const added = await apply(title, { ...title, trackId: second.id })
    expect(added.commandResults.map(r => r.trackId)).toEqual([first.id, second.id])
    const before = useEditorStore.getState()
    for (const trackId of [locked.id, doc.tracks.find(t => t.kind === 'video')!.id, 'missing', '', null, 42]) {
      await expect(apply({ ...title, trackId })).rejects.toMatchObject({ details: { index: 0, field: 'addText.trackId' } })
      expect(useEditorStore.getState()).toBe(before)
    }
  })

  it('uses actual template and preset fields before explicit style, animation and karaoke overrides', async () => {
    const title = { op: 'addText', at: 2, text: 'España' }
    const added = await apply({
      ...title, template: 'lower-third', preset: 'yellow-highlight', style: { color: '#123456' },
      animIn: 'none', animInDuration: 0, animOut: 'pop', animOutDuration: 0.6, karaoke: true,
      words: [{ text: title.text, start: 0, end: 1 }]
    }, { ...title, at: 5, preset: 'clip-studio', karaoke: false })
    const [clip, legacy] = added.doc.tracks.find(t => t.kind === 'text')!.clips
    expect(clip).toMatchObject({
      text: title.text, style: { align: 'left', background: '#FFEC3D', color: '#123456' },
      animIn: 'none', animInDuration: 0, animOut: 'pop', animOutDuration: 0.6, karaoke: true
    })
    expect(legacy).toMatchObject({ style: { fontWeight: 900, uppercase: true }, karaoke: false })
    for (const template of TITLE_TEMPLATES) {
      const fields = titleTemplateFields(template.id, added.doc.canvas)
      expect(fields).toBeDefined()
      for (const preset of TEXT_PRESETS) {
        const preview = await handleAgentAction('preview', {
          commands: [{ ...title, at: 10, template: template.id, preset: preset.id }]
        }) as { doc: typeof added.doc }
        expect(preview.doc.tracks.find(t => t.kind === 'text')!.clips.at(-1)).toMatchObject({
          ...fields, style: preset.apply(fields!.style)
        })
      }
    }
  })

  it('rejects malformed text at the creating command and rolls back prior edits in apply and preview', async () => {
    const before = useEditorStore.getState()
    const invalid: Array<[object, string]> = [
      [{ animIn: 'unknown' }, 'animIn'], [{ animIn: '' }, 'animIn'], [{ animOut: null }, 'animOut'],
      [{ source: null }, 'source'], [{ karaoke: 'false' }, 'karaoke'], [{ animInDuration: -1 }, 'animInDuration'],
      [{ animOutDuration: null }, 'animOutDuration'], [{ template: 'missing' }, 'template'], [{ preset: 'missing' }, 'preset'],
      [{ words: [{ text: 'word', start: 1, end: 1 }] }, 'words[0].end'], [{ words: 'word' }, 'words']
    ]
    for (const action of ['apply', 'preview']) {
      for (const [patch, field] of invalid) {
        await expect(handleAgentAction(action, { commands: [
          { op: 'setProjectName', name: 'Rolled back' },
          { op: 'addText', text: 'Bad', at: 1, ...patch },
          { op: 'setProjectName', name: 'Not run' }
        ] })).rejects.toMatchObject({ details: {
          index: 1, op: 'addText', field: `addText.${field}`,
          commandResults: [{ reason: 'rolled_back' }, { applied: false }, { reason: 'not_run' }]
        } })
        expect(useEditorStore.getState()).toBe(before)
      }
    }
  })

  it('requires boolean ripple and leaves later clips in place for false', async () => {
    const added = await apply({ op: 'addText', text: 'First', at: 0 }, { op: 'addText', text: 'Second', at: 4 })
    const clipId = added.commandResults[0].clipId
    const before = useEditorStore.getState()
    for (const ripple of ['false', 0, null]) {
      await expect(apply({ op: 'remove', clipId, ripple })).rejects.toMatchObject({ details: { index: 0, field: 'remove.ripple' } })
      expect(useEditorStore.getState()).toBe(before)
    }
    const removed = await apply({ op: 'remove', clipId, ripple: false })
    expect(removed.doc.tracks.find(t => t.kind === 'text')!.clips[0].start).toBe(4)
  })

  it('creates intensity keyframes and rejects invalid points or nonempty regional curves at their own index', async () => {
    const intensityKeyframes = [{ t: 0, value: 0 }, { t: 1.5, value: 1 }]
    const effect = { op: 'addEffect', type: 'blur', intensityKeyframes }
    const region = { mode: 'blur', x: 0.1, y: 0.1, width: 0.2, height: 0.2 }
    const added = await apply(effect, { ...effect, region, intensityKeyframes: [] })
    expect(added.doc.tracks.find(t => t.kind === 'effect')!.clips[0].effect.intensityKeyframes).toEqual(intensityKeyframes)
    const before = useEditorStore.getState()
    const invalid: Array<[object, string]> = [
      [{ region }, ''], [{ intensityKeyframes: null }, ''], [{ intensityKeyframes: [{ t: -1, value: 0 }] }, '[0].t'],
      [{ intensityKeyframes: [{ t: 0, value: 1.1 }] }, '[0].value']
    ]
    for (const [patch, suffix] of invalid) {
      await expect(apply({ ...effect, ...patch }, { op: 'setProjectName', name: 'Wrong' }))
        .rejects.toMatchObject({ details: { index: 0, op: 'addEffect', field: 'addEffect.intensityKeyframes' + suffix } })
      expect(useEditorStore.getState()).toBe(before)
    }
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
