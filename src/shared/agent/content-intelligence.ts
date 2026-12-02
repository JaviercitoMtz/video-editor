/**
 * Deterministic, side-effect free content intelligence primitives.
 *
 * Every public result only contains JSON values. Inputs are deliberately
 * structural so callers can feed media-analysis and Whisper output without
 * coupling this module to either runtime implementation.
 */

export interface ContentTimeRange {
  start: number
  end: number
}

export interface AudioFeatureBucket extends ContentTimeRange {
  rms: number
  peak: number
}

export interface SpeechRange extends ContentTimeRange {
  confidence: number
  meanRms: number
  peak: number
  bucketCount: number
}

export interface VadOptions {
  /** Known noise floor in linear amplitude. Estimated from the input otherwise. */
  noiseFloor?: number
  /** RMS threshold in linear amplitude. Adaptively derived otherwise. */
  speechRms?: number
  /** Peak threshold in linear amplitude. Adaptively derived otherwise. */
  speechPeak?: number
  minSpeechDuration?: number
  /** Gaps shorter than this are bridged. */
  minSilenceDuration?: number
  pad?: number
}

export interface ContentTranscriptWord extends ContentTimeRange {
  text: string
  confidence?: number
}

export interface WhisperTranscriptSegment extends ContentTimeRange {
  text: string
  confidence?: number
  avgLogprob?: number
  noSpeechProbability?: number
  compressionRatio?: number
  words?: ContentTranscriptWord[]
}

export type TranscriptRejectionReason =
  | 'invalid_timing'
  | 'empty_text'
  | 'low_model_confidence'
  | 'high_no_speech_probability'
  | 'no_audio_support'
  | 'excessive_compression'
  | 'repeated_token'
  | 'repeated_phrase'
  | 'duplicate_neighbor'
  | 'implausible_speech_rate'
  | 'non_speech_pattern'

export interface TranscriptAssessment {
  segment: WhisperTranscriptSegment
  accepted: boolean
  confidence: number
  audioSupport: number
  reasons: TranscriptRejectionReason[]
}

export interface TranscriptAssessmentOptions {
  speechRanges?: ContentTimeRange[]
  minConfidence?: number
  maxNoSpeechProbability?: number
  maxCompressionRatio?: number
  minWordsPerSecond?: number
  maxWordsPerSecond?: number
  duplicateWindow?: number
  requireAudioSupport?: boolean
}

export interface ClassifiedTranscript {
  accepted: TranscriptAssessment[]
  rejected: TranscriptAssessment[]
  all: TranscriptAssessment[]
  summary: {
    total: number
    accepted: number
    rejected: number
    meanConfidence: number
  }
}

export interface SceneSignal {
  time: number
  score: number
}

export interface VisualEvent extends ContentTimeRange {
  type: string
  confidence?: number
  importance?: number
  label?: string
}

export interface ContentMomentInput {
  duration?: number
  scenes?: SceneSignal[]
  audioBuckets?: AudioFeatureBucket[]
  speechRanges?: SpeechRange[]
  transcript?: TranscriptAssessment[]
  visualEvents?: VisualEvent[]
}

export interface ContentMomentWeights {
  scene: number
  audio: number
  speech: number
  reaction: number
  visual: number
}

export interface ContentMomentOptions {
  windowBefore?: number
  windowAfter?: number
  seedMergeDistance?: number
  minScore?: number
  reactionTerms?: string[]
  weights?: Partial<ContentMomentWeights>
}

export interface ScoredContentMoment extends ContentTimeRange {
  time: number
  score: number
  components: ContentMomentWeights
  labels: string[]
}

export interface HighlightWindow extends ContentTimeRange {
  score: number
  labels: string[]
  moments: number[]
}

export interface HighlightSelectionOptions {
  targetDuration?: number
  maxWindows?: number
  minWindowDuration?: number
  maxWindowDuration?: number
  mergeGap?: number
  diversityInterval?: number
  diversityWeight?: number
}

