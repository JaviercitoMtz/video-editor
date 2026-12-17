import { mergeTimeRanges, projectDuration, projectSequenceView, rangesKeepMaterial, type TimeRange } from '../document/ops'
import type { ProjectDocument } from '../types/document'
import type { MacroCommand } from './macros'

export type EditVariantId = 'fast' | 'balanced' | 'narrative'
export type EditMode = 'tiktok' | 'longform'
export type EditAspectRatio = '9:16' | '16:9'

export interface MomentCandidate {
  range: TimeRange
  score: number
  reasons?: string[]
  label?: string
  category?: string
  confidence?: number
}

export interface EditPlannerOptions {
  mode: EditMode
  aspectRatio?: EditAspectRatio
  targetDuration?: number
  sourceRange?: TimeRange
  hookMaxDuration?: number
  minSegmentDuration?: number
  maxSegmentDuration?: number
}

export interface PlannedMoment extends TimeRange {
  score: number
  confidence: number
  label: string
  category: string
  reasons: string[]
}

export interface EditPacingStats {
  segmentCount: number
  averageSegmentDuration: number
  shortestSegmentDuration: number
  longestSegmentDuration: number
  cutsPerMinute: number
  coverageRatio: number
  temporalSpread: number
  categoryDiversity: number
}

export interface EditVariant {
  id: EditVariantId
  keptRanges: TimeRange[]
  removeRanges: TimeRange[]
  selectedMoments: PlannedMoment[]
  hookRange: TimeRange | null
  targetDuration: number
  estimatedDuration: number
  rationale: string[]
  confidence: number
  warnings: string[]
  pacing: EditPacingStats
  commands: MacroCommand[]
  metadata: {
    mode: EditMode
    aspectRatio: EditAspectRatio
    canvas: { width: number; height: number }
    sourceRange: TimeRange
    hookPlan: {
      range: TimeRange
      maxDuration: number
      strategy: 'preview-only'
    } | null
  }
}

export interface EditPlan {
  version: 1
  /** Legacy plans were always built against the whole project. */
  sequenceId?: string | null
  sourceDuration: number
  sourceRange: TimeRange
  mode: EditMode
  aspectRatio: EditAspectRatio
  variants: EditVariant[]
  warnings: string[]
}

interface NormalizedCandidate extends PlannedMoment {
  index: number
}

const EPSILON = 1e-6

