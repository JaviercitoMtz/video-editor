import { describe, expect, it } from 'vitest'
import {
  assessWhisperSegment,
  classifyTranscriptSegments,
  detectSpeechRanges,
  scoreContentMoments,
  selectHighlightWindows,
  type ScoredContentMoment
} from './content-intelligence'

describe('content intelligence VAD', () => {
  it('detects speech, bridges short gaps, adds padding and filters brief impulses', () => {
    const ranges = detectSpeechRanges([
      { start: 0, end: 0.1, rms: 0.003, peak: 0.01 },
      { start: 0.1, end: 0.2, rms: 0.06, peak: 0.2 }, // too brief by itself
      { start: 0.2, end: 0.5, rms: 0.003, peak: 0.01 },
      { start: 0.5, end: 0.8, rms: 0.07, peak: 0.25 },
      { start: 0.8, end: 0.9, rms: 0.004, peak: 0.01 }, // bridged silence
      { start: 0.9, end: 1.2, rms: 0.08, peak: 0.3 },
      { start: 1.2, end: 1.5, rms: 0.003, peak: 0.01 }
    ], { speechRms: 0.04, speechPeak: 0.12, minSpeechDuration: 0.25, minSilenceDuration: 0.15, pad: 0.05 })

    expect(ranges).toHaveLength(1)
    expect(ranges[0]).toMatchObject({ start: 0.45, end: 1.25, bucketCount: 2 })
    expect(ranges[0].confidence).toBeGreaterThan(0.5)
  })

  it('returns an empty JSON-safe result for silence and malformed buckets', () => {
    const result = detectSpeechRanges([
      { start: 1, end: 0, rms: 1, peak: 1 },
      { start: 0, end: 1, rms: 0.001, peak: 0.004 },
      { start: 1, end: 2, rms: Number.NaN, peak: Number.NaN }
    ], { speechRms: 0.03, speechPeak: 0.1 })
    expect(result).toEqual([])
    expect(() => JSON.stringify(result)).not.toThrow()
  })
})

describe('Whisper hallucination filtering', () => {
  const speech = [{ start: 1, end: 4 }]

  it('accepts supported natural speech and reports a useful confidence', () => {
    const assessment = assessWhisperSegment(
      { start: 1.1, end: 3.1, text: 'Mira, aquí viene el otro equipo', confidence: 0.91, noSpeechProbability: 0.04 },
      { speechRanges: speech }
    )
    expect(assessment.accepted).toBe(true)
    expect(assessment.reasons).toEqual([])
    expect(assessment.audioSupport).toBe(1)
    expect(assessment.confidence).toBeGreaterThan(0.8)
  })

  it('sanitizes non-finite optional word confidence values', () => {
    const assessment = assessWhisperSegment({
      start: 0,
      end: 1,
      text: 'hola mundo',
      words: [{ start: 0, end: 0.4, text: 'hola', confidence: Number.NaN }]
    })
    expect(assessment.segment.words?.[0]).toEqual({ start: 0, end: 0.4, text: 'hola' })
    expect(JSON.stringify(assessment)).not.toContain('null')
  })

  it('rejects repetitive text without audio support and explains why', () => {
    const assessment = assessWhisperSegment(
      { start: 8, end: 10, text: 'gracias gracias gracias gracias gracias', confidence: 0.88, noSpeechProbability: 0.72, compressionRatio: 3 },
      { speechRanges: speech }
    )
    expect(assessment.accepted).toBe(false)
    expect(assessment.reasons).toEqual(expect.arrayContaining([
      'high_no_speech_probability', 'no_audio_support', 'excessive_compression', 'repeated_token'
    ]))
    expect(assessment.confidence).toBeLessThan(0.1)
  })

  it('classifies neighboring Whisper loops as duplicates', () => {
    const result = classifyTranscriptSegments([
      { start: 1, end: 2.5, text: 'No puede ser, casi lo logramos', confidence: 0.9 },
      { start: 3, end: 4.5, text: 'No puede ser casi lo logramos', confidence: 0.9 },
      { start: 5, end: 6.5, text: '[Música]', confidence: 0.9 }
    ])
    expect(result.summary).toMatchObject({ total: 3, accepted: 1, rejected: 2 })
    expect(result.rejected[0].reasons).toContain('duplicate_neighbor')
    expect(result.rejected[1].reasons).toContain('non_speech_pattern')
    expect(JSON.parse(JSON.stringify(result))).toEqual(result)
  })
})

describe('moment scoring and highlight diversity', () => {
  it('ranks combined reactions and visual events above an isolated scene cut', () => {
    const transcript = classifyTranscriptSegments([
      { start: 20, end: 22, text: '¡Vamos, increíble!', confidence: 0.96 }
    ]).accepted
    const moments = scoreContentMoments({
      duration: 60,
      scenes: [{ time: 5, score: 0.8 }, { time: 20.5, score: 0.7 }],
      audioBuckets: [
        { start: 0, end: 10, rms: 0.02, peak: 0.04 },
        { start: 20, end: 21, rms: 0.25, peak: 0.9 }
      ],
      transcript,
      visualEvents: [{ start: 20.2, end: 20.8, type: 'kill', confidence: 0.95, importance: 1, label: 'elimination' }]
    })
    expect(moments[0].time).toBeGreaterThan(19)
    expect(moments[0].labels).toEqual(expect.arrayContaining(['reaction', 'elimination', 'audio-peak']))
    expect(moments[0].components.visual).toBeCloseTo(0.95)
    expect(moments.every((moment) => Number.isFinite(moment.score))).toBe(true)
  })

  it('selects temporally diverse moments and merges overlapping windows', () => {
    const moment = (time: number, score: number, start = time - 2, end = time + 3): ScoredContentMoment => ({
      start, end, time, score,
      components: { scene: 0, audio: score, speech: 0, reaction: 0, visual: 0 },
      labels: [`at-${time}`]
    })
    const selection = selectHighlightWindows([
      moment(10, 1),
      moment(12, 0.96),
      moment(70, 0.82),
      moment(130, 0.78)
    ], { maxWindows: 3, targetDuration: 15, diversityInterval: 30, diversityWeight: 0.8, mergeGap: 0.5 })

    expect(selection.windows).toHaveLength(3)
    expect(selection.windows.map((window) => window.moments[0])).toEqual([10, 70, 130])
    expect(selection.selectedDuration).toBe(15)

    const merged = selectHighlightWindows([moment(10, 0.9), moment(12, 0.8)], {
      maxWindows: 2,
      diversityWeight: 0,
      mergeGap: 0.5
    })
    expect(merged.windows).toHaveLength(1)
    expect(merged.windows[0]).toMatchObject({ start: 8, end: 15, moments: [10, 12] })
    expect(JSON.parse(JSON.stringify(merged))).toEqual(merged)
  })

  it('handles empty inputs without NaN or Infinity in output', () => {
    expect(scoreContentMoments({})).toEqual([])
    const selection = selectHighlightWindows([], { targetDuration: 30 })
    expect(selection).toEqual({ windows: [], selectedDuration: 0, totalScore: 0, rejectedCount: 0 })
    expect(JSON.stringify(selection)).not.toContain('null')
  })
})
