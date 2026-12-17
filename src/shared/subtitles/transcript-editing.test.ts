import { describe, expect, it } from 'vitest'
import { createProject } from '../document/ops'
import type { TextClip } from '../types/document'
import { fileSubtitleStyle } from './files'
import { cutTranscriptRange, searchTranscript, sourcePhrases, transcriptRange, transcriptUnits, unitsFromSegments } from './transcript-editing'
import { isProjectDocument } from '../document/validation'

function interview() {
  const doc = createProject({ name: 'Entrevista', width: 640, height: 360 })
  doc.sequences = [{ id: 'nested', name: 'Otra' }]
  doc.markers = [{ id: 'm', label: 'Fin', time: 5 }]
  doc.assets.push({ type: 'video', path: 'C:/synthetic.mp4', duration: 15, hasAudio: true, id: 'take' })
  const v = doc.tracks.find(t => t.kind === 'video')!
  const a = doc.tracks.find(t => t.kind === 'audio')!
  const t = doc.tracks.find(t => t.kind === 'text')!
  const clip = { assetId: 'take', start: 0, inPoint: 2, outPoint: 14, speed: 2, linkId: 'pair' }
  v.clips.push({ ...clip, id: 'v', muted: true })
  a.clips.push({ ...clip, id: 'a', muted: false, volume: 1 })
  const caption: TextClip = {
    id: 't', start: 1.1, end: 4, text: 'Sí, bueno venga', speaker: 'Ana', style: fileSubtitleStyle(doc.canvas),
    source: 'transcription', karaoke: true, words: [
      { text: 'Sí,', start: 0.1, end: 0.7 },
      { text: 'bueno', start: 0.7, end: 1.3 },
      { text: 'venga', start: 1.3, end: 2.1 }
    ]
  }
  t.clips.push(caption, { ...caption, id: 'other', start: 0, end: 6, sequenceId: 'nested', words: undefined, text: 'Otra voz' })
  return { doc, a, v, t, caption }
}

