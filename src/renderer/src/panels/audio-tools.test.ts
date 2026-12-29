import { describe, expect, it } from 'vitest'
import { createProject } from '@shared/document/ops'
import { fileSubtitleStyle } from '@shared/subtitles/files'
import { useEditorStore } from '@renderer/store/editor-store'
import { audibleClips, blockedCut, collectSpeech, fillerCuts, findFillers, previewDucking } from './audio-tools'

function fixture() {
  const doc = createProject({ name: 'Voces', width: 640, height: 360 })
  doc.sequences = [{ id: 'nested', name: 'Otra' }]
  doc.assets.push({ id: 'song', type: 'audio', path: 'music.wav', duration: 20 })
  const music = doc.tracks.find(t => t.kind === 'audio')!
  const text = doc.tracks.find(t => t.kind === 'text')!
  const clip = { assetId: 'song', start: 0, inPoint: 0, outPoint: 5, muted: false, volume: 0.8 }
  music.clips.push({ ...clip, id: 'first' }, { ...clip, id: 'second', start: 5 },
    { ...clip, id: 'nested-clip', start: 0, sequenceId: 'nested' })
  const words = [
    { text: 'Eh,', start: 0, end: 0.2 }, { text: 'pues', start: 0.2, end: 0.4 },
    { text: 'mmm', start: 0.4, end: 0.6 }, { text: 'hola', start: 0.9, end: 1.3 }
  ]
  text.clips.push({ id: 'caption', source: 'transcription', text: 'Eh, pues mmm hola',
    start: 2, end: 3.5, words, style: fileSubtitleStyle(doc.canvas) })
  return { doc, music, text }
}

describe('Audio panel speech and filler review', () => {
  it('keeps individual choices and protects unchecked words inside merged margins', () => {
    const { doc } = fixture()
    const { words } = collectSpeech(doc, null)
    const items = findFillers(doc, words)
    expect(items).toMatchObject([
      { text: 'Eh,', start: 2, selected: true, review: false },
      { text: 'mmm', start: 2.4, selected: true, review: false },
      { text: 'pues', start: 2.2, selected: false, review: true }
    ])
    expect(fillerCuts(doc, items, 150, words)).toEqual([{ start: 1.85, end: 2.2 }, { start: 2.4, end: 2.75 }])
    items[2].selected = true
    expect(fillerCuts(doc, items, 0, words)).toEqual([{ start: 2, end: 2.6 }])
    expect(fillerCuts(doc, items.map(i => ({ ...i, selected: false })), 35, words)).toEqual([])
  })

  it('limits 250 ms of padding around eh to the silence in "digo eh no sigas"', () => {
    const { doc, text } = fixture()
    Object.assign(text.clips[0], {
      start: 0, end: 2, text: 'digo eh no sigas',
      words: [
        { text: 'digo', start: 0.5, end: 0.95 }, { text: 'eh', start: 1, end: 1.2 },
        { text: 'no', start: 1.2, end: 1.35 }, { text: 'sigas', start: 1.5, end: 2 }
      ]
    })
    const { words, speech } = collectSpeech(doc, null)
    const items = findFillers(doc, words)
    expect(items).toMatchObject([{ text: 'eh', selected: true }])
    expect(fillerCuts(doc, items, 250, words, speech)).toEqual([{ start: 0.95, end: 1.2 }])
  })

  it('protects non-filler speech with mixed word-timed and segment-only subtitles', () => {
    const { doc, text, music } = fixture()
    music.clips = [music.clips[0]]
    doc.assets[0].transcript = [{
      text: 'digo eh no sigas', start: 0, end: 2,
      words: [
        { text: 'digo', start: 0.5, end: 0.95 }, { text: 'eh', start: 1, end: 1.2 },
        { text: 'no', start: 1.2, end: 1.35 }, { text: 'sigas', start: 1.5, end: 2 }
      ]
    }]
    text.clips = [
      {
        id: 'cap-words', source: 'transcription', text: 'digo eh', start: 0, end: 1.2,
        words: [{ text: 'digo', start: 0.5, end: 0.95 }, { text: 'eh', start: 1, end: 1.2 }],
        style: fileSubtitleStyle(doc.canvas)
      },
      {
        id: 'cap-phrase', source: 'transcription', text: 'no sigas', start: 1.2, end: 2,
        style: fileSubtitleStyle(doc.canvas)
      }
    ]
    const mixed = collectSpeech(doc, null)
    expect(mixed.words.map(w => w.text)).toEqual(['digo', 'eh', 'no', 'sigas'])
    expect(fillerCuts(doc, findFillers(doc, mixed.words), 250, mixed.words, mixed.speech)).toEqual([
      { start: 0.95, end: 1.2 }
    ])
    // Even without source word timings, the segment-only subtitle blocks padding.
    doc.assets[0].transcript = undefined
    music.hidden = true
    const phraseOnly = collectSpeech(doc, null)
    expect(phraseOnly.words.map(w => w.text)).toEqual(['digo', 'eh'])
    expect(fillerCuts(doc, findFillers(doc, phraseOnly.words), 250, phraseOnly.words, phraseOnly.speech)).toEqual([
      { start: 0.95, end: 1.2 }
    ])
  })

  it('stops at an unchecked occurrence even when the same word is selected nearby', () => {
    const { doc } = fixture()
    const words = [
      { text: 'eh', start: 1, end: 1.2 }, { text: 'eh', start: 1.25, end: 1.3 },
      { text: 'eh', start: 1.7, end: 1.8 }
    ]
    const items = findFillers(doc, words)
    items[1].selected = false
    expect(fillerCuts(doc, items, 250, words)).toEqual([{ start: 0.75, end: 1.25 }, { start: 1.45, end: 2.05 }])
  })

  it('protects overlapping speech inside a selected filler as well as the margins', () => {
    const { doc } = fixture()
    const words = [
      { text: 'mmm', start: 1, end: 1.5 }, { text: 'no', start: 1.2, end: 1.4 },
      { text: 'sigas', start: 1.55, end: 2 }
    ]
    expect(fillerCuts(doc, findFillers(doc, words), 250, words)).toEqual([
      { start: 0.75, end: 1.2 }, { start: 1.4, end: 1.55 }
    ])
  })

  it('can duck on phrases but never guesses word boundaries, and falls back to aligned source words', () => {
    const { doc, text, music } = fixture()
    text.clips[0].words = undefined
    expect(collectSpeech(doc, null)).toEqual({ words: [], speech: [{ start: 2, end: 3.5 }] })
    doc.assets[0].transcript = [{ text: 'um', start: 6, end: 7, words: [{ text: 'um', start: 6, end: 7 }] }]
    Object.assign(music.clips[0], { inPoint: 2, outPoint: 10, speed: 2 })
    expect(collectSpeech(doc, null).words).toMatchObject([{ text: 'um', start: 2, end: 2.5 }])
    expect(collectSpeech(doc, null, music.id).words).toEqual([])
    expect(collectSpeech(doc, 'nested').words).toEqual([])
    music.hidden = true
    expect(collectSpeech(doc, null).words).toEqual([])
  })

  it('checks downstream locks and accepted clips and ripples only the main sequence in one undo step', () => {
    const { doc, music } = fixture()
    const { words } = collectSpeech(doc, null)
    const cuts = fillerCuts(doc, findFillers(doc, words), 0, words)
    music.locked = true
    expect(blockedCut(doc, null, cuts)).toMatch(/bloqueada/)
    music.locked = false
    music.clips[1].origin = { by: 'agent', accepted: true }
    expect(blockedCut(doc, null, cuts)).toMatch(/aceptado/)
    delete music.clips[1].origin
    expect(blockedCut(doc, null, cuts)).toBeUndefined()
    const state = useEditorStore.getState
    state().setDoc(doc)
    const before = state().doc
    state().removeRanges(cuts, null)
    expect(state().past).toHaveLength(1)
    expect(audibleClips(state().doc, 'nested', music.id)).toEqual([music.clips[2]])
    expect(audibleClips(state().doc, null, music.id).at(-1)?.start).toBeCloseTo(4.6)
    state().undo()
    expect(state().doc).toEqual(before)
  })
})

