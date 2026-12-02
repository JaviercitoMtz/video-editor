import { describe, expect, it } from 'vitest'
import { createProject } from '@shared/document/ops'
import type { ProjectDocument, TextClip } from '@shared/types/document'
import { batchName, groupPieces, nextPending, reviewBatches, reviewPieces, stepPiece } from './review-pieces'

function fixture(): ProjectDocument {
  const doc = createProject({ name: 'Revisión', width: 1080, height: 1920 })
  const style = { fontFamily: 'Montserrat', fontSize: 80, color: '#ffffff', italic: false, x: 0.5, y: 0.8, align: 'center' } as const
  const text = (id: string, start: number, origin: TextClip['origin'], source: TextClip['source'] = 'agent'): TextClip =>
    ({ id, text: ` ${id} `, start, end: start + 1, style, source, origin })
  const batch = { by: 'agent' as const, batch: 'C:/shorts/reel-01/' }
  const textTrack = doc.tracks.find((track) => track.kind === 'text')!
  ;(textTrack.clips as TextClip[]).push(
    text('s1', 0, { ...batch, label: 'Subtítulos', accepted: true }, 'transcription'),
    text('s2', 1, { ...batch, label: 'Subtítulos' }, 'transcription'),
    text('t1', 0.5, { ...batch, label: 'Título' }),
    text('s3', 2, { ...batch, label: 'Subtítulos', touchedByUser: true }, 'transcription'),
    text('s4', 3, { ...batch, label: 'Subtítulos' }, 'transcription'),
    text('mine', 4, { by: 'user' }, 'manual'),
    text('other', 5, { by: 'agent', label: 'Sonido: whoosh' })
  )
  return doc
}

describe('review pieces', () => {
  it('lists agent clips in timeline order with state, kind, name and group', () => {
    const pieces = reviewPieces(fixture())
    expect(pieces.map((piece) => piece.clip.id)).toEqual(['s1', 't1', 's2', 's3', 's4', 'other'])
    expect(pieces.map((piece) => piece.state)).toEqual(['aceptada', 'pendiente', 'pendiente', 'retocada', 'pendiente', 'pendiente'])
    expect(pieces[0]).toMatchObject({ kind: 'subtitle', name: 's1', group: 'Subtítulos' })
    expect(pieces[1]).toMatchObject({ kind: 'text', group: 'Título' })
    expect(pieces[5]).toMatchObject({ group: 'Sonido', batch: '' })
  })

  it('names batches for people and groups pieces by label', () => {
    const doc = fixture()
    const pieces = reviewPieces(doc)
    expect(reviewBatches(pieces).map((batch) => batchName(batch, doc))).toEqual(['reel-01', 'Sin lote'])
    expect(batchName('mtz-reel:abc', doc)).toBe('Reel MTZ')
    expect(batchName('clip-studio:abc', doc)).toBe('Reel MTZ') // Compatibility with saved batches.
    expect(batchName('mtz-reel:abc', { ...doc, name: 'corto', reelImport: { key: 'k', batch: 'mtz-reel:abc', refs: [], deleted: [] } })).toBe('Reel corto')
    expect(groupPieces(pieces).map((group) => [group.name, group.pieces.length])).toEqual([
      ['Subtítulos', 4], ['Título', 1], ['Sonido', 1]
    ])
  })

  it('steps inside a filter and finds the next pending piece', () => {
    const pieces = reviewPieces(fixture())
    expect(stepPiece(pieces, 's1', 'pendientes', 1)?.clip.id).toBe('t1')
    expect(stepPiece(pieces, 's2', 'pendientes', 1)?.clip.id).toBe('s4')
    expect(stepPiece(pieces, 's2', 'pendientes', -1)?.clip.id).toBe('t1')
    expect(stepPiece(pieces, 's1', 'pendientes', -1)).toBeUndefined()
    expect(stepPiece(pieces, 'other', 'todas', 1)).toBeUndefined()
    expect(stepPiece(pieces, null, 'retocadas', 1)?.clip.id).toBe('s3')
    expect(nextPending(pieces, 's4')?.clip.id).toBe('other')
    expect(nextPending(pieces, 'other')?.clip.id).toBe('t1')
    expect(nextPending(pieces.filter((piece) => piece.clip.id !== 't1' && piece.state !== 'pendiente'), 's1')).toBeUndefined()
  })
})
