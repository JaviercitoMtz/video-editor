import { describe, expect, it } from 'vitest'
import type { ProjectDocument, TextClip } from '../types/document'
import { verifyDocument, verifyDocumentChange } from './verification'

const style: TextClip['style'] = {
  fontFamily: 'Arial',
  fontSize: 72,
  color: '#fff',
  bold: false,
  italic: false,
  x: 0.5,
  y: 0.85,
  align: 'center',
  maxWidth: 0.9
}

function validDoc(): ProjectDocument {
  return {
    id: 'p',
    name: 'Verify',
    canvas: { width: 1920, height: 1080, fps: 30 },
    assets: [{ id: 'asset', type: 'video', path: 'video.mp4', duration: 10, hasAudio: true }],
    tracks: [
      { id: 'v', kind: 'video', clips: [{ id: 'v1', assetId: 'asset', start: 0, inPoint: 0, outPoint: 5, muted: true }] },
      { id: 'a', kind: 'audio', clips: [{ id: 'a1', assetId: 'asset', start: 0, inPoint: 0, outPoint: 5, volume: 1, muted: false }] },
      { id: 't', kind: 'text', clips: [{ id: 't1', start: 1, end: 2, text: 'Hola', style, source: 'transcription' }] }
    ]
  }
}

describe('document verification', () => {
  it('accepts a healthy timeline', () => {
    const report = verifyDocument(validDoc())
    expect(report.valid).toBe(true)
    expect(report.summary.after.errors).toBe(0)
    expect(report.summary.after.clipCount).toBe(3)
  })

  it('reports unavailable font families and the closest bundled weight', () => {
    const doc = validDoc()
    const subtitles = doc.tracks.find(track => track.kind === 'text')!
    subtitles.clips[0].style = { ...style, fontFamily: 'Oswald', fontWeight: 900 }
    subtitles.clips.push({ ...subtitles.clips[0], id: 't2', style: { ...style, fontFamily: 'Missing' } })
    const { issues } = verifyDocument(doc)
    expect(issues).toContainEqual(expect.objectContaining({ code: 'subtitle.font_weight_not_bundled',
      severity: 'warning', clipId: 't1', details: { family: 'Oswald', requested: 900, resolved: 700 } }))
    expect(issues).toContainEqual(expect.objectContaining({ code: 'subtitle.font_not_bundled',
      severity: 'warning', clipId: 't2', details: { family: 'Missing', requested: 400 } }))
  })

  it('reports gaps and invalid overlaps with timestamps and clip ids', () => {
    const doc = validDoc()
    const video = doc.tracks.find((track) => track.kind === 'video')!
    video.clips.push({ id: 'v2', assetId: 'asset', start: 4.5, inPoint: 5, outPoint: 7 })
    const audio = doc.tracks.find((track) => track.kind === 'audio')!
    audio.clips.push({ id: 'a2', assetId: 'asset', start: 7, inPoint: 5, outPoint: 7, volume: 1, muted: false })
    const report = verifyDocument(doc)
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'timeline.invalid_overlap', severity: 'error', timestamp: 4.5, clipId: 'v2', trackId: 'v' }))
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'timeline.gap', severity: 'info', timestamp: 5, clipId: 'a2', trackId: 'a' }))
  })

  it('reports missing media, invalid clips, audio clipping, and off-canvas subtitles', () => {
    const doc = validDoc()
    const video = doc.tracks.find((track) => track.kind === 'video')!
    video.clips[0].assetId = 'gone'
    video.clips[0].outPoint = 0
    const audio = doc.tracks.find((track) => track.kind === 'audio')!
    audio.gain = 1.5
    audio.clips[0].volume = 1
    const text = doc.tracks.find((track) => track.kind === 'text')!.clips[0]
    text.style = { ...style, x: 1.1 }
    const report = verifyDocument(doc)
    expect(report.valid).toBe(false)
    expect(report.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      'media.missing_asset',
      'clip.invalid_source_range',
      'clip.invalid_timing',
      'audio.clipping_risk',
      'subtitle.outside_canvas'
    ]))
  })

  it('accepts explicit filesystem availability evidence', () => {
    const report = verifyDocument(validDoc(), { assetAvailability: { asset: false } })
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'media.unavailable', severity: 'error', assetId: 'asset' }))
  })

  it('returns a before/after summary and issue deltas', () => {
    const before = validDoc()
    const after = structuredClone(before)
    after.tracks.find((track) => track.kind === 'video')!.clips[0].outPoint = 8
    const report = verifyDocumentChange(before, after)
    expect(report.summary.before).toMatchObject({ duration: 5, clipCount: 3, errors: 0 })
    expect(report.summary.after).toMatchObject({ duration: 8, clipCount: 3, errors: 0 })
    expect(report.summary.delta).toMatchObject({ duration: 3, clips: 0, errors: 0 })
  })
})

