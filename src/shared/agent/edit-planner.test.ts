import { describe, expect, it } from 'vitest'
import type { ProjectDocument } from '../types/document'
import { fileSubtitleStyle } from '../subtitles/files'
import { planMakeHighlightCut } from './macros'
import { planEditVariants, type MomentCandidate } from './edit-planner'

function plannerDoc(duration = 120): ProjectDocument {
  return {
    id: 'planner-project',
    name: 'Planner test',
    canvas: { width: 1920, height: 1080, fps: 30 },
    assets: [{ id: 'video-asset', type: 'video', path: 'source.mp4', duration, width: 1920, height: 1080 }],
    tracks: [{
      id: 'video-track',
      kind: 'video',
      clips: [{ id: 'video', assetId: 'video-asset', start: 0, inPoint: 0, outPoint: duration }]
    }]
  }
}

it('prevents a title over a gap from becoming the only survivor in a media project', () => {
  const doc = plannerDoc(2)
  const range = { start: 4, end: 7 }
  doc.tracks.push({ id: 'titles', kind: 'text', clips: [
    { ...range, id: 't', text: 'Intro', source: 'manual', style: fileSubtitleStyle(doc.canvas) }
  ] })
  const options = { mode: 'longform' as const, targetDuration: 2 }
  expect(planMakeHighlightCut(doc, [range]).commands).toEqual([])
  const variants = planEditVariants(doc, [{ range, score: 1 }], options).variants
  expect(variants.every(v => !v.keptRanges.length && !v.commands.length)).toBe(true)
  const titlesOnly = { ...doc, tracks: doc.tracks.slice(1) }
  expect(planMakeHighlightCut(titlesOnly, [range]).commands).toHaveLength(1)
  expect(planEditVariants(titlesOnly, [{ range, score: 1 }], options).variants[1].keptRanges.length).toBeGreaterThan(0)
})

it('plans only from the active nested sequence and preserves its canvas', () => {
  const doc = plannerDoc(60)
  doc.canvas = { width: 720, height: 720, fps: 30 }
  doc.sequences = [{ id: 'nested', name: 'Toma' }]
  doc.tracks.push({ kind: 'video', id: 'v2', clips: [
    { id: 'intro', assetId: 'video-asset', inPoint: 0, outPoint: 8, start: 4, sequenceId: 'nested' }
  ] })
  const plan = (start: number) => planEditVariants(doc, [{ range: { start, end: start + 3 }, score: 1 }],
    { mode: 'tiktok', targetDuration: 2 }, 'nested')
  expect(plan(0).variants.every(v => !v.commands.length && !v.keptRanges.length)).toBe(true)
  const scoped = plan(5)
  expect(scoped).toMatchObject({ sequenceId: 'nested', sourceDuration: 12 })
  expect(scoped.variants[1].metadata.canvas).toEqual({ width: 720, height: 720 })
  expect(scoped.variants[1].keptRanges.length).toBeGreaterThan(0)
})

const moments: MomentCandidate[] = [
  { range: { start: 4, end: 14 }, score: 0.92, confidence: 0.9, label: 'inicio', category: 'setup', reasons: ['voz clara'] },
  { range: { start: 37, end: 50 }, score: 0.88, confidence: 0.85, label: 'giro', category: 'reaction', reasons: ['cambio de energía'] },
  { range: { start: 72, end: 86 }, score: 0.98, confidence: 0.94, label: 'momento fuerte', category: 'action', reasons: ['pico de audio'] },
  { range: { start: 104, end: 117 }, score: 0.84, confidence: 0.8, label: 'cierre', category: 'resolution', reasons: ['cierre narrativo'] }
]