const STRATEGIES: Record<EditVariantId, {
  targetMultiplier: number
  segmentMultiplier: number
  scoreWeight: number
  diversityWeight: number
  chronologyWeight: number
}> = {
  fast: { targetMultiplier: 0.7, segmentMultiplier: 0.65, scoreWeight: 0.78, diversityWeight: 0.18, chronologyWeight: 0.04 },
  balanced: { targetMultiplier: 1, segmentMultiplier: 1, scoreWeight: 0.58, diversityWeight: 0.32, chronologyWeight: 0.1 },
  narrative: { targetMultiplier: 1.35, segmentMultiplier: 1.35, scoreWeight: 0.42, diversityWeight: 0.34, chronologyWeight: 0.24 }
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function duration(range: TimeRange): number {
  return Math.max(0, range.end - range.start)
}

function sumDuration(ranges: TimeRange[]): number {
  return ranges.reduce((sum, range) => sum + duration(range), 0)
}

function normalizedSourceRange(docDuration: number, input?: TimeRange): TimeRange {
  const rawStart = finite(input?.start ?? 0, 0)
  const rawEnd = finite(input?.end ?? docDuration, docDuration)
  const start = clamp(rawStart, 0, docDuration)
  const end = clamp(rawEnd, start, docDuration)
  return { start: round(start), end: round(end) }
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeCandidates(candidates: MomentCandidate[], source: TimeRange): NormalizedCandidate[] {
  const normalized: NormalizedCandidate[] = []
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    if (!candidate || !Number.isFinite(candidate.range?.start) || !Number.isFinite(candidate.range?.end)) continue
    const start = clamp(finite(candidate.range?.start, source.start), source.start, source.end)
    const end = clamp(finite(candidate.range?.end, start), start, source.end)
    if (end - start <= EPSILON) continue
    const score = clamp(finite(candidate.score, 0), 0, 1)
    const confidence = clamp(finite(candidate.confidence ?? score, score), 0, 1)
    const reasons = Array.isArray(candidate.reasons) ? candidate.reasons.map(cleanText).filter(Boolean) : []
    normalized.push({
      index,
      start: round(start),
      end: round(end),
      score: round(score),
      confidence: round(confidence),
      label: cleanText(candidate.label),
      category: cleanText(candidate.category) || 'uncategorized',
      reasons
    })
  }
  return normalized
}

function complementRanges(kept: TimeRange[], source: TimeRange): TimeRange[] {
  const result: TimeRange[] = []
  let cursor = source.start
  for (const range of mergeTimeRanges(kept)) {
    const start = clamp(range.start, source.start, source.end)
    const end = clamp(range.end, start, source.end)
    if (start > cursor + EPSILON) result.push({ start: round(cursor), end: round(start) })
    cursor = Math.max(cursor, end)
  }
  if (cursor < source.end - EPSILON) result.push({ start: round(cursor), end: round(source.end) })
  return result
}

function temporalDistance(candidate: NormalizedCandidate, selected: NormalizedCandidate[], source: TimeRange): number {
  if (!selected.length) return 1
  const span = Math.max(EPSILON, duration(source))
  const center = (candidate.start + candidate.end) / 2
  const nearest = Math.min(...selected.map((item) => Math.abs(center - (item.start + item.end) / 2)))
  return clamp(nearest / (span / 3), 0, 1)
}

function chronologyValue(candidate: NormalizedCandidate, source: TimeRange): number {
  const progress = ((candidate.start + candidate.end) / 2 - source.start) / Math.max(EPSILON, duration(source))
  // Narrative edits benefit from beginning/middle/end coverage, rather than
  // always selecting the latest high-scoring moment.
  return 1 - Math.abs(progress - 0.5)
}

function overlapDuration(range: TimeRange, others: TimeRange[]): number {
  let overlap = 0
  for (const other of mergeTimeRanges(others)) {
    overlap += Math.max(0, Math.min(range.end, other.end) - Math.max(range.start, other.start))
  }
  return overlap
}

function trimCandidate(
  candidate: NormalizedCandidate,
  maxDuration: number,
  selected: TimeRange[]
): NormalizedCandidate | null {
  const available = duration(candidate) - overlapDuration(candidate, selected)
  if (available <= EPSILON) return null
  const take = Math.min(maxDuration, available)
  const center = (candidate.start + candidate.end) / 2
  let start = Math.max(candidate.start, center - take / 2)
  let end = Math.min(candidate.end, start + take)
  start = Math.max(candidate.start, end - take)

  // If the centred slice overlaps a selected range, choose the longest free
  // piece deterministically (earlier wins ties).
  const free: TimeRange[] = []
  let cursor = candidate.start
  for (const cut of mergeTimeRanges(selected)) {
    if (cut.end <= cursor || cut.start >= candidate.end) continue
    if (cut.start > cursor) free.push({ start: cursor, end: Math.min(cut.start, candidate.end) })
    cursor = Math.max(cursor, cut.end)
  }
  if (cursor < candidate.end) free.push({ start: cursor, end: candidate.end })
  const best = free.sort((a, b) => duration(b) - duration(a) || a.start - b.start)[0]
  if (!best) return null
  const finalTake = Math.min(take, duration(best))
  const bestCenter = clamp(center, best.start + finalTake / 2, best.end - finalTake / 2)
  start = bestCenter - finalTake / 2
  end = bestCenter + finalTake / 2
  return { ...candidate, start: round(start), end: round(end) }
}

function chooseMoments(
  candidates: NormalizedCandidate[],
  source: TimeRange,
  targetDuration: number,
  maxSegmentDuration: number,
  strategy: typeof STRATEGIES[EditVariantId]
): NormalizedCandidate[] {
  const selected: NormalizedCandidate[] = []
  const remaining = new Set(candidates.map((candidate) => candidate.index))
  let selectedDuration = 0
  while (remaining.size && selectedDuration < targetDuration - EPSILON) {
    const categories = new Set(selected.map((candidate) => candidate.category))
    const ranked = candidates
      .filter((candidate) => remaining.has(candidate.index))
      .map((candidate) => {
        const categoryBonus = categories.has(candidate.category) ? 0 : 1
        const diversity = temporalDistance(candidate, selected, source) * 0.7 + categoryBonus * 0.3
        const utility = candidate.score * strategy.scoreWeight +
          diversity * strategy.diversityWeight +
          chronologyValue(candidate, source) * strategy.chronologyWeight
        return { candidate, utility }
      })
      .sort((a, b) => b.utility - a.utility || b.candidate.score - a.candidate.score || a.candidate.start - b.candidate.start || a.candidate.index - b.candidate.index)
    const winner = ranked[0]?.candidate
    if (!winner) break
    remaining.delete(winner.index)
    const trimmed = trimCandidate(
      winner,
      Math.min(maxSegmentDuration, targetDuration - selectedDuration),
      selected
    )
    if (!trimmed) continue
    selected.push(trimmed)
    selectedDuration = sumDuration(mergeTimeRanges(selected))
  }
  return selected.sort((a, b) => a.start - b.start || a.index - b.index)
}

function hookFromMoments(moments: NormalizedCandidate[], maxDuration: number): TimeRange | null {
  const candidate = [...moments].sort((a, b) => b.score - a.score || b.confidence - a.confidence || a.start - b.start || a.index - b.index)[0]
  if (!candidate) return null
  const hookDuration = Math.min(maxDuration, duration(candidate))
  const center = (candidate.start + candidate.end) / 2
  const start = clamp(center - hookDuration / 2, candidate.start, candidate.end - hookDuration)
  return { start: round(start), end: round(start + hookDuration) }
}

function pacingStats(kept: TimeRange[], moments: NormalizedCandidate[], source: TimeRange): EditPacingStats {
  const lengths = kept.map(duration)
  const keptDuration = sumDuration(kept)
  const centers = kept.map((range) => (range.start + range.end) / 2)
  const temporalSpread = centers.length < 2
    ? 0
    : (Math.max(...centers) - Math.min(...centers)) / Math.max(EPSILON, duration(source))
  const categories = new Set(moments.map((moment) => moment.category))
  return {
    segmentCount: kept.length,
    averageSegmentDuration: round(kept.length ? keptDuration / kept.length : 0),
    shortestSegmentDuration: round(lengths.length ? Math.min(...lengths) : 0),
    longestSegmentDuration: round(lengths.length ? Math.max(...lengths) : 0),
    cutsPerMinute: round(keptDuration > EPSILON ? Math.max(0, kept.length - 1) * 60 / keptDuration : 0),
    coverageRatio: round(duration(source) > EPSILON ? keptDuration / duration(source) : 0),
    temporalSpread: round(clamp(temporalSpread, 0, 1)),
    categoryDiversity: round(moments.length ? categories.size / moments.length : 0)
  }
}

function targetForVariant(
  id: EditVariantId,
  sourceDuration: number,
  options: EditPlannerOptions
): number {
  const defaultTarget = options.mode === 'tiktok' ? 45 : Math.min(480, sourceDuration)
  const base = Math.max(0, finite(options.targetDuration ?? defaultTarget, defaultTarget))
  return round(Math.min(sourceDuration, base * STRATEGIES[id].targetMultiplier))
}

function variantRationale(id: EditVariantId, mode: EditMode, aspectRatio: EditAspectRatio | null): string[] {
  const strategy = id === 'fast'
    ? 'Prioriza los momentos de mayor puntuación y cortes más frecuentes.'
    : id === 'balanced'
      ? 'Equilibra intensidad, variedad temática y cobertura temporal.'
      : 'Conserva más contexto y reparte momentos entre inicio, desarrollo y cierre.'
  return [
    strategy,
    mode === 'tiktok' ? 'Optimizada para retención en formato corto.' : 'Optimizada para continuidad en formato largo.',
    !aspectRatio ? 'Conserva el lienzo del proyecto para esta secuencia.' :
      aspectRatio === '9:16' ? 'Recomienda encuadre vertical 9:16.' : 'Conserva presentación horizontal 16:9.'
  ]
}

function makeVariant(
  id: EditVariantId,
  doc: ProjectDocument,
  docDuration: number,
  source: TimeRange,
  candidates: NormalizedCandidate[],
  options: EditPlannerOptions,
  aspectRatio: EditAspectRatio,
  preserveCanvas: boolean
): EditVariant {
  const strategy = STRATEGIES[id]
  const targetDuration = targetForVariant(id, duration(source), options)
  const defaultMaxSegment = options.mode === 'tiktok' ? 6 : 24
  const requestedMax = Math.max(0.1, finite(options.maxSegmentDuration ?? defaultMaxSegment, defaultMaxSegment))
  const maxSegment = Math.max(0.1, requestedMax * strategy.segmentMultiplier)
  const minSegment = Math.max(0, finite(options.minSegmentDuration ?? (options.mode === 'tiktok' ? 0.6 : 1.5), 0.6))
  const eligible = candidates.filter((candidate) => duration(candidate) >= minSegment)
  const chosen = chooseMoments(eligible, source, targetDuration, maxSegment, strategy)
  const ranges = mergeTimeRanges(chosen).map((range) => ({ start: round(range.start), end: round(range.end) }))
  const usable = rangesKeepMaterial(doc, ranges)
  const selected = usable ? chosen : []
  const keptRanges = usable ? ranges : []
  const removeRanges = usable ? complementRanges(keptRanges, source) : []
  const estimatedDuration = round(docDuration - sumDuration(removeRanges))
  const keptDuration = sumDuration(keptRanges)
  const hookMax = Math.max(0.1, finite(options.hookMaxDuration ?? (options.mode === 'tiktok' ? 3 : 8), 3))
  const hookRange = hookFromMoments(selected, hookMax)
  const warnings: string[] = []
  if (!eligible.length) warnings.push('No hay candidatos válidos con la duración mínima solicitada.')
  else if (!usable) warnings.push('Los momentos elegidos no conservan material. Prueba con otro tramo.')
  if (keptDuration + EPSILON < targetDuration) warnings.push('Los candidatos disponibles no alcanzan la duración objetivo.')
  if (!preserveCanvas && aspectRatio === '9:16' && docDuration > 0 && docDuration === duration(source) && docDuration > 180 && options.mode === 'tiktok') {
    warnings.push('Conviene validar el seguimiento del sujeto antes de aplicar el recorte vertical.')
  }
  const commands: MacroCommand[] = removeRanges.length ? [{ op: 'removeTimeRanges', ranges: removeRanges }] : []
  const meanConfidence = selected.length
    ? selected.reduce((sum, item) => sum + item.confidence, 0) / selected.length
    : 0
  const coverageConfidence = targetDuration <= EPSILON ? 1 : Math.min(1, keptDuration / targetDuration)
  return {
    id,
    keptRanges,
    removeRanges,
    selectedMoments: selected.map(({ index: _index, ...moment }) => moment),
    hookRange,
    targetDuration,
    estimatedDuration,
    rationale: variantRationale(id, options.mode, preserveCanvas ? null : aspectRatio),
    confidence: round(meanConfidence * 0.75 + coverageConfidence * 0.25),
    warnings,
    pacing: pacingStats(keptRanges, selected, source),
    commands,
    metadata: {
      mode: options.mode,
      aspectRatio,
      canvas: preserveCanvas ? { width: doc.canvas.width, height: doc.canvas.height } :
        aspectRatio === '9:16' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 },
      sourceRange: { ...source },
      hookPlan: hookRange ? { range: { ...hookRange }, maxDuration: round(hookMax), strategy: 'preview-only' } : null
    }
  }
}

