import { describe, expect, it } from 'vitest'
import type { ProjectDocument } from '../types/document'
import { sampleClipProps } from '../document/keyframes'
import { cropPixels } from '../document/visual-source'
import { isProjectDocument } from '../document/validation'
import {
  DEFAULT_FILLERS,
  REVIEW_FILLERS,
  planCaptionSpeech,
  planCreateHook,
  planDuckMusicUnderSpeech,
  planMakeHighlightCut,
  planReframeVertical,
  planRemoveDeadAir,
  planRemoveFillerWords
} from './macros'

function macroDoc(): ProjectDocument {
  return {
    id: 'project',
    name: 'Macro test',
    canvas: { width: 1920, height: 1080, fps: 30 },
    assets: [
      { id: 'video-asset', type: 'video', path: 'take.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true },
      { id: 'music-asset', type: 'audio', path: 'background-music.wav', name: 'Background Music', duration: 20 }
    ],
    tracks: [
      {
        id: 'video-track',
        kind: 'video',
        clips: [{ id: 'video', assetId: 'video-asset', start: 0, inPoint: 0, outPoint: 20, muted: true, linkId: 'av' }]
      },
      {
        id: 'dialogue-track',
        kind: 'audio',
        clips: [{ id: 'dialogue', assetId: 'video-asset', start: 0, inPoint: 0, outPoint: 20, volume: 1, muted: false, linkId: 'av' }]
      },
      {
        id: 'music-track',
        kind: 'audio',
        name: 'Music',
        clips: [{ id: 'music', assetId: 'music-asset', start: 0, inPoint: 0, outPoint: 20, volume: 0.8, muted: false }]
      },
      { id: 'text-track', kind: 'text', clips: [] }
    ]
  }
}

describe('agent macro planners', () => {
  it('never turns empty, out-of-range or unusably short highlights into a full deletion', () => {
    for (const highlights of [[], [{ start: 27, end: 30 }], [{ start: 1, end: 1.01 }]]) {
      const plan = planMakeHighlightCut(macroDoc(), highlights)
      expect(plan.commands).toEqual([])
      expect(plan.summary).toMatchObject({ removedDuration: 0, estimatedDurationAfter: 20 })
      expect(plan.warnings.length).toBeGreaterThan(0)
    }
    const zero = planMakeHighlightCut(macroDoc(), [{ start: 1, end: 5 }], { targetDuration: 0 })
    expect(zero.commands).toEqual([])
  })

  it('plans dead-air removal with padding and merges adjacent ranges', () => {
    const plan = planRemoveDeadAir(
      macroDoc(),
      [{ start: 1, end: 2 }, { start: 1.8, end: 3 }, { start: 6, end: 6.2 }],
      { minDuration: 0.5, pad: 0.1 }
    )
    expect(plan.commands).toEqual([{ op: 'removeTimeRanges', ranges: [{ start: 1.1, end: 2.9 }] }])
    expect(plan.summary.removedDuration).toBeCloseTo(1.8)
    expect(plan.summary.estimatedDurationAfter).toBeCloseTo(18.2)
  })

  it('matches filler words deterministically and respects confidence', () => {
    const plan = planRemoveFillerWords(
      macroDoc(),
      [
        { start: 1, end: 1.2, text: 'Eh,' },
        { start: 2, end: 2.3, text: 'contenido' },
        { start: 3, end: 3.2, text: 'UM', confidence: 0.2 }
      ],
      { pad: 0, minConfidence: 0.5 }
    )
    expect(plan.commands).toEqual([{ op: 'removeTimeRanges', ranges: [{ start: 1, end: 1.2 }] }])
    expect(plan.metadata?.matchedWords).toEqual(['Eh,'])
    expect(plan.metadata?.reviewCandidates).toEqual([])
    expect(plan.warnings).toEqual([])
  })

  it('keeps contextual review fillers out of default cuts, reports them for review, and allows opting in', () => {
    expect(DEFAULT_FILLERS).toEqual(['ah', 'eh', 'em', 'mmm', 'um', 'uh', 'erm'])
    expect(REVIEW_FILLERS).toEqual(['este', 'esto', 'pues', 'like', 'bueno'])

    const words = [
      { start: 1, end: 1.2, text: 'ah', confidence: 0.9 },
      { start: 2, end: 2.3, text: 'Este,', confidence: 0.95 },
      { start: 3, end: 3.3, text: 'esto' },
      { start: 4, end: 4.3, text: 'pues', confidence: 0.3 },
      { start: 5, end: 5.3, text: 'like', confidence: 0.8 },
      { start: 6, end: 6.3, text: 'bueno', confidence: 0.85 },
      { start: 7, end: 7, text: 'pues', confidence: 1 }
    ]

    const defaultPlan = planRemoveFillerWords(macroDoc(), words, { pad: 0, minConfidence: 0.5 })
    expect(defaultPlan.commands).toEqual([{ op: 'removeTimeRanges', ranges: [{ start: 1, end: 1.2 }] }])
    expect(defaultPlan.metadata?.matchedWords).toEqual(['ah'])
    expect(defaultPlan.metadata?.reviewCandidates).toEqual([
      { text: 'Este,', start: 2, end: 2.3, confidence: 0.95 },
      { text: 'esto', start: 3, end: 3.3 },
      { text: 'like', start: 5, end: 5.3, confidence: 0.8 },
      { text: 'bueno', start: 6, end: 6.3, confidence: 0.85 }
    ])
    expect(defaultPlan.warnings).toHaveLength(1)

    const optInPlan = planRemoveFillerWords(macroDoc(), words, {
      pad: 0,
      minConfidence: 0.5,
      includeReviewFillers: true
    })
    expect(optInPlan.commands).toEqual([{
      op: 'removeTimeRanges',
      ranges: [
        { start: 1, end: 1.2 },
        { start: 2, end: 2.3 },
        { start: 3, end: 3.3 },
        { start: 5, end: 5.3 },
        { start: 6, end: 6.3 }
      ]
    }])
    expect(optInPlan.metadata?.matchedWords).toEqual(['ah', 'Este,', 'esto', 'like', 'bueno'])
    expect(optInPlan.metadata?.reviewCandidates).toEqual([])
    expect(optInPlan.warnings).toEqual([])

    const explicitPlan = planRemoveFillerWords(macroDoc(), words, {
      pad: 0,
      minConfidence: 0.5,
      fillers: ['pues', 'like']
    })
    expect(explicitPlan.commands).toEqual([{ op: 'removeTimeRanges', ranges: [{ start: 5, end: 5.3 }] }])
    expect(explicitPlan.metadata?.matchedWords).toEqual(['like'])
    expect(explicitPlan.metadata?.reviewCandidates).toEqual([])
    expect(explicitPlan.warnings).toEqual([])
  })

  it('clamps filler padding to silence so adjacent non-filler words are never cut', () => {
    const plan = planRemoveFillerWords(
      macroDoc(),
      [
        { start: 0.5, end: 0.95, text: 'digo' },
        { start: 1.0, end: 1.2, text: 'eh' },
        { start: 1.2, end: 1.35, text: 'no' },
        { start: 1.5, end: 2.0, text: 'sigas' }
      ],
      { pad: 0.25 }
    )
    expect(plan.commands).toEqual([{ op: 'removeTimeRanges', ranges: [{ start: 0.95, end: 1.2 }] }])
  })

  it('selects highlights by score then removes their complement', () => {
    const plan = planMakeHighlightCut(
      macroDoc(),
      [
        { start: 10, end: 15, score: 0.9 },
        { start: 2, end: 6, score: 1 }
      ],
      { targetDuration: 6 }
    )
    expect(plan.metadata?.selected).toEqual([{ start: 2, end: 6 }, { start: 10, end: 12 }])
    expect(plan.commands).toEqual([{
      op: 'removeTimeRanges',
      ranges: [{ start: 0, end: 2 }, { start: 6, end: 10 }, { start: 12, end: 20 }]
    }])
    expect(plan.summary.estimatedDurationAfter).toBe(6)
  })

  it('does not count overlapping highlight detections twice', () => {
    const plan = planMakeHighlightCut(
      macroDoc(),
      [{ start: 2, end: 6, score: 1 }, { start: 4, end: 9, score: 0.8 }],
      { targetDuration: 6 }
    )
    expect(plan.metadata?.selected).toEqual([{ start: 2, end: 8 }])
    expect(plan.summary.estimatedDurationAfter).toBe(6)
  })

  it('creates a deterministic duplicated hook while preserving the original timeline', () => {
    const first = planCreateHook(macroDoc(), { start: 5, end: 8 })
    const second = planCreateHook(macroDoc(), { start: 5, end: 8 })
    expect(first).toEqual(second)
    expect(first.summary.addedDuration).toBe(3)
    expect(first.summary.estimatedDurationAfter).toBe(23)
    const command = first.commands[0]
    expect(command.op).toBe('replaceDoc')
    if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
    const videos = command.doc.tracks.find((track) => track.kind === 'video')!.clips
    expect(videos).toMatchObject([
      { start: 0, inPoint: 5, outPoint: 8 },
      { id: 'video', start: 3, inPoint: 0, outPoint: 20 }
    ])
  })

  it('keeps clips and markers outside the nested sequence in place when making a hook', () => {
    const doc = macroDoc()
    doc.sequences = [{ id: 'interview', name: 'Entrevista' }]
    doc.markers = [{ id: 'intro', time: 3, label: 'Intro' }]
    const video = doc.tracks.find(t => t.kind === 'video')!
    video.clips.push({ id: 'inside', assetId: 'video-asset', inPoint: 0, outPoint: 5, sequenceId: 'interview', start: 1 })
    const command = planCreateHook(doc, { start: 1, end: 3 }, {}, 'interview').commands[0]
    if (command?.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
    const result = command.doc
    expect(result.markers).toEqual(doc.markers)
    expect(result.tracks.slice(1)).toEqual(doc.tracks.slice(1))
    const clips = result.tracks.find(t => t.kind === 'video')!.clips
    expect(clips.find(c => c.id === 'video')).toEqual(video.clips[0])
    expect(clips.filter(c => c.sequenceId === 'interview')).toMatchObject([
      { start: 0, inPoint: 0, outPoint: 2 }, { start: 3, id: 'inside' }
    ])
    expect(planCreateHook(doc, { start: 7, end: 9 }, {}, 'interview').commands).toEqual([])
  })

  it('ducks only detected music and adds attack/release keyframes', () => {
    const plan = planDuckMusicUnderSpeech(macroDoc(), [{ start: 2, end: 4 }], { amount: 0.25, attack: 0.5, release: 0.5 })
    expect(plan.summary.affectedClipIds).toEqual(['music'])
    expect(plan.commands).toEqual([{
      op: 'update',
      clipId: 'music',
      patch: {
        volumeKeyframes: [
          { t: 0, value: 0.8 },
          { t: 1.5, value: 0.8 },
          { t: 2, value: 0.2 },
          { t: 4, value: 0.2 },
          { t: 4.5, value: 0.8 },
          { t: 20, value: 0.8 }
        ]
      }
    }])
  })

  it.each([
    {
      name: 'speech throughout the clip',
      speech: [{ start: 0, end: 4 }],
      expected: [{ t: 0, value: 0.25 }, { t: 4, value: 0.25 }]
    },
    {
      name: 'speech ending at the last frame',
      speech: [{ start: 2, end: 4 }],
      expected: [
        { t: 0, value: 1 }, { t: 1.75, value: 1 },
        { t: 2, value: 0.25 }, { t: 4, value: 0.25 }
      ]
    },
    {
      name: 'out-of-order speech with overlapping release and attack ramps',
      speech: [{ start: 2.25, end: 3 }, { start: 1, end: 2 }],
      expected: [
        { t: 0, value: 1 }, { t: 0.75, value: 1 },
        { t: 1, value: 0.25 }, { t: 3, value: 0.25 },
        { t: 3.25, value: 1 }, { t: 4, value: 1 }
      ]
    }
  ])('keeps music ducked during $name', ({ speech, expected }) => {
    const doc = macroDoc()
    const music = doc.tracks.find(t => t.id === 'music-track')!
    Object.assign(music.clips[0], { volume: 1, outPoint: 4 })
    const plan = planDuckMusicUnderSpeech(doc, speech, { amount: 0.25, attack: 0.25, release: 0.25 })
    expect(plan.commands).toEqual([{ op: 'update', clipId: 'music', patch: { volumeKeyframes: expected } }])
  })

  it('reframes landscape media to a vertical cover canvas', () => {
    const plan = planReframeVertical(macroDoc())
    const command = plan.commands[0]
    expect(command.op).toBe('replaceDoc')
    if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
    expect(command.doc.canvas).toMatchObject({ width: 1080, height: 1920 })
    const video = command.doc.tracks.find((track) => track.kind === 'video')!.clips[0]
    expect(video.transform?.scale).toBeCloseTo(3.16049, 4)
  })

  it.each([
    { mode: 'default cover', options: {} },
    { mode: 'tracking', options: { subjectPoints: { video: [{ t: 0, x: 0, y: 0, width: 0.1, height: 0.1 }] } } },
    { mode: 'camera above', options: { layout: 'camera-top-game-bottom' as const } },
    { mode: 'game above', options: { layout: 'game-top-camera-bottom' as const } }
  ])('skips owner-accepted clips and warns during $mode', ({ options }) => {
    const doc = macroDoc()
    const video = doc.tracks.find(t => t.kind === 'video')!
    const clip = video.clips[0]
    clip.origin = { by: 'agent', accepted: true }
    clip.transform = { x: 0, y: 0, scale: 1, rotation: 0 }
    const plan = planReframeVertical(doc, options)
    const [command] = plan.commands
    if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
    const tracks = command.doc.tracks.filter(t => t.kind === 'video')
    expect(tracks).toHaveLength(1)
    expect(tracks[0].clips[0].transform).toEqual({ x: 0, y: 0, scale: 1, rotation: 0 })
    expect(tracks[0].clips[0]).toBe(clip)
    expect(plan.summary.affectedClipIds).toEqual([])
    expect(plan.warnings).toEqual([expect.stringMatching(/accepted/i)])
  })

  it('warns for accepted clips in a mixed selection only when targeted', () => {
    const doc = macroDoc()
    const video = doc.tracks.find(t => t.kind === 'video')!
    video.clips.push({ ...video.clips[0], id: 'kept', start: 20, origin: { by: 'agent', accepted: true } })
    const plan = planReframeVertical(doc, { clipIds: ['video', 'kept'] })
    expect(plan.summary.affectedClipIds).toEqual(['video'])
    expect(plan.warnings).toEqual([expect.stringMatching(/accepted/i)])
    expect(planReframeVertical(doc, { clipIds: ['video'] }).warnings).toEqual([])
  })

  it('pans in source space, retaining cover at both extremes and between samples', () => {
    const doc = macroDoc()
    const points = [0, 0.45, 0.9].map((x, t) => ({ t, x, y: 0.1, width: 0.1, height: 0.1 }))
    const before = structuredClone(doc)
    const [command] = planReframeVertical(doc, { subjectPoints: { video: points } }).commands
    if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
    expect(doc).toEqual(before)
    const clip = command.doc.tracks.find(t => t.kind === 'video')!.clips[0]
    expect(clip.keyframes).toHaveLength(3)
    expect(sampleClipProps(clip, 0).x).toBeGreaterThan(1100)
    expect(sampleClipProps(clip, 1).x).toBe(0)
    expect(sampleClipProps(clip, 2).x).toBeLessThan(-1100)
    for (let i = 0; i <= 60; i++) {
      const { x, y, scale } = sampleClipProps(clip, i / 30)
      expect(1080 * scale).toBeGreaterThanOrEqual(1080 + 2 * Math.abs(x))
      expect(1080 / 1920 * 1080 * scale).toBeGreaterThanOrEqual(1920 + 2 * Math.abs(y))
    }
    expect(() => planReframeVertical(doc, { subjectPoints: { video: points.reverse() } })).toThrow(/Trayectoria/)
  })

  it.each(['camera-top-game-bottom', 'game-top-camera-bottom'] as const)(
    'fits both panels to the seam and leaves linked audio untouched for %s', layout => {
      const doc = macroDoc()
      for (const asset of doc.assets) if (asset.type !== 'color') asset.path = 'C:/media/' + asset.path
      const options = { layout, cameraCrop: { x: 0.75, y: 0.75, width: 0.25, height: 0.25 } }
      const plan = planReframeVertical(doc, options)
      expect(plan).toEqual(planReframeVertical(doc, options))
      const [command] = plan.commands
      if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
      expect(isProjectDocument(command.doc)).toBe(true)
      const [game, camera] = command.doc.tracks.filter(t => t.kind === 'video').map(t => t.clips[0])
      expect(game).toMatchObject({ id: 'video', linkId: 'av', muted: true })
      expect(camera).toMatchObject({ muted: true, assetId: game.assetId, start: 0, inPoint: 0, outPoint: 20 })
      expect(camera.linkId).toBeUndefined()
      expect(command.doc.tracks.slice(2)).toEqual(doc.tracks.slice(1))
      expect(camera.crop!.x).toBeGreaterThanOrEqual(0.75)
      const [top, bottom] = layout.startsWith('camera') ? [camera, game] : [game, camera]
      const edges = [top, bottom].map(clip => {
        const crop = cropPixels(clip.crop!, 1920, 1080)
        const scale = Math.min(1080 / crop.width, 1920 / crop.height) * clip.transform!.scale
        expect(crop.width * scale).toBeGreaterThanOrEqual(1080 - 1e-6)
        const center = 960 + clip.transform!.y
        return [center - crop.height * scale / 2, center + crop.height * scale / 2]
      })
      expect(edges[0][0]).toBeCloseTo(0)
      expect(edges[0][1]).toBeCloseTo(edges[1][0])
      expect(edges[1][1]).toBeCloseTo(1920)
      expect(edges[0][1]).toBeCloseTo(layout.startsWith('camera') ? 692 : 1228)
    }
  )

  it('keeps embedded sound only on the original and validates custom crops and split', () => {
    const doc = macroDoc()
    const video = doc.tracks.find(t => t.kind === 'video')!
    video.clips[0].muted = false
    delete video.clips[0].linkId
    doc.tracks = [video]
    const options = { layout: 'game-top-camera-bottom' as const, splitRatio: 0.5 }
    const [command] = planReframeVertical(doc, options).commands
    if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
    const clips = command.doc.tracks.filter(t => t.kind === 'video').flatMap(t => t.clips)
    expect(clips.filter(c => !c.muted).map(c => c.id)).toEqual(['video'])
    expect(clips.map(c => c.transform?.y)).toEqual([-480, 480])
    expect(() => planReframeVertical(doc, { ...options, splitRatio: 1 })).toThrow(/proporción/)
    expect(() => planReframeVertical(doc, { ...options, gameCrop: { x: 0.5, y: 0, width: 1, height: 1 } })).toThrow(/recorte/)
  })

  it('preserves unrelated clip identities for owner edit tracking and avoids camera ID collisions', () => {
    const doc = macroDoc()
    const video = doc.tracks.find(t => t.kind === 'video')!
    const other = { ...video.clips[0], id: 'reframe-camera-1', start: 20, origin: { by: 'agent' as const, accepted: true } }
    video.clips.push(other)
    const [command] = planReframeVertical(doc, { layout: 'camera-top-game-bottom', clipIds: ['video'] }).commands
    if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
    const [game, camera] = command.doc.tracks.filter(t => t.kind === 'video')
    expect(game.clips[1]).toBe(other)
    expect(camera.id).not.toBe(other.id)
    expect(camera.clips).toHaveLength(1)
    expect(command.doc.tracks[2]).toBe(doc.tracks[1])
    expect(video.clips[0].crop).toBeUndefined()
  })

  it('creates sorted caption commands with shared readable defaults', () => {
    const plan = planCaptionSpeech(macroDoc(), [
      { start: 3, end: 4, text: ' segundo ' },
      { start: 1, end: 1.1, text: 'primero' },
      { start: 5, end: 6, text: '   ' }
    ])
    expect(plan.commands).toHaveLength(2)
    expect(plan.commands[0]).toMatchObject({ op: 'addText', source: 'subtitle', text: 'primero', at: 1, duration: 0.25, style: { x: 0.5, y: 0.85, outlineWidth: 6 } })
    expect(plan.commands[1]).toMatchObject({ op: 'addText', text: 'segundo', at: 3, duration: 1 })
  })
})