export interface HighlightSelection {
  windows: HighlightWindow[]
  selectedDuration: number
  totalScore: number
  rejectedCount: number
}

const EPSILON = 1e-6

function clamp(value: number, min = 0, max = 1): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

function rounded(value: number): number {
  return Number((Number.isFinite(value) ? value : 0).toFixed(6))
}

function finiteRange(range: ContentTimeRange): boolean {
  return Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start
}

function percentile(values: number[], ratio: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const position = clamp(ratio) * (sorted.length - 1)
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  if (lower === upper) return sorted[lower]
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)
}

function overlapDuration(left: ContentTimeRange, right: ContentTimeRange): number {
  return Math.max(0, Math.min(left.end, right.end) - Math.max(left.start, right.start))
}

function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function words(text: string): string[] {
  const normalized = normalizeText(text)
  return normalized ? normalized.split(/\s+/) : []
}

function mean(values: number[]): number {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0
}

/** Derive speech ranges from linear RMS/peak analysis buckets. */
export function detectSpeechRanges(
  input: AudioFeatureBucket[],
  options: VadOptions = {}
): SpeechRange[] {
  const buckets = input
    .filter(finiteRange)
    .map((bucket) => ({
      start: bucket.start,
      end: bucket.end,
      rms: clamp(bucket.rms),
      peak: clamp(bucket.peak)
    }))
    .sort((left, right) => left.start - right.start || left.end - right.end)
  if (!buckets.length) return []

  const rmsValues = buckets.map((bucket) => bucket.rms)
  const noiseFloor = clamp(options.noiseFloor ?? percentile(rmsValues, 0.2))
  const rmsThreshold = clamp(options.speechRms ?? Math.max(0.012, noiseFloor * 2.35))
  const peakThreshold = clamp(options.speechPeak ?? Math.max(0.045, rmsThreshold * 2.4))
  const releaseRms = Math.max(noiseFloor * 1.3, rmsThreshold * 0.62)
  const releasePeak = peakThreshold * 0.58
  const minSilence = Math.max(0, options.minSilenceDuration ?? 0.22)
  const minSpeech = Math.max(0, options.minSpeechDuration ?? 0.18)
  const pad = Math.max(0, options.pad ?? 0.06)
  const mediaStart = buckets[0].start
  const mediaEnd = Math.max(...buckets.map((bucket) => bucket.end))

  type ActiveRegion = { start: number; end: number; buckets: typeof buckets }
  const regions: ActiveRegion[] = []
  let active: ActiveRegion | null = null
  for (const bucket of buckets) {
    const startsSpeech = bucket.rms >= rmsThreshold || bucket.peak >= peakThreshold
    const sustainsSpeech = bucket.rms >= releaseRms || bucket.peak >= releasePeak
    if (!active) {
      if (startsSpeech) active = { start: bucket.start, end: bucket.end, buckets: [bucket] }
      continue
    }
    const gap = bucket.start - active.end
    if (gap > minSilence || !sustainsSpeech) {
      if (gap <= minSilence && startsSpeech) {
        active.end = bucket.end
        active.buckets.push(bucket)
      } else {
        regions.push(active)
        active = startsSpeech ? { start: bucket.start, end: bucket.end, buckets: [bucket] } : null
      }
    } else {
      active.end = Math.max(active.end, bucket.end)
      active.buckets.push(bucket)
    }
  }
  if (active) regions.push(active)

  // Bridge short inactive regions, including buckets below the release level.
  const merged: ActiveRegion[] = []
  for (const region of regions) {
    const previous = merged.at(-1)
    if (previous && region.start - previous.end <= minSilence + EPSILON) {
      previous.end = Math.max(previous.end, region.end)
      previous.buckets.push(...region.buckets)
    } else {
      merged.push({ ...region, buckets: [...region.buckets] })
    }
  }

  return merged
    .filter((region) => region.end - region.start >= minSpeech)
    .map((region): SpeechRange => {
      const meanRms = mean(region.buckets.map((bucket) => bucket.rms))
      const peak = Math.max(...region.buckets.map((bucket) => bucket.peak))
      const rmsEvidence = rmsThreshold > noiseFloor
        ? clamp((meanRms - noiseFloor) / (rmsThreshold * 1.8 - noiseFloor))
        : clamp(meanRms / Math.max(rmsThreshold, EPSILON))
      const peakEvidence = clamp(peak / Math.max(peakThreshold * 1.8, EPSILON))
      return {
        start: rounded(Math.max(mediaStart, region.start - pad)),
        end: rounded(Math.min(mediaEnd, region.end + pad)),
        confidence: rounded(clamp(0.2 + rmsEvidence * 0.5 + peakEvidence * 0.3)),
        meanRms: rounded(meanRms),
        peak: rounded(peak),
        bucketCount: region.buckets.length
      }
    })
}

