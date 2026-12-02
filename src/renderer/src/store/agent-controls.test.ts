import { beforeEach, describe, expect, it } from 'vitest'
import { createProject, findClip } from '@shared/document/ops'
import type { TextClip } from '@shared/types/document'
import { mergeTextStyle } from '@shared/subtitles/text-style'
import { useEditorStore } from './editor-store'

const store = () => useEditorStore.getState()
const text = (id: string) => findClip(store().doc, id)?.clip as TextClip | undefined

beforeEach(() => {
  const doc = createProject({ name: 'Controles del agente', width: 1920, height: 1080 })
  const style = { fontFamily: 'Montserrat', fontSize: 80, color: '#ffffff', italic: true, x: 0.3, y: 0.8, align: 'center' } as const
  doc.sequences = [{ id: 'nested', name: 'Secuencia' }]
  doc.tracks = [
    { id: 'text', kind: 'text', clips: [
      { id: 'agent', start: 2, end: 3, text: 'Del agente', style, sequenceId: 'nested', groupId: 'mixed',
        source: 'agent', origin: { by: 'agent', batch: 'b1', label: 'Lote', ref: 'test:1' } },
      { id: 'mine', start: 4, end: 5, text: 'Mío', style, source: 'manual', groupId: 'mixed', origin: { by: 'user' } }
    ] },
    { id: 'locked', kind: 'text', locked: true, clips: [
      { id: 'locked-agent', start: 1, end: 2, text: 'Bloqueado', style, source: 'agent', origin: { by: 'agent', batch: 'b1' } }
    ] }
  ]
  store().setDoc(doc)
})

describe('agent clip controls', () => {
  it('publishes the selected review piece and its playhead together', () => {
    const updates: Array<[string | null, number, string | null]> = []
    const unsubscribe = useEditorStore.subscribe(state => {
      updates.push([state.selectedClipId, state.playhead, state.activeSequenceId])
    })
    try {
      expect(store().selectReviewPiece('mine')).toBe(false)
      expect(store().selectReviewPiece('locked-agent')).toBe(true)
      expect(store().selectReviewPiece('agent')).toBe(true)
      expect(updates).toEqual([['locked-agent', 1, null], ['agent', 2, 'nested']])
    } finally {
      unsubscribe()
    }
  })

  it('navigates to an exact selection in a nested sequence without changing the document', () => {
    const before = store().doc
    const revision = store().documentRevision
    store().select('mine')
    store().setPlayhead(4)
    const previousSelection = store().selectedClipIds
    expect(store().selectAgentClips(['agent', 'mine'], true)).toBe(true)
    expect(store()).toMatchObject({ selectedClipIds: ['agent'], activeSequenceId: 'nested', playhead: 2 })
    expect(store().past).toHaveLength(1)
    expect(store().documentRevision).toBe(revision)
    expect(store().doc).toBe(before)
    store().undo()
    expect(store()).toMatchObject({ selectedClipIds: previousSelection, activeSequenceId: null, playhead: 4 })
    store().redo()
    expect(store()).toMatchObject({ selectedClipIds: ['agent'], activeSequenceId: 'nested', playhead: 2 })
    expect(store().doc).toBe(before)
    expect(store().documentRevision).toBe(revision)
  })

  it('removes only the requested clips and can undo acceptance and removal independently', () => {
    const before = store().doc
    expect(store().setAgentClipsAccepted(['agent'], true)).toBe(1)
    expect(text('agent')).toMatchObject({ source: 'agent', groupId: 'mixed' })
    expect(text('agent')?.origin).toEqual({ by: 'agent', batch: 'b1', label: 'Lote', ref: 'test:1', accepted: true })
    expect(store().removeExactClips(['agent'])).toBe(1)
    expect(text('agent')).toBeUndefined()
    expect(text('mine')).toBe(findClip(before, 'mine')?.clip)
    store().undo()
    expect(text('agent')?.origin?.accepted).toBe(true)
    store().undo()
    expect(store().doc).toEqual(before)
    expect(store().past).toHaveLength(0)
  })

  it('accepts and returns agent clips to pending in one step without marking them as touched', () => {
    const doc = structuredClone(store().doc)
    const textTrack = doc.tracks[0] as { clips: TextClip[] }
    textTrack.clips.push({ ...textTrack.clips[0], id: 'agent-2', start: 6, end: 7, sequenceId: undefined, groupId: undefined,
      origin: { by: 'agent', batch: 'b1', ref: 'test:2', touchedByUser: true } })
    store().setDoc(doc)
    const before = store().doc
    expect(store().setAgentClipsAccepted(['agent', 'agent-2', 'mine', 'missing'], true)).toBe(2)
    expect(store().past).toHaveLength(1)
    expect(text('agent')?.origin).toEqual({ by: 'agent', batch: 'b1', label: 'Lote', ref: 'test:1', accepted: true })
    expect(text('agent-2')?.origin).toEqual({ by: 'agent', batch: 'b1', ref: 'test:2', touchedByUser: true, accepted: true })
    expect(text('mine')).toBe(findClip(before, 'mine')?.clip)
    // Already accepted clips are not counted again.
    expect(store().setAgentClipsAccepted(['agent', 'agent-2'], true)).toBe(0)
    expect(store().past).toHaveLength(1)
    store().undo()
    expect(store().doc).toEqual(before)
    store().redo()
    expect(store().setAgentClipsAccepted(['agent'], false)).toBe(1)
    expect(text('agent')?.origin).toEqual({ by: 'agent', batch: 'b1', label: 'Lote', ref: 'test:1' })
    expect(store().past).toHaveLength(2)
  })

  it('keeps acceptance when the owner later edits an accepted clip', () => {
    expect(store().setAgentClipsAccepted(['agent'], true)).toBe(1)
    store().updateClip('agent', { text: 'Corregido' })
    expect(text('agent')).toMatchObject({ text: 'Corregido',
      origin: { by: 'agent', batch: 'b1', label: 'Lote', ref: 'test:1', accepted: true, touchedByUser: true } })
  })

  it('protects locked tracks and rejects incomplete batches without history', () => {
    const before = store().doc
    expect(store().setAgentClipsAccepted(['locked-agent'], true)).toBe(0)
    expect(store().setAgentClipsAccepted(['agent', 'locked-agent'], true)).toBe(0)
    expect(store().removeExactClips(['agent', 'locked-agent'])).toBe(0)
    expect(store().updateTextClips(['agent', 'locked-agent'], clip => ({ style: { ...clip.style, x: 0.5 } }))).toBe(0)
    expect(store().updateTextClips(['agent', 'mine'], clip => ({ start: clip.id === 'mine' ? -1 : 1 }))).toBe(0)
    expect(store().doc).toBe(before)
    expect(store().past).toHaveLength(0)
  })

  it('merges individual styles and marks only changed agent clips as touched in one step', () => {
    const before = store().doc
    const expected = mergeTextStyle(text('agent')!.style, { outlineWidth: 7 })
    const patch = (clip: TextClip) => ({ style: mergeTextStyle(clip.style, { outlineWidth: 7 }) })
    expect(store().updateTextClips(['agent', 'mine'], patch)).toBe(2)
    expect(text('agent')).toMatchObject({ style: expected, origin: { by: 'agent', ref: 'test:1', touchedByUser: true } })
    expect(text('mine')).toMatchObject({ style: expected, origin: { by: 'user' } })
    expect(store().updateTextClips(['agent', 'mine'], patch)).toBe(0)
    expect(store().past).toHaveLength(1)
    store().undo()
    expect(store().doc).toEqual(before)
  })
})