describe('edit variant planner', () => {
  it('produces three deterministic, JSON-safe variants', () => {
    const first = planEditVariants(plannerDoc(), moments, { mode: 'tiktok', targetDuration: 30 })
    const second = planEditVariants(plannerDoc(), moments, { mode: 'tiktok', targetDuration: 30 })
    expect(first).toEqual(second)
    expect(first.variants.map((variant) => variant.id)).toEqual(['fast', 'balanced', 'narrative'])
    expect(JSON.parse(JSON.stringify(first))).toEqual(first)
  })

  it('uses distinct pacing targets and defaults to vertical for TikTok', () => {
    const plan = planEditVariants(plannerDoc(), moments, { mode: 'tiktok', targetDuration: 30 })
    expect(plan.aspectRatio).toBe('9:16')
    expect(plan.variants.map((variant) => variant.targetDuration)).toEqual([21, 30, 40.5])
    expect(plan.variants.every((variant) => variant.metadata.canvas.height > variant.metadata.canvas.width)).toBe(true)
    expect(plan.variants[0].pacing.averageSegmentDuration).toBeLessThan(plan.variants[2].pacing.averageSegmentDuration)
  })

  it('preserves temporal and category diversity rather than selecting only adjacent peaks', () => {
    const crowded: MomentCandidate[] = [
      { range: { start: 5, end: 10 }, score: 1, category: 'action' },
      { range: { start: 11, end: 16 }, score: 0.99, category: 'action' },
      { range: { start: 52, end: 58 }, score: 0.9, category: 'reaction' },
      { range: { start: 105, end: 112 }, score: 0.89, category: 'resolution' }
    ]
    const balanced = planEditVariants(plannerDoc(), crowded, { mode: 'tiktok', targetDuration: 18 }).variants[1]
    expect(balanced.selectedMoments.some((moment) => moment.start > 50)).toBe(true)
    expect(new Set(balanced.selectedMoments.map((moment) => moment.category)).size).toBeGreaterThan(1)
    expect(balanced.pacing.temporalSpread).toBeGreaterThan(0.3)
  })

  it('never exceeds the target and emits executable complement removals', () => {
    const fast = planEditVariants(plannerDoc(), moments, { mode: 'tiktok', targetDuration: 20 }).variants[0]
    const keptDuration = fast.keptRanges.reduce((sum, range) => sum + range.end - range.start, 0)
    expect(keptDuration).toBeLessThanOrEqual(fast.targetDuration + 1e-6)
    expect(fast.commands).toEqual([{ op: 'removeTimeRanges', ranges: fast.removeRanges }])
    const removedDuration = fast.removeRanges.reduce((sum, range) => sum + range.end - range.start, 0)
    expect(fast.estimatedDuration).toBeCloseTo(120 - removedDuration)
  })

  it('keeps removals inside a partial source range and leaves outside duration intact', () => {
    const plan = planEditVariants(plannerDoc(), moments, {
      mode: 'longform',
      aspectRatio: '16:9',
      targetDuration: 10,
      sourceRange: { start: 30, end: 90 }
    })
    const balanced = plan.variants[1]
    expect(plan.aspectRatio).toBe('16:9')
    expect(balanced.removeRanges.every((range) => range.start >= 30 && range.end <= 90)).toBe(true)
    expect(balanced.metadata.canvas).toEqual({ width: 1920, height: 1080 })
    expect(balanced.estimatedDuration).toBeGreaterThanOrEqual(70)
  })

  it('clamps malformed candidates and warns when usable material is insufficient', () => {
    const plan = planEditVariants(plannerDoc(10), [
      { range: { start: -5, end: 2 }, score: Number.NaN, category: 'start' },
      { range: { start: 8, end: 20 }, score: 4, confidence: -2 },
      { range: { start: 7, end: 7 }, score: 1 }
    ], { mode: 'tiktok', targetDuration: 30, minSegmentDuration: 0.1 })
    const balanced = plan.variants[1]
    expect(balanced.selectedMoments.every((moment) => moment.start >= 0 && moment.end <= 10)).toBe(true)
    expect(balanced.selectedMoments.map((moment) => moment.score)).toEqual(expect.arrayContaining([0, 1]))
    expect(balanced.warnings).toContain('Los candidatos disponibles no alcanzan la duración objetivo.')
    expect(JSON.stringify(plan)).not.toContain('NaN')
  })

  it('handles an empty project without invalid numbers or unsafe commands', () => {
    const empty = plannerDoc(0)
    empty.tracks[0].clips = []
    const plan = planEditVariants(empty, [], { mode: 'longform' })
    expect(plan.warnings).toContain('La línea de tiempo o el rango de origen está vacío.')
    expect(plan.variants.every((variant) => variant.commands.length === 0)).toBe(true)
    expect(plan.variants.every((variant) => variant.confidence >= 0 && Number.isFinite(variant.confidence))).toBe(true)
    expect(JSON.parse(JSON.stringify(plan))).toEqual(plan)
  })

  it('does not delete a populated timeline when no viable moment remains', () => {
    const doc = plannerDoc(10)
    doc.tracks[0].clips[0].start = 5
    doc.tracks.push({ id: 'fx', kind: 'effect', clips: [{ id: 'blur', start: 0, end: 5, effect: { type: 'blur' } }] })
    const missing = [null, { range: { end: 7 } }] as unknown as MomentCandidate[]
    for (const candidates of [[], missing, [{ range: { start: 8, end: 8.03 }, score: 1 }],
      [{ range: { start: 1, end: 4 }, score: 1 }], [{ range: { start: 30, end: 40 }, score: 1 }]]) {
      const plan = planEditVariants(doc, candidates, { mode: 'tiktok' })
      for (const v of plan.variants) {
        expect(v).toMatchObject({ keptRanges: [], removeRanges: [], commands: [], estimatedDuration: 15, hookRange: null })
        expect(v.warnings.length).toBeGreaterThan(0)
      }
    }
  })
})