function audioSupport(segment: ContentTimeRange, speechRanges: ContentTimeRange[]): number {
  const duration = segment.end - segment.start
  if (duration <= 0) return 0
  return clamp(speechRanges.reduce((total, range) => total + overlapDuration(segment, range), 0) / duration)
}

function repeatedTokenRatio(tokens: string[]): number {
  if (tokens.length < 4) return 0
  const counts = new Map<string, number>()
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
  return Math.max(0, ...counts.values()) / tokens.length
}

function repeatedPhraseRatio(tokens: string[]): number {
  if (tokens.length < 6) return 0
  const bigrams = new Map<string, number>()
  for (let index = 0; index < tokens.length - 1; index++) {
    const key = `${tokens[index]} ${tokens[index + 1]}`
    bigrams.set(key, (bigrams.get(key) ?? 0) + 1)
  }
  return Math.max(0, ...bigrams.values()) / Math.max(1, tokens.length - 1)
}

function modelConfidence(segment: WhisperTranscriptSegment): number {
  const wordScores = (segment.words ?? [])
    .map((word) => word.confidence)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  if (typeof segment.confidence === 'number' && Number.isFinite(segment.confidence)) {
    return clamp(segment.confidence)
  }
  if (wordScores.length) return clamp(mean(wordScores))
  if (typeof segment.avgLogprob === 'number' && Number.isFinite(segment.avgLogprob)) {
    return clamp(Math.exp(segment.avgLogprob))
  }
  return 0.72
}

function isNonSpeechPattern(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  if (/^[\s\p{P}\p{S}_]+$/u.test(trimmed)) return true
  return /^(\[.*\]|\(.*\))$/u.test(trimmed) &&
    /music|musica|applause|aplausos|silence|silencio/i.test(normalizeText(trimmed))
}

function jaccard(left: string[], right: string[]): number {
  const a = new Set(left)
  const b = new Set(right)
  if (!a.size || !b.size) return 0
  let intersection = 0
  for (const token of a) if (b.has(token)) intersection++
  return intersection / (a.size + b.size - intersection)
}

