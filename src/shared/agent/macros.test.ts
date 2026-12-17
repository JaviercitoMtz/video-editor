import { describe, expect, it } from 'vitest'
import type { ProjectDocument } from '../types/document'
import {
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

  it('reframes landscape media to a vertical cover canvas', () => {
    const plan = planReframeVertical(macroDoc())
    const command = plan.commands[0]
    expect(command.op).toBe('replaceDoc')
    if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
    expect(command.doc.canvas).toMatchObject({ width: 1080, height: 1920 })
    const video = command.doc.tracks.find((track) => track.kind === 'video')!.clips[0]
    expect(video.transform?.scale).toBeCloseTo(3.16049, 4)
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
