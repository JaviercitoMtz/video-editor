import { describe, expect, it } from 'vitest'
import { addSubtitleTrack, createProject } from '@shared/document/ops'
import { fileSubtitleStyle } from '@shared/subtitles/files'
import { markerItems, rangeItem, sequenceItems } from './export-batch'

describe('export queue', () => {
  it('binds a valid I–O range to its original timeline and leaves its settings inherited', () => {
    expect(rangeItem(0, 2.5, 2.5, 'nested')).toEqual({
      range: { start: 0, end: 2.5 }, sequenceId: 'nested', fileName: 'Tramo · 0.000–2.500 s.mp4'
    })
    for (const [start, end] of [[null, 1], [0, null], [-1, 1], [2, 1], [1, 1], [0, 4], [NaN, 1], [0, Infinity]]) {
      expect(rangeItem(start, end, 3, null)).toBeUndefined()
    }
  })

  it('uses only adjacent distinct markers inside the project, without changing their order in the document', () => {
    const markers = [4, 1, 3, 3, 10, -1].map((time, i) => ({ id: String(i), time, label: 'A:/B?*' }))
    expect(markerItems(markers, 5)).toEqual([
      { range: { start: 1, end: 3 }, fileName: 'Tramo 1 · A B.mp4' },
      { range: { start: 3, end: 4 }, fileName: 'Tramo 2 · A B.mp4' }
    ])
    expect(markers[0].time).toBe(4)
    expect(markerItems(markers, 2)).toEqual([])
  })

  it('skips empty sequences and generates bounded MP4 file names without path separators', () => {
    const doc = createProject({ name: 'Test', width: 640, height: 360 })
    const populated = addSubtitleTrack(doc, [{ start: 1, end: 2, text: 'Hi' }], fileSubtitleStyle(doc.canvas), 0, 'a')
    const sequences = [{ id: 'a', name: '../CON\\?' + 'x'.repeat(250) }, { id: 'b', name: 'Empty' }]
    const rows = sequenceItems({ ...populated, sequences })
    expect(rows).toEqual([{ sequenceId: 'a', fileName: expect.stringMatching(/^Secuencia [^/\\?]+\.mp4$/) }])
    expect(rows[0].fileName.length).toBeLessThanOrEqual(52)
  })
})