/** Score one Whisper segment and explain every hallucination signal. */
export function assessWhisperSegment(
  segment: WhisperTranscriptSegment,
  options: TranscriptAssessmentOptions = {},
  previous: WhisperTranscriptSegment[] = []
): TranscriptAssessment {
  const reasons: TranscriptRejectionReason[] = []
  const text = typeof segment.text === 'string' ? segment.text.trim() : ''
  const tokens = words(text)
  const timingValid = finiteRange(segment)
  if (!timingValid) reasons.push('invalid_timing')
  if (!text) reasons.push('empty_text')
  if (text && isNonSpeechPattern(text)) reasons.push('non_speech_pattern')

  const confidence = modelConfidence(segment)
  const minConfidence = clamp(options.minConfidence ?? 0.42)
  if (confidence < minConfidence) reasons.push('low_model_confidence')

  const noSpeech = clamp(segment.noSpeechProbability ?? 0)
  if (noSpeech > clamp(options.maxNoSpeechProbability ?? 0.62)) reasons.push('high_no_speech_probability')
  if ((segment.compressionRatio ?? 0) > Math.max(1, options.maxCompressionRatio ?? 2.4)) {
    reasons.push('excessive_compression')
  }
  if (repeatedTokenRatio(tokens) >= 0.5) reasons.push('repeated_token')
  if (repeatedPhraseRatio(tokens) >= 0.45) reasons.push('repeated_phrase')

  if (timingValid && tokens.length) {
    const rate = tokens.length / (segment.end - segment.start)
    const minRate = Math.max(0, options.minWordsPerSecond ?? 0.22)
    const maxRate = Math.max(minRate, options.maxWordsPerSecond ?? 6.5)
    if (rate < minRate || rate > maxRate) reasons.push('implausible_speech_rate')
  }

  const speechRanges = (options.speechRanges ?? []).filter(finiteRange)
  const support = timingValid && speechRanges.length ? audioSupport(segment, speechRanges) : speechRanges.length ? 0 : 1
  if ((options.requireAudioSupport ?? speechRanges.length > 0) && support < 0.18) reasons.push('no_audio_support')

  const duplicateWindow = Math.max(0, options.duplicateWindow ?? 12)
  const normalized = normalizeText(text)
  const duplicate = previous.some((candidate) => {
    if (!finiteRange(candidate) || !normalized) return false
    const temporalDistance = Math.max(0, segment.start - candidate.end, candidate.start - segment.end)
    if (temporalDistance > duplicateWindow) return false
    const candidateText = normalizeText(candidate.text)
    return normalized === candidateText || (tokens.length >= 4 && jaccard(tokens, words(candidateText)) >= 0.88)
  })
  if (duplicate) reasons.push('duplicate_neighbor')

  const penalties: Partial<Record<TranscriptRejectionReason, number>> = {
    invalid_timing: 1,
    empty_text: 1,
    low_model_confidence: 0.28,
    high_no_speech_probability: 0.45,
    no_audio_support: 0.42,
    excessive_compression: 0.28,
    repeated_token: 0.38,
    repeated_phrase: 0.32,
    duplicate_neighbor: 0.5,
    implausible_speech_rate: 0.25,
    non_speech_pattern: 0.65
  }
  let score = confidence * (1 - noSpeech * 0.6) * (speechRanges.length ? 0.35 + support * 0.65 : 1)
  for (const reason of reasons) score *= 1 - (penalties[reason] ?? 0)
  score = clamp(score)
  const hardReject = reasons.some((reason) =>
    reason === 'invalid_timing' || reason === 'empty_text' || reason === 'non_speech_pattern' || reason === 'duplicate_neighbor'
  )
  return {
    segment: {
      start: Number.isFinite(segment.start) ? segment.start : 0,
      end: Number.isFinite(segment.end) ? segment.end : 0,
      text,
      ...(Number.isFinite(segment.confidence) ? { confidence: clamp(segment.confidence!) } : {}),
      ...(Number.isFinite(segment.avgLogprob) ? { avgLogprob: segment.avgLogprob } : {}),
      ...(Number.isFinite(segment.noSpeechProbability) ? { noSpeechProbability: clamp(segment.noSpeechProbability!) } : {}),
      ...(Number.isFinite(segment.compressionRatio) ? { compressionRatio: Math.max(0, segment.compressionRatio!) } : {}),
      ...(segment.words ? {
        words: segment.words.filter(finiteRange).map((word) => ({
          start: word.start,
          end: word.end,
          text: typeof word.text === 'string' ? word.text : '',
          ...(Number.isFinite(word.confidence) ? { confidence: clamp(word.confidence!) } : {})
        }))
      } : {})
    },
    accepted: !hardReject && score >= minConfidence,
    confidence: rounded(score),
    audioSupport: rounded(support),
    reasons: [...new Set(reasons)]
  }
}