describe('transcript editing', () => {
  it('retains source word times across chunks, trims, linked pairs and changes in playback speed', () => {
    const { doc, caption } = interview()
    const words = ['Ya', 'está', 'listo.'].map((text, i) => ({ start: i, end: i + 1, text }))
    const phrases = sourcePhrases(words, 'word', 1, 3.8)
    expect(phrases).toMatchObject([{ start: 1, end: 3.8, text: 'Ya está listo.', words: [
      { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 3.8 }
    ] }])
    doc.assets[0].transcript = phrases
    expect(isProjectDocument(doc)).toBe(true)
    const fromSource = () => transcriptUnits(doc, null).filter(item => item.source === 'asset')
    expect(fromSource()).toMatchObject([
      { text: 'está', start: 0, end: 0.5, precision: 'word' },
      { text: 'listo.', start: 0.5, precision: 'word' }
    ])
    expect(fromSource()[1].end).toBeCloseTo(0.9)
    caption.start = 0.5
    expect(fromSource().map(item => item.text)).toEqual(['está'])
    phrases[0].words![1].end = -1
    expect(isProjectDocument(doc)).toBe(false)
    expect(sourcePhrases(words, 'sentence', 30, 31.5)).toEqual([
      { start: 30, end: 31, text: 'Ya' }, { start: 31, end: 31.5, text: 'está' }
    ])
  })

  it('uses absolute Whisper times, relative caption times, contiguous ranges and phrase search', () => {
    const { doc } = interview()
    const items = transcriptUnits(doc, null)
    expect(items.map(item => item.text)).toEqual(['Sí,', 'bueno', 'venga'])
    expect(items[0]).toMatchObject({ precision: 'word', speaker: 'Ana', clipId: 't' })
    expect(transcriptRange(items, 1, 0)?.start).toBeCloseTo(1.2)
    expect(transcriptRange(items, 1, 0)?.end).toBeCloseTo(2.4)
    expect(transcriptRange(items, -1, 0)).toBeNull()
    expect(transcriptRange(items, 0, 3)).toBeNull()
    expect(searchTranscript(items, 'SI BUENO')).toEqual([{ anchor: 0, focus: 1 }])
    expect(unitsFromSegments([{ start: 7, end: 9, text: 'otra', words: [{ text: 'otra', start: 7.2, end: 8 }] }]))
      .toMatchObject([{ start: 7.2, end: 8, precision: 'word', source: 'whisper' }])
    expect(unitsFromSegments([{ start: 7, end: 9, text: 'otra cosa' }])).toMatchObject([{ precision: 'segment' }])
  })

  it('maps source phrases through trim and speed once per linked pair and skips already captioned speech', () => {
    const { doc } = interview()
    doc.assets[0].transcript = [
      { start: 0, end: 1, text: 'fuera' }, { start: 3, end: 4, text: 'frase de origen' },
      { start: 5, end: 6, text: 'cubierta' }, { start: 13, end: 15, text: 'incompleta' }
    ]
    const phrases = transcriptUnits(doc, null).filter(item => item.source === 'asset')
    expect(phrases).toMatchObject([{ text: 'frase de origen', precision: 'segment', start: 0.5, end: 1 }])
  })

  it('keeps real words on both sides of a fractional cut, their formatting and A/V links', () => {
    const { doc, caption } = interview()
    caption.motionPath = [{ t: 0, dx: 0, dy: 0 }, { t: 2, dx: 0.2, dy: 0 }]
    const range = transcriptRange(transcriptUnits(doc, null), 1, 1)!
    const result = cutTranscriptRange(doc, null, range)
    expect(result.error).toBeUndefined()
    const v = result.doc.tracks.find(t => t.kind === 'video')!.clips
    const a = result.doc.tracks.find(t => t.kind === 'audio')!.clips
    expect(v).toHaveLength(2)
    expect(v[1].linkId).not.toEqual(v[0].linkId)
    for (const [i, video] of v.entries()) {
      expect(a[i]).toMatchObject({ linkId: video.linkId, inPoint: video.inPoint, outPoint: video.outPoint, start: video.start })
    }
    expect(v[1].inPoint).toBeCloseTo(6.8)
    expect(result.doc.markers![0].time).toBeCloseTo(4.4)
    const text = result.doc.tracks.find(t => t.kind === 'text')!.clips.filter(c => !c.sequenceId)
    expect(text.map(c => c.text)).toEqual(['Sí,', 'venga'])
    expect(text[1]).toMatchObject({ speaker: 'Ana', karaoke: true, style: caption.style })
    expect(text[1].words![0].start).toBeCloseTo(0)
    expect(text[1].words![0].end).toBeCloseTo(0.8)
    expect(text[0].motionPath!.at(-1)!.dx).toBeCloseTo(0.07)
    expect(text[1].motionPath![0].dx).toBeCloseTo(0.13)
    expect(text[1].start).toBeCloseTo(1.8)
    expect(caption.words).toHaveLength(3)
    expect(transcriptUnits(result.doc, 'nested')).toEqual(transcriptUnits(doc, 'nested'))
  })

  it('removes silent padding instead of resurrecting the full caption at either edge', () => {
    const { doc } = interview()
    const result = cutTranscriptRange(doc, null, transcriptRange(transcriptUnits(doc, null), 0, 2)!)
    expect(result.error).toBeUndefined()
    expect(transcriptUnits(result.doc, null)).toEqual([])
    expect(result.doc.tracks.find(t => t.kind === 'text')!.clips.map(c => c.id)).toEqual(['other'])
  })

  it('refuses to cut an edited caption with stale words or another word halfway through', () => {
    const { doc, caption } = interview()
    expect(cutTranscriptRange(doc, null, { start: 1.4, end: 2.1 }).error).toMatch(/otra palabra/)
    caption.text = 'texto corregido'
    expect(transcriptUnits(doc, null)).toMatchObject([{ text: caption.text, precision: 'segment' }])
    expect(cutTranscriptRange(doc, null, { start: 1.4, end: 2.1 }).error).toMatch(/subtítulo completo/)
  })

  it('rejects invalid, out of scope or empty edits even with material elsewhere', () => {
    const { doc } = interview()
    expect(cutTranscriptRange(doc, 'gone', { start: 0, end: 1 }).error).toMatch(/no existe/)
    for (const range of [{ start: 0, end: NaN }, { start: 8, end: 9 }, { start: 0, end: 6 }]) {
      expect(cutTranscriptRange(doc, null, range).doc).toBe(doc)
    }
    expect(cutTranscriptRange(doc, 'nested', { start: 0, end: 6 }).error).toMatch(/sin material/)
    doc.tracks = doc.tracks.filter(t => t.kind === 'text')
    const allWords = transcriptRange(transcriptUnits(doc, null), 0, 2)!
    expect(cutTranscriptRange(doc, null, allWords).error).toMatch(/sin material/)
  })

  it('protects blocked tracks, accepted clips even after the seam and cross-sequence links', () => {
    const { doc, a, t } = interview()
    const cut = () => cutTranscriptRange(doc, null, { start: 0, end: 0.7 })
    a.locked = true
    expect(cut().reason).toBe('locked_track')
    expect(cut().error).toMatch(/bloqueada/)
    a.locked = false
    t.clips[0].origin = { by: 'agent', accepted: true }
    expect(cut().reason).toBe('accepted_clip')
    expect(cut().error).toMatch(/aceptado/)
    t.clips[0].origin = undefined
    a.clips[0].sequenceId = 'nested'
    expect(cut().reason).toBe('incompatible_link')
    expect(cut().error).toMatch(/vinculados/)
  })

  it('leaves the main sequence and markers in place during a nested edit', () => {
    const { doc, a, v, t } = interview()
    t.clips[0].sequenceId = 'nested'
    t.clips[1].sequenceId = undefined
    for (const c of [a.clips[0], v.clips[0]]) c.sequenceId = 'nested'
    const result = cutTranscriptRange(doc, 'nested', { start: 1.8, end: 2.4 })
    expect(result.error).toBeUndefined()
    expect(result.doc.markers).toEqual(doc.markers)
    expect(transcriptUnits(result.doc, null)).toEqual(transcriptUnits(doc, null))
    expect(transcriptUnits(result.doc, 'nested').map(i => i.text)).toEqual(['Sí,', 'venga'])
  })
})