describe('Audio panel ducking', () => {
  const config = { duckVolume: 25, fadeDuration: 0.25, pad: 0.125 }

  it('joins adjacent speech, sets clip-relative ramps, and preserves unrelated automation', () => {
    const { doc, music } = fixture()
    const previous = [{ t: 1, value: 0.5 }]
    music.clips[1].volumeKeyframes = previous
    const speech = [{ start: 1, end: 1.5 }, { start: 2, end: 3 }]
    const changes = previewDucking(doc, null, music.id, speech, config)
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ clip: { id: 'first' }, dips: 1, volumeKeyframes: [
      { t: 0, value: 0.8 }, { t: 0.625, value: 0.8 }, { t: 0.875, value: 0.2 },
      { t: 3.125, value: 0.2 }, { t: 3.375, value: 0.8 }, { t: 5, value: 0.8 }
    ] })
    expect(music.clips[1].volumeKeyframes).toBe(previous)
    music.clips[0].volumeKeyframes = changes[0].volumeKeyframes
    expect(previewDucking(doc, null, music.id, speech, config)).toEqual([])
  })

  it('omits silent, locked, accepted and out-of-sequence destinations', () => {
    const { doc, music } = fixture()
    const preview = () => previewDucking(doc, null, music.id, [{ start: 1, end: 7 }], config)
    expect(preview().map(c => c.clip.id)).toEqual(['first', 'second'])
    music.locked = true
    expect(preview()).toEqual([])
    music.locked = false
    music.clips[0].muted = true
    music.clips[1].origin = { by: 'agent', accepted: true }
    expect(preview()).toEqual([])
    expect(previewDucking(doc, 'nested', music.id, [{ start: 1, end: 2 }], config)).toMatchObject([
      { clip: { id: 'nested-clip' } }
    ])
  })
})