/** Classify in timeline order so neighboring Whisper loops are rejected. */
export function classifyTranscriptSegments(
  segments: WhisperTranscriptSegment[],
  options: TranscriptAssessmentOptions = {}
): ClassifiedTranscript {
  const ordered = [...segments].sort((left, right) => left.start - right.start || left.end - right.end)
  const history: WhisperTranscriptSegment[] = []
  const all = ordered.map((segment) => {
    const assessment = assessWhisperSegment(segment, options, history)
    history.push(assessment.segment)
    return assessment
  })
  const accepted = all.filter((item) => item.accepted)
  const rejected = all.filter((item) => !item.accepted)
  return {
    accepted,
    rejected,
    all,
    summary: {
      total: all.length,
      accepted: accepted.length,
      rejected: rejected.length,
      meanConfidence: rounded(mean(all.map((item) => item.confidence)))
    }
  }
}

const DEFAULT_REACTION_TERMS = [
  'wow', 'whoa', 'no', 'vamos', 'dios', 'madre', 'increible', 'brutal', 'loco',
  'what', 'god', 'yes', 'lets go', 'holy', 'jaja', 'haha', 'mira', 'cuidado'
]

function containsReaction(text: string, terms: string[]): boolean {
  const normalized = ` ${normalizeText(text)} `
  return terms.some((term) => normalized.includes(` ${normalizeText(term)} `))
}

function inferredDuration(input: ContentMomentInput): number {
  const values = [
    input.duration ?? 0,
    ...(input.audioBuckets ?? []).map((item) => item.end),
    ...(input.speechRanges ?? []).map((item) => item.end),
    ...(input.transcript ?? []).map((item) => item.segment.end),
    ...(input.visualEvents ?? []).map((item) => item.end),
    ...(input.scenes ?? []).map((item) => item.time)
  ].filter(Number.isFinite)
  return Math.max(0, ...values)
}

function proximity(time: number, target: number, radius: number): number {
  return radius <= 0 ? (Math.abs(time - target) <= EPSILON ? 1 : 0) : clamp(1 - Math.abs(time - target) / radius)
}

