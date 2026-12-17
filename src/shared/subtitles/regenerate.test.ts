import { describe, expect, it } from 'vitest'
import { createProject } from '../document/ops'
import type { TextClip } from '../types/document'
import { regenerateSubtitles } from './regenerate'

const doc = createProject({ name: 'Subtítulos', width: 320, height: 240, fps: 30 })
const caption: TextClip = {
  id: 'accepted', start: 1, end: 2, text: 'Old', source: 'transcription',
  style: { fontFamily: 'Arial', fontSize: 24, color: '#ffffff', x: 0.5, y: 0.8, italic: false, align: 'center' },
  origin: { by: 'agent', accepted: true }
}
doc.tracks = [
  { id: 'texts', kind: 'text', clips: [
    caption,
    { ...caption, id: 'edited', start: 2, end: 3, origin: { by: 'user', touchedByUser: true } },
    { ...caption, id: 'pending', start: 3, end: 4, origin: { by: 'agent' } },
    { ...caption, id: 'manual', start: 4, end: 5, source: 'manual' },
    { ...caption, id: 'nested', sequenceId: 'nested', start: 5, end: 6 }
  ] },
  { id: 'more-texts', kind: 'text', clips: [
    { ...caption, id: 'accepted-other-track', start: 7, end: 8 }
  ] }
]

describe('subtitle regeneration', () => {
  it('plans no change with an empty transcription', () => {
    expect(regenerateSubtitles(doc, null, [], true)).toEqual({ preserved: 3, removeIds: [], additions: [] })
  })

  const segments = [
    { start: 0, end: 1 }, { start: 0.5, end: 1.5 }, { start: 2, end: 2.5 },
    { start: 3, end: 5.5 }, { start: 6.5, end: 7.5 }, { start: 8, end: 9 }
  ]
  const additions = [segments[0], segments[3], segments[5]]

  it('keeps accepted, edited, manual and other-sequence clips and skips overlaps across text tracks', () => {
    expect(regenerateSubtitles(doc, null, segments, true)).toEqual({
      preserved: 3, removeIds: ['pending'], additions
    })
    expect(regenerateSubtitles(doc, 'nested', segments, true)).toEqual({
      preserved: 1, removeIds: [], additions: segments.filter(segment => segment !== segments[3])
    })
  })

  it('keeps earlier clips in append mode and still respects protected intervals', () => {
    expect(regenerateSubtitles(doc, null, segments, false)).toEqual({ preserved: 3, removeIds: [], additions })
  })

  it('protects imported captions and captions on locked tracks without placing duplicates over them', () => {
    const mixed = structuredClone(doc)
    mixed.tracks = [
      { kind: 'text', id: 'file', clips: [{ ...caption, id: 'srt', source: 'subtitle', origin: { by: 'agent' } }] },
      { kind: 'text', id: 'locked', locked: true, clips: [{ ...caption, id: 'lock', start: 2, end: 3, origin: undefined }] }
    ]
    const result = regenerateSubtitles(mixed, null, [{ start: 0, end: 1 }, { start: 1, end: 2 },
      { start: 2, end: 3 }, { start: 3, end: 4 }], true)
    expect(result).toEqual({ removeIds: [], preserved: 2, additions: [{ start: 0, end: 1 }, { start: 3, end: 4 }] })
  })
})
