import { describe, expect, it } from 'vitest'
import { createProject } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { addTextAtPlayhead, addTextDisabledReason } from './add-text'

describe('Añadir texto en el cabezal', () => {
  const create = (lockedTracks: boolean[]) => {
    const doc = createProject({ name: 'Textos', width: 1920, height: 1080 })
    doc.tracks = [
      ...doc.tracks.filter((track) => track.kind !== 'text'),
      ...lockedTracks.map((locked, index) => ({ id: `text-${index}`, kind: 'text' as const, locked, clips: [] }))
    ]
    useEditorStore.getState().setDoc(doc)
  }

  it.each([[], [true], [true, true]])('keeps the document and selection when no track is editable (%j)', (...lockedTracks) => {
    create(lockedTracks)
    const before = useEditorStore.getState().doc
    expect(addTextDisabledReason(before.tracks)).toBeTruthy()
    expect(addTextAtPlayhead()).toBeNull()
    expect(useEditorStore.getState().doc).toBe(before)
    expect(useEditorStore.getState().selectedClipId).toBeNull()
  })

  it('returns the inserted clip in the first unlocked text track', () => {
    create([true, false])
    useEditorStore.getState().setPlayhead(3)
    const id = addTextAtPlayhead()
    const { selectedClipId, doc } = useEditorStore.getState()
    expect(id).toBeTruthy()
    expect(id).toBe(selectedClipId)
    expect(doc.tracks.find((track) => track.id === 'text-0')?.clips).toEqual([])
    expect(doc.tracks.find((track) => track.id === 'text-1')?.clips).toMatchObject([{ id, start: 3, source: 'manual' }])
  })
})