/**
 * Produces three deterministic editorial alternatives without mutating the
 * document. Only unambiguous ripple removals become executable commands; hook
 * duplication and reframing remain explicit plan metadata for preview/review.
 */
export function planEditVariants(
  project: ProjectDocument,
  candidates: MomentCandidate[],
  options: EditPlannerOptions,
  sequenceId: string | null = null
): EditPlan {
  const doc = projectSequenceView(project, sequenceId)
  const docDuration = Math.max(0, projectDuration(doc))
  const sourceRange = normalizedSourceRange(docDuration, options.sourceRange)
  const aspectRatio: EditAspectRatio = options.aspectRatio ?? (options.mode === 'tiktok' ? '9:16' : '16:9')
  const normalized = normalizeCandidates(Array.isArray(candidates) ? candidates : [], sourceRange)
  const warnings: string[] = []
  if (duration(sourceRange) <= EPSILON) warnings.push('La línea de tiempo o el rango de origen está vacío.')
  if (!normalized.length && duration(sourceRange) > EPSILON) warnings.push('No se recibieron candidatos válidos para planificar la edición.')
  return {
    version: 1,
    sequenceId,
    sourceDuration: round(docDuration),
    sourceRange,
    mode: options.mode,
    aspectRatio,
    variants: (['fast', 'balanced', 'narrative'] as const).map((id) =>
      makeVariant(id, doc, docDuration, sourceRange, normalized, options, aspectRatio, !!sequenceId)
    ),
    warnings
  }
}
