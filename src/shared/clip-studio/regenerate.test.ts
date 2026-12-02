import { describe, expect, it } from 'vitest'
import { convertReel } from './convert'
import { planReel } from './reel'
import { regenerateReel } from './regenerate'
import { isProjectDocument } from '../document/validation'
import type { FileAsset, TextTrack, VideoTrack } from '../types/document'

const source = { id: 'source', type: 'video', path: '/source.mp4', width: 1280, height: 720, duration: 30 } as const
const spec = { fuente: 'source.mp4', tramos: [[0, 10]], salida: false }
function reel(subs: [number, string, string][], overrides = {}, media: FileAsset = source) {
  return convertReel(planReel({ ...spec, subs, ...overrides }, source),
    { source: media, images: new Map(), sounds: new Map() }, { key: '/project', name: 'Reel' }).doc
}
const texts = (doc: ReturnType<typeof reel>) => (doc.tracks.find(t => t.kind === 'text') as TextTrack).clips

describe('Clip Studio regeneration', () => {
  it('keeps manual edits and additions, updates untouched pieces and retains deleted refs across generations', () => {
    const current = reel([[1, 'anterior', 'j'], [3, 'quitar', 'j'], [5, 'cambiar', 'o']])
    const clips = texts(current)
    const edited = { ...clips[0], text: 'manual', origin: { ...clips[0].origin!, touchedByUser: true } }
    clips.splice(0, 2, edited)
    clips.push({ ...edited, id: 'manual', text: 'añadido', start: 7, end: 8, origin: { by: 'user' }, source: 'manual' })

    const incoming = reel([[1, 'propuesto', 'j'], [3, 'regresa', 'o'], [5, 'actualizado', 'o']])
    const merged = regenerateReel(current, incoming)
    expect(texts(merged.doc).map(c => c.text)).toEqual(['manual', 'actualizado', 'añadido'])
    expect(merged.report).toEqual([
      expect.objectContaining({ ref: 'subs:1/inicio', reason: 'owner-edited', current: { trackId: 'reel-subtitles', clip: edited },
        proposed: expect.objectContaining({ clip: expect.objectContaining({ text: 'propuesto' }) }) }),
      expect.objectContaining({ ref: 'subs:3/inicio', reason: 'owner-deleted' })
    ])
    expect(isProjectDocument(merged.doc)).toBe(true)
    const without = regenerateReel(merged.doc, reel([[1, 'again', 'j']])).doc
    expect(regenerateReel(without, incoming).report.some(r => r.ref === 'subs:3/inicio' && r.reason === 'owner-deleted')).toBe(true)
  })

  it('keeps previous source assets and reports a new clip blocked by a manual edit', () => {
    const current = reel([])
    const base = current.tracks[0] as VideoTrack
    const oldAssetId = base.clips[0].assetId
    base.clips[0] = { ...base.clips[0], origin: { ...base.clips[0].origin!, touchedByUser: true } }
    const incoming = reel([], { encuadres: [{ de: 2, a: 3, alto: 540 }] }, { ...source, path: '/updated.mp4' })
    const merged = regenerateReel(current, incoming)
    expect(merged.doc.assets.map(a => a.id)).toContain(oldAssetId)
    expect(merged.doc.tracks[0].clips).toHaveLength(1)
    expect(merged.report.filter(r => r.reason === 'overlaps-owner-clip')).toHaveLength(2)
    // Suppression due to overlap is not a deletion. Moving the blocker frees
    // these two pieces for another regeneration.
    const clip = (merged.doc.tracks[0] as VideoTrack).clips[0]
    const moved = { ...merged.doc, tracks: [{ ...base, clips: [{ ...clip, start: 11 }] }] }
    const retry = regenerateReel(moved, incoming)
    expect(retry.doc.tracks[0].clips).toHaveLength(3)
    expect(retry.report.some(r => r.reason === 'owner-deleted')).toBe(false)
  })

  it('preserves a linked voice when changing its trim would desynchronize an owner edit', () => {
    const audioSource = { ...source, hasAudio: true }
    const current = reel([], {}, audioSource)
    const clip = (current.tracks[0] as VideoTrack).clips[0]
    clip.origin = { ...clip.origin!, touchedByUser: true }
    const incoming = reel([], { tramos: [[0, 12]] }, audioSource)
    const { doc, report } = regenerateReel(current, incoming)
    expect(doc.tracks.find(t => t.id === 'reel-voice')?.clips[0]).toMatchObject({ outPoint: 10, linkId: clip.linkId })
    expect(report.find(entry => entry.reason === 'linked-to-owner-clip')?.proposed?.clip)
      .toMatchObject({ outPoint: 12 })
  })

  it('protects accepted pieces and reports them as accepted unless the owner also edited them', () => {
    const current = reel([[1, 'aceptado', 'j'], [3, 'retocado', 'j'], [5, 'pendiente', 'o']])
    const clips = texts(current)
    const accepted = { ...clips[0], origin: { ...clips[0].origin!, accepted: true } }
    const both = { ...clips[1], text: 'mío', origin: { ...clips[1].origin!, accepted: true, touchedByUser: true } }
    clips.splice(0, 2, accepted, both)

    const incoming = reel([[1, 'nuevo 1', 'j'], [3, 'nuevo 3', 'j'], [5, 'nuevo 5', 'o']])
    const merged = regenerateReel(current, incoming)
    expect(texts(merged.doc).map(c => c.text)).toEqual(['aceptado', 'mío', 'nuevo 5'])
    expect(texts(merged.doc)[0]).toBe(accepted)
    expect(merged.report).toEqual([
      expect.objectContaining({ ref: 'subs:1/inicio', reason: 'owner-accepted', current: { trackId: 'reel-subtitles', clip: accepted },
        proposed: expect.objectContaining({ clip: expect.objectContaining({ text: 'nuevo 1' }) }) }),
      expect.objectContaining({ ref: 'subs:3/inicio', reason: 'owner-edited' })
    ])
    expect(isProjectDocument(merged.doc)).toBe(true)
  })

  it('keeps the linked voice beside an accepted video piece', () => {
    const audioSource = { ...source, hasAudio: true }
    const current = reel([], {}, audioSource)
    const clip = (current.tracks[0] as VideoTrack).clips[0]
    clip.origin = { ...clip.origin!, accepted: true }
    const incoming = reel([], { tramos: [[0, 12]] }, audioSource)
    const { doc, report } = regenerateReel(current, incoming)
    expect(doc.tracks[0].clips[0]).toBe(clip)
    expect(doc.tracks.find(t => t.id === 'reel-voice')?.clips[0]).toMatchObject({ outPoint: 10, linkId: clip.linkId })
    expect(report.map(entry => entry.reason).sort()).toEqual(['linked-to-owner-clip', 'owner-accepted'])
  })
})
