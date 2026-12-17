import { beforeEach, expect, it } from 'vitest'
import { createProject } from '@shared/document/ops'
import { fileSubtitleStyle } from '@shared/subtitles/files'
import { getDocumentTarget } from './document-target'
import { useEditorStore } from './editor-store'

const state = useEditorStore.getState
const range = { start: 1, end: 2 }

beforeEach(() => {
  const doc = createProject({ name: 'synthetic', width: 640, height: 360 })
  doc.sequences = [{ id: 's', name: 's' }]
  const text = doc.tracks.find(t => t.kind === 'text')!
  for (const sequenceId of [undefined, 's']) {
    for (let i = 0; i < 3; i++) text.clips.push({
      id: (sequenceId ?? 'main') + i, sequenceId, start: i, end: i + 1, text: String(i),
      style: fileSubtitleStyle(doc.canvas), source: 'subtitle'
    })
  }
  state().setDoc(doc)
})

it('keeps selection and revision intact on a stale request or pending gesture', () => {
  const previous = getDocumentTarget()
  state().enterSequence('s')
  state().select('s1')
  const before = state()
  expect(state().cutTranscript(range, previous)).toBe('revision_conflict')
  expect(state()).toBe(before)
  const current = getDocumentTarget()
  state().beginGesture()
  expect(state().cutTranscript(range, current)).toBeTruthy()
  state().endGesture()
  state().setProjectName('changed')
  expect(state().cutTranscript(range, current)).toBeTruthy()
  const next = getDocumentTarget()
  state().setDoc(state().doc)
  expect(state().cutTranscript(range, next)).toBeTruthy()
  expect(state().past).toHaveLength(0)
})

it('cuts once, keeps the active sequence and restores the full document in one undo', () => {
  state().enterSequence('s')
  state().select('s1')
  const before = state().doc
  expect(state().cutTranscript(range, getDocumentTarget())).toBeUndefined()
  expect(state().past).toHaveLength(1)
  expect(state().selectedClipId).toBeNull()
  expect(state().activeSequenceId).toBe('s')
  expect(state().doc.tracks.find(t => t.kind === 'text')!.clips.find(c => c.id === 's2')?.start).toBe(1)
  state().undo()
  expect(state().doc).toEqual(before)
  expect(state().activeSequenceId).toBe('s')
})