/** Combine scene, audio, speech/reaction and optional vision signals into ranked moments. */
export function scoreContentMoments(
  input: ContentMomentInput,
  options: ContentMomentOptions = {}
): ScoredContentMoment[] {
  const duration = inferredDuration(input)
  if (duration <= 0) return []
  const before = Math.max(0, options.windowBefore ?? 2.5)
  const after = Math.max(0.05, options.windowAfter ?? 4.5)
  const mergeDistance = Math.max(0, options.seedMergeDistance ?? 0.6)
  const minScore = clamp(options.minScore ?? 0.16)
  const weights: ContentMomentWeights = {
    scene: clamp(options.weights?.scene ?? 0.22),
    audio: clamp(options.weights?.audio ?? 0.27),
    speech: clamp(options.weights?.speech ?? 0.12),
    reaction: clamp(options.weights?.reaction ?? 0.28),
    visual: clamp(options.weights?.visual ?? 0.38)
  }
  const scenes = (input.scenes ?? []).filter((item) => Number.isFinite(item.time) && item.time >= 0 && item.time <= duration)
  const audio = (input.audioBuckets ?? []).filter(finiteRange)
  const speech = (input.speechRanges ?? []).filter(finiteRange)
  const transcript = (input.transcript ?? []).filter((item) => item.accepted && finiteRange(item.segment))
  const visuals = (input.visualEvents ?? []).filter(finiteRange)
  const reactionTerms = options.reactionTerms ?? DEFAULT_REACTION_TERMS

  const audioLow = percentile(audio.map((bucket) => clamp(bucket.rms)), 0.2)
  const audioHigh = Math.max(audioLow + EPSILON, percentile(audio.map((bucket) => clamp(Math.max(bucket.rms, bucket.peak * 0.55))), 0.9))
  const audioStrength = (bucket: AudioFeatureBucket): number =>
    clamp((Math.max(clamp(bucket.rms), clamp(bucket.peak) * 0.55) - audioLow) / (audioHigh - audioLow))

  const seeds: number[] = [
    ...scenes.filter((item) => clamp(item.score) >= 0.2).map((item) => item.time),
    ...audio.filter((item) => audioStrength(item) >= 0.58).map((item) => (item.start + item.end) / 2),
    ...transcript.filter((item) => containsReaction(item.segment.text, reactionTerms)).map((item) => (item.segment.start + item.segment.end) / 2),
    ...visuals.map((item) => (item.start + item.end) / 2)
  ].sort((left, right) => left - right)
  if (!seeds.length) return []
  const mergedSeeds: number[] = []
  for (const seed of seeds) {
    const previous = mergedSeeds.at(-1)
    if (previous !== undefined && seed - previous <= mergeDistance) {
      mergedSeeds[mergedSeeds.length - 1] = (previous + seed) / 2
    } else mergedSeeds.push(seed)
  }

  const radius = Math.max(before, after, 0.1)
  return mergedSeeds
    .map((time): ScoredContentMoment => {
      const scene = Math.max(0, ...scenes.map((item) => clamp(item.score) * proximity(time, item.time, radius)))
      const nearbyAudio = audio.filter((item) => overlapDuration(item, { start: time - before, end: time + after }) > 0)
      const audioScore = Math.max(0, ...nearbyAudio.map(audioStrength))
      const nearbySpeech = speech.filter((item) => overlapDuration(item, { start: time - before, end: time + after }) > 0)
      const speechScore = Math.max(0, ...nearbySpeech.map((item) => clamp(item.confidence)))
      const nearbyTranscript = transcript.filter((item) => overlapDuration(item.segment, { start: time - before, end: time + after }) > 0)
      const reaction = Math.max(0, ...nearbyTranscript
        .filter((item) => containsReaction(item.segment.text, reactionTerms))
        .map((item) => item.confidence))
      const nearbyVisuals = visuals.filter((item) => overlapDuration(item, { start: time - before, end: time + after }) > 0)
      const visual = Math.max(0, ...nearbyVisuals.map((item) => clamp((item.confidence ?? 0.7) * (item.importance ?? 1))))
      const components: ContentMomentWeights = {
        scene: rounded(scene),
        audio: rounded(audioScore),
        speech: rounded(speechScore),
        reaction: rounded(reaction),
        visual: rounded(visual)
      }
      const score = clamp(
        scene * weights.scene + audioScore * weights.audio + speechScore * weights.speech +
        reaction * weights.reaction + visual * weights.visual
      )
      const labels = [
        ...(scene >= 0.45 ? ['scene-change'] : []),
        ...(audioScore >= 0.6 ? ['audio-peak'] : []),
        ...(speechScore >= 0.5 ? ['speech'] : []),
        ...(reaction >= 0.45 ? ['reaction'] : []),
        ...nearbyVisuals.map((item) => item.label || item.type).filter(Boolean)
      ]
      return {
        start: rounded(Math.max(0, time - before)),
        end: rounded(Math.min(duration, time + after)),
        time: rounded(time),
        score: rounded(score),
        components,
        labels: [...new Set(labels)].sort()
      }
    })
    .filter((moment) => moment.end > moment.start && moment.score >= minScore)
    .sort((left, right) => right.score - left.score || left.time - right.time)
}

