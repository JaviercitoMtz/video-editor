import { describe, expect, it } from 'vitest'
import type { AudioClip, EffectClip, ProjectDocument, TextClip, VideoClip } from '../types/document'
import { availableAttributes, attributeTargets, pasteAttributes, type AttributeGroup } from './attributes'
import { isProjectDocument } from './validation'
import { fileSubtitleStyle } from '../subtitles/files'

const first: VideoClip = {
  id: 'first', assetId: 'a', start: 0, inPoint: 0, outPoint: 8, speed: 2,
  adjust: { saturation: 0.25, curves: { shadows: -0.1, midtones: 0.15, highlights: 0.1 } },
  crop: { x: 0.1, y: 0, width: 0.9, height: 1 },
  transform: { x: 20, y: 1, scale: 1.5, rotation: 0 }, opacity: 0.8,
  keyframes: [{ t: 2, x: 0, y: 4, scale: 1.2, rotation: 2, opacity: 1 }],
  effect: { type: 'shake', intensityKeyframes: [{ t: 2, value: 0.2 }] },
  origin: { by: 'user' }
}
const second: VideoClip = {
  id: 'second', assetId: 'b', start: 5, inPoint: 3, outPoint: 5, muted: true, opacity: 0.5,
  adjust: { contrast: 0.6 }, linkId: 'linked', origin: { by: 'agent', ref: 'b', accepted: true }
}
const doc: ProjectDocument = {
  id: 'attributes', name: 'Editing', canvas: { width: 1920, height: 1080, fps: 30 },
  assets: ['a', 'b'].map(id => ({ id, type: 'video' as const, path: 'C:/' + id + '.mp4', duration: 10 })),
  tracks: [
    { id: 'v', kind: 'video', clips: [first, second] },
    { id: 'locked', kind: 'video', clips: [{ ...second, id: 'locked-clip', linkId: undefined }], locked: true },
    { id: 'a', kind: 'audio', clips: [{ id: 'voice', assetId: 'b', start: 5, inPoint: 3, outPoint: 5, muted: false, volume: 1, linkId: 'linked' }] }
  ]
}
const video = { clip: first, trackKind: 'video' as const }
const paste = (groups: AttributeGroup[]) => pasteAttributes(doc, video, ['second'], groups)