function normalizeMomentWindow(moment: ScoredContentMoment, options: HighlightSelectionOptions): HighlightWindow | null {
  if (!finiteRange(moment) || !Number.isFinite(moment.time)) return null
  const minDuration = Math.max(0.05, options.minWindowDuration ?? 1)
  const maxDuration = Math.max(minDuration, options.maxWindowDuration ?? 12)
  let start = Math.max(0, moment.start)
  let end = moment.end
  if (end - start > maxDuration) {
    start = Math.max(moment.start, moment.time - maxDuration * 0.4)
    end = start + maxDuration
    if (end > moment.end) {
      end = moment.end
      start = end - maxDuration
    }
  }
  if (end - start < minDuration) {
    const missing = minDuration - (end - start)
    start = Math.max(0, start - missing / 2)
    end += missing / 2
  }
  return {
    start: rounded(start),
    end: rounded(end),
    score: clamp(moment.score),
    labels: [...new Set(moment.labels)].sort(),
    moments: [moment.time]
  }
}

function windowCenter(window: ContentTimeRange): number {
  return (window.start + window.end) / 2
}

/** Select highlight windows with a greedy temporal-diversity penalty, then merge overlaps. */
export function selectHighlightWindows(
  moments: ScoredContentMoment[],
  options: HighlightSelectionOptions = {}
): HighlightSelection {
  const candidates = moments
    .map((moment) => normalizeMomentWindow(moment, options))
    .filter((item): item is HighlightWindow => item !== null)
  const maxWindows = Math.max(0, Math.floor(options.maxWindows ?? 12))
  const targetDuration = Math.max(0, options.targetDuration ?? Number.POSITIVE_INFINITY)
  const diversityInterval = Math.max(EPSILON, options.diversityInterval ?? 30)
  const diversityWeight = clamp(options.diversityWeight ?? 0.5)
  const selected: HighlightWindow[] = []
  const remaining = [...candidates]
  let selectedDuration = 0

  while (remaining.length && selected.length < maxWindows && selectedDuration < targetDuration - EPSILON) {
    let bestIndex = 0
    let bestUtility = -1
    for (let index = 0; index < remaining.length; index++) {
      const candidate = remaining[index]
      const nearest = selected.length
        ? Math.min(...selected.map((item) => Math.abs(windowCenter(item) - windowCenter(candidate))))
        : diversityInterval
      const diversity = clamp(nearest / diversityInterval)
      const utility = candidate.score * (1 - diversityWeight + diversityWeight * diversity)
      if (utility > bestUtility + EPSILON || (Math.abs(utility - bestUtility) <= EPSILON && candidate.start < remaining[bestIndex].start)) {
        bestUtility = utility
        bestIndex = index
      }
    }
    const [chosen] = remaining.splice(bestIndex, 1)
    const remainingDuration = targetDuration - selectedDuration
    if (chosen.end - chosen.start > remainingDuration) {
      if (remainingDuration < Math.max(0.05, options.minWindowDuration ?? 1)) break
      chosen.end = rounded(chosen.start + remainingDuration)
    }
    selected.push(chosen)
    selectedDuration += chosen.end - chosen.start
  }

  const mergeGap = Math.max(0, options.mergeGap ?? 0.35)
  const windows: HighlightWindow[] = []
  for (const current of selected.sort((left, right) => left.start - right.start || right.score - left.score)) {
    const previous = windows.at(-1)
    if (previous && current.start <= previous.end + mergeGap) {
      const leftDuration = previous.end - previous.start
      const rightDuration = current.end - current.start
      previous.end = rounded(Math.max(previous.end, current.end))
      previous.score = rounded(clamp((previous.score * leftDuration + current.score * rightDuration) / Math.max(EPSILON, leftDuration + rightDuration)))
      previous.labels = [...new Set([...previous.labels, ...current.labels])].sort()
      previous.moments = [...new Set([...previous.moments, ...current.moments])].sort((left, right) => left - right)
    } else windows.push({ ...current, labels: [...current.labels], moments: [...current.moments] })
  }
  const duration = windows.reduce((total, window) => total + window.end - window.start, 0)
  return {
    windows,
    selectedDuration: rounded(duration),
    totalScore: rounded(windows.reduce((total, window) => total + window.score, 0)),
    rejectedCount: Math.max(0, moments.length - selected.length)
  }
}