describe('paste attributes', () => {
  it('replaces only selected groups, leaving identities, timings and linked partners untouched', () => {
    const result = paste(['color'])
    expect(result.updatedClipIds).toEqual(['second'])
    expect(result.doc.tracks[0].clips[1]).toEqual({ ...second, adjust: first.adjust })
    expect(result.doc.tracks[0].clips[0]).toBe(first)
    expect(result.doc.tracks[2]).toBe(doc.tracks[2])
    expect(second.adjust).toEqual({ contrast: 0.6 })
    expect(isProjectDocument(result.doc)).toBe(true)
    const again = pasteAttributes(result.doc, video, ['second'], ['color'])
    expect(again.updatedClipIds).toEqual([])
    expect(again.doc).toBe(result.doc)
  })

  it('fits transform and movement points to the target timeline duration, accounting for speed', () => {
    const result = paste(['crop', 'transform', 'motion'])
    const next = result.doc.tracks[0].clips[1] as VideoClip
    expect(next).toMatchObject({
      assetId: 'b', start: 5, inPoint: 3, outPoint: 5, transform: first.transform, crop: first.crop, opacity: 0.8,
      keyframes: [{ t: 1 }], effect: { type: 'shake', intensityKeyframes: [{ t: 1, value: 0.2 }] }
    })
    expect(first.keyframes![0].t).toBe(2)
    expect(next.speed).toBeUndefined()
    expect(isProjectDocument(result.doc)).toBe(true)
  })

  it('filters mixed selections in the UI but rejects incomplete explicit batches', () => {
    expect(attributeTargets(doc, video, ['voice', 'locked-clip', 'first', 'second'])).toEqual(['second'])
    expect(attributeTargets(doc, video, ['second'], 'nested')).toEqual([])
    expect(() => pasteAttributes(doc, video, ['second'], ['color'], 'nested')).toThrow(/active timeline/)
    for (const id of ['locked-clip', 'missing', 'voice', 'first', 'second']) {
      expect(() => pasteAttributes(doc, video, ['second', id], ['color'])).toThrow(/clipIds/)
    }
    expect(() => paste([])).toThrow(/groups/)
    expect(() => paste(['volume'])).toThrow(/groups/)
    expect(() => paste(['transform', 'transform'])).toThrow(/groups/)
    expect(() => paste(['style'])).toThrow(/groups/)
    expect(doc.tracks[0].clips[1]).toBe(second)
  })

  it('copies audio processing and level automation without changing mute or fades', () => {
    const clip: AudioClip = {
      id: 'speaker', start: 0, inPoint: 0, outPoint: 4, volume: 0.4, muted: true, assetId: 'a',
      audio: { pan: 0.2, targetLufs: -16 }, volumeKeyframes: [{ t: 3, value: 0.8 }], fadeOut: 2
    }
    const result = pasteAttributes(doc, { clip, trackKind: 'audio' }, ['voice'], ['audio', 'volume'])
    expect(result.doc.tracks[2].clips[0]).toEqual({
      ...doc.tracks[2].clips[0], audio: clip.audio, volume: 0.4, volumeKeyframes: [{ t: 1.5, value: 0.8 }]
    })
  })

  it('transfers typography and animation independently, preserving words and speaker', () => {
    const style = fileSubtitleStyle(doc.canvas)
    const source: TextClip = { id: 'title', start: 0, end: 1, style, text: 'Title', source: 'manual', animIn: 'pop',
      motionPath: [{ t: 0, dx: 0, dy: 0 }, { t: 0.5, dx: 0.12, dy: -0.2 }] }
    const text: TextClip = { id: 'sub', start: 1, end: 4, style: { ...style, color: '#ffed2a' }, source: 'subtitle',
      text: 'Word', speaker: 'Alex', words: [{ text: 'Word', start: 0.2, end: 1.5 }], animOut: 'fade', karaoke: true }
    const project: ProjectDocument = { ...doc, tracks: [{ kind: 'text', id: 't', clips: [text] }] }
    const copy = (groups: AttributeGroup[]) => pasteAttributes(project, { clip: source, trackKind: 'text' }, ['sub'], groups)
    expect(copy(['style']).doc.tracks[0].clips[0]).toEqual({ ...text, style })
    const changed = copy(['animation']).doc.tracks[0].clips[0] as TextClip
    expect(changed).toMatchObject({ text: 'Word', speaker: 'Alex', words: text.words, style: text.style, animIn: 'pop', karaoke: true })
    expect(changed.animOut).toBeUndefined()
    expect(changed.motionPath).toBeUndefined()
    expect(copy(['textMotion']).doc.tracks[0].clips[0]).toEqual({
      ...text, motionPath: [{ t: 0, dx: 0, dy: 0 }, { t: 1.5, dx: 0.12, dy: -0.2 }]
    })
  })

  it('protects censorship on both ends of a timeline effect paste', () => {
    const source: EffectClip = { id: 'source', start: 0, end: 2, effect: { type: 'invert', intensityKeyframes: [{ t: 1, value: 1 }] } }
    const mask: EffectClip = { id: 'mask', start: 0, end: 1,
      effect: { type: 'blur', region: { x: 0, y: 0, width: 0.2, height: 0.3, mode: 'blur' } } }
    const tap: EffectClip = { id: 'fx', start: 0, end: 1, effect: { type: 'pulse' } }
    const project: ProjectDocument = { ...doc, tracks: [{ kind: 'effect', id: 'e', clips: [source, mask, tap] }] }
    const fx = { clip: source, trackKind: 'effect' as const }
    expect(availableAttributes({ clip: mask, trackKind: 'effect' })).toEqual([])
    expect(() => pasteAttributes(project, fx, ['mask'], ['effect'])).toThrow(/clipIds/)
    expect(pasteAttributes(project, fx, ['fx'], ['effect']).doc.tracks[0].clips[2]).toMatchObject({
      start: 0, end: 1, effect: { type: 'invert', intensityKeyframes: [{ t: 0.5, value: 1 }] }
    })
  })
})
