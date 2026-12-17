import type {
  AnyClip,
  AudioClip,
  ProjectDocument,
  TextAnimIn,
  TextAnimOut,
  TextStyle,
  VideoClip
} from '../types/document'
import {
  clipSpeed,
  clipTimelineEnd,
  mergeTimeRanges,
  projectDuration,
  projectSequenceView,
  rangesKeepMaterial,
  type TimeRange
} from '../document/ops'
import { mergeTextStyle, migrateTextStyle } from '../subtitles/text-style'

export interface TranscriptWord extends TimeRange {
  text: string
  confidence?: number
  speaker?: string
}

export interface SpeechSegment extends TimeRange {
  text: string
  words?: TranscriptWord[]
  speaker?: string
}

export interface HighlightRange extends TimeRange {
  score?: number
  label?: string
}

export type MacroName =
  | 'removeDeadAir'
  | 'removeFillerWords'
  | 'makeHighlightCut'
  | 'createHook'
  | 'duckMusicUnderSpeech'
  | 'reframeVertical'
  | 'captionSpeech'

export type MacroCommand =
  | { op: 'removeTimeRanges'; ranges: TimeRange[] }
  | { op: 'update'; clipId: string; patch: Partial<AnyClip> }
  | {
      op: 'addText'
      source?: 'subtitle'
      text: string
      at: number
      duration: number
      style?: Partial<TextStyle>
      animIn?: TextAnimIn
      animOut?: TextAnimOut
    }
  | { op: 'replaceDoc'; doc: ProjectDocument }

export interface MacroPlanSummary {
  durationBefore: number
  estimatedDurationAfter: number
  removedDuration: number
  addedDuration: number
  commandCount: number
  affectedClipIds: string[]
}

export interface MacroPlan {
  macro: MacroName
  commands: MacroCommand[]
  warnings: string[]
  summary: MacroPlanSummary
  metadata?: Record<string, unknown>
}

const EPSILON = 1e-6

function finiteRange(range: TimeRange): boolean {
  return Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start
}

function rangeDuration(ranges: TimeRange[]): number {
  return mergeTimeRanges(ranges).reduce((total, range) => total + range.end - range.start, 0)
}

function clampRanges(ranges: TimeRange[], duration: number): TimeRange[] {
  const normalized = mergeTimeRanges(
    ranges
      .filter(finiteRange)
      .map((range) => ({ start: Math.max(0, range.start), end: Math.min(duration, range.end) }))
  )
  const merged: TimeRange[] = []
  for (const range of normalized) {
    const previous = merged[merged.length - 1]
    if (previous && range.start <= previous.end + EPSILON) previous.end = Math.max(previous.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

function basePlan(
  macro: MacroName,
  doc: ProjectDocument,
  commands: MacroCommand[],
  values: {
    removedDuration?: number
    addedDuration?: number
    affectedClipIds?: string[]
    warnings?: string[]
    metadata?: Record<string, unknown>
  } = {}
): MacroPlan {
  const before = projectDuration(doc)
  const removed = values.removedDuration ?? 0
  const added = values.addedDuration ?? 0
  return {
    macro,
    commands,
    warnings: values.warnings ?? [],
    summary: {
      durationBefore: before,
      estimatedDurationAfter: Math.max(0, before - removed + added),
      removedDuration: removed,
      addedDuration: added,
      commandCount: commands.length,
      affectedClipIds: [...new Set(values.affectedClipIds ?? [])].sort()
    },
    metadata: values.metadata
  }
}

export function planRemoveDeadAir(
  doc: ProjectDocument,
  silences: TimeRange[],
  options: { minDuration?: number; pad?: number } = {}
): MacroPlan {
  const duration = projectDuration(doc)
  const minDuration = Math.max(0, options.minDuration ?? 0.5)
  const pad = Math.max(0, options.pad ?? 0.1)
  const ranges = clampRanges(
    silences
      .filter((range) => finiteRange(range) && range.end - range.start >= minDuration)
      .map((range) => ({ start: range.start + pad, end: range.end - pad })),
    duration
  )
  const commands: MacroCommand[] = ranges.length ? [{ op: 'removeTimeRanges', ranges }] : []
  return basePlan('removeDeadAir', doc, commands, {
    removedDuration: rangeDuration(ranges),
    metadata: { ranges, minDuration, pad }
  })
}

const DEFAULT_FILLERS = [
  'ah', 'eh', 'em', 'este', 'esto', 'mmm', 'pues', 'um', 'uh', 'erm', 'like'
]

function normalizeWord(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^a-z0-9]/g, '')
}

export function planRemoveFillerWords(
  doc: ProjectDocument,
  words: TranscriptWord[],
  options: { fillers?: string[]; pad?: number; minConfidence?: number } = {}
): MacroPlan {
  const fillerSet = new Set((options.fillers ?? DEFAULT_FILLERS).map(normalizeWord).filter(Boolean))
  const pad = Math.max(0, options.pad ?? 0.035)
  const minConfidence = options.minConfidence ?? 0
  const matches = words.filter(
    (word) =>
      finiteRange(word) &&
      (word.confidence ?? 1) >= minConfidence &&
      fillerSet.has(normalizeWord(word.text))
  )
  const duration = projectDuration(doc)
  const ranges = clampRanges(
    matches.map((word) => ({ start: word.start - pad, end: word.end + pad })),
    duration
  )
  const commands: MacroCommand[] = ranges.length ? [{ op: 'removeTimeRanges', ranges }] : []
  return basePlan('removeFillerWords', doc, commands, {
    removedDuration: rangeDuration(ranges),
    metadata: { ranges, matchedWords: matches.map((word) => word.text), minConfidence, pad }
  })
}

function complementRanges(kept: TimeRange[], from: number, to: number): TimeRange[] {
  const result: TimeRange[] = []
  let cursor = from
  for (const range of clampRanges(kept, to).filter((range) => range.end > from)) {
    const start = Math.max(from, range.start)
    if (start > cursor + EPSILON) result.push({ start: cursor, end: start })
    cursor = Math.max(cursor, range.end)
  }
  if (cursor < to - EPSILON) result.push({ start: cursor, end: to })
  return result
}

function subtractRanges(range: TimeRange, cuts: TimeRange[]): TimeRange[] {
  const result: TimeRange[] = []
  let cursor = range.start
  for (const cut of mergeTimeRanges(cuts)) {
    if (cut.end <= cursor || cut.start >= range.end) continue
    if (cut.start > cursor) result.push({ start: cursor, end: Math.min(range.end, cut.start) })
    cursor = Math.max(cursor, cut.end)
    if (cursor >= range.end) break
  }
  if (cursor < range.end) result.push({ start: cursor, end: range.end })
  return result
}

export function planMakeHighlightCut(
  doc: ProjectDocument,
  highlights: HighlightRange[],
  options: { targetDuration?: number; sourceRange?: TimeRange } = {}
): MacroPlan {
  const totalDuration = projectDuration(doc)
  const source = options.sourceRange ?? { start: 0, end: totalDuration }
  const sourceStart = Math.max(0, source.start)
  const sourceEnd = Math.min(totalDuration, source.end)
  const target = Math.max(0, options.targetDuration ?? sourceEnd - sourceStart)
  let remaining = target
  const ranked = highlights
    .filter(finiteRange)
    .map((range, index) => ({ ...range, index }))
    .sort((left, right) =>
      (right.score ?? 0) - (left.score ?? 0) || left.start - right.start || left.index - right.index
    )
  const selected: HighlightRange[] = []
  for (const range of ranked) {
    if (remaining <= EPSILON) break
    const start = Math.max(sourceStart, range.start)
    const end = Math.min(sourceEnd, range.end)
    if (end - start <= EPSILON) continue
    for (const segment of subtractRanges({ start, end }, selected)) {
      if (remaining <= EPSILON) break
      const take = Math.min(segment.end - segment.start, remaining)
      selected.push({ start: segment.start, end: segment.start + take, score: range.score, label: range.label })
      remaining -= take
    }
  }
  const selection = mergeTimeRanges(selected)
  const kept = rangesKeepMaterial(doc, selection) ? selection : []
  // An empty highlight search must not become a command to delete everything.
  const ranges = kept.length ? complementRanges(kept, sourceStart, sourceEnd) : []
  const commands: MacroCommand[] = ranges.length ? [{ op: 'removeTimeRanges', ranges }] : []
  return basePlan('makeHighlightCut', doc, commands, {
    removedDuration: rangeDuration(ranges),
    warnings: kept.length ? [] : ['No valid highlight ranges were available.'],
    metadata: { selected: kept, removedRanges: ranges, targetDuration: target }
  })
}

function deterministicId(base: string, suffix: string, used: Set<string>): string {
  let candidate = `${base}__${suffix}`
  let counter = 2
  while (used.has(candidate)) candidate = `${base}__${suffix}_${counter++}`
  used.add(candidate)
  return candidate
}

function cloneHookClip(
  clip: AnyClip,
  hook: TimeRange,
  hookStart: number,
  usedIds: Set<string>,
  linkIds: Map<string, string>
): AnyClip | null {
  const start = Math.max(clip.start, hook.start)
  const end = Math.min(clipTimelineEnd(clip), hook.end)
  if (end - start <= EPSILON) return null
  const suffix = `hook_${Math.round(hook.start * 1000)}_${Math.round(hook.end * 1000)}`
  const copy = structuredClone(clip) as AnyClip
  copy.id = deterministicId(clip.id, suffix, usedIds)
  copy.start = start - hookStart
  if (copy.linkId) {
    const mapped = linkIds.get(copy.linkId) ?? `${copy.linkId}__${suffix}`
    linkIds.set(copy.linkId, mapped)
    copy.linkId = mapped
  }
  if ('outPoint' in copy && 'outPoint' in clip) {
    const speed = clipSpeed(clip)
    copy.inPoint = clip.inPoint + (start - clip.start) * speed
    copy.outPoint = clip.inPoint + (end - clip.start) * speed
    if ('transitionIn' in copy && 'transitionIn' in clip && start > clip.start) copy.transitionIn = undefined
    if ('transitionOut' in copy && 'transitionOut' in clip && end < clipTimelineEnd(clip)) copy.transitionOut = undefined
  } else if ('end' in copy) {
    copy.end = end - hookStart
    if ('words' in copy && copy.words?.length) {
      const offset = start - clip.start
      copy.words = copy.words
        .filter((word) => word.end > offset && word.start < offset + (end - start))
        .map((word) => ({
          ...word,
          start: Math.max(0, word.start - offset),
          end: Math.min(end - start, word.end - offset)
        }))
    }
  }
  return copy
}

export function planCreateHook(
  doc: ProjectDocument,
  hook: TimeRange,
  options: { maxDuration?: number } = {},
  sequenceId: string | null = null
): MacroPlan {
  const view = projectSequenceView(doc, sequenceId)
  const duration = projectDuration(view)
  const maxDuration = Math.max(0.1, options.maxDuration ?? 12)
  const start = Math.max(0, Math.min(duration, hook.start))
  const end = Math.max(start, Math.min(duration, hook.end, start + maxDuration))
  if (end - start <= EPSILON || !rangesKeepMaterial(view, [{ start, end }])) {
    return basePlan('createHook', view, [], { warnings: ['The hook range is empty or outside the timeline.'] })
  }
  const range = { start, end }
  const hookDuration = end - start
  const next = structuredClone(doc)
  if (!sequenceId) next.markers = next.markers?.map((marker) => ({ ...marker, time: marker.time + hookDuration }))
  const usedIds = new Set(doc.tracks.flatMap((track) => track.clips.map((clip) => clip.id)))
  const linkIds = new Map<string, string>()
  const affected: string[] = []
  for (const track of next.tracks) {
    const originals = track.clips as AnyClip[]
    const targets = sequenceId ? originals.filter(clip => clip.sequenceId === sequenceId) : originals
    if (!targets.length) continue
    const hooks = targets
      .map((clip) => cloneHookClip(clip, range, start, usedIds, linkIds))
      .filter((clip): clip is AnyClip => clip !== null)
    for (const clip of targets) {
      clip.start += hookDuration
      if ('end' in clip) clip.end += hookDuration
    }
    affected.push(...hooks.map((clip) => clip.id))
    ;(track as { clips: AnyClip[] }).clips = [...hooks, ...originals].sort((a, b) => a.start - b.start)
  }
  return basePlan('createHook', view, [{ op: 'replaceDoc', doc: next }], {
    addedDuration: hookDuration,
    affectedClipIds: affected,
    metadata: { hookRange: range, duplicatedDuration: hookDuration }
  })
}

function isLikelyMusicClip(doc: ProjectDocument, clip: AudioClip): boolean {
  if (clip.linkId) return false
  const asset = doc.assets.find((item) => item.id === clip.assetId)
  const label = `${asset?.name ?? ''} ${asset?.path ?? ''}`.toLocaleLowerCase()
  return /\b(music|musica|música|bgm|soundtrack|song|beat)\b/.test(label)
}

function duckKeyframes(
  clip: AudioClip,
  speech: TimeRange[],
  amount: number,
  attack: number,
  release: number
): Array<{ t: number; value: number }> {
  const duration = clipTimelineEnd(clip) - clip.start
  const baseline = Math.max(0, clip.volume ?? 1)
  const ducked = baseline * amount
  const points = new Map<number, number>([[0, baseline], [duration, baseline]])
  for (const range of speech) {
    const start = Math.max(clip.start, range.start)
    const end = Math.min(clipTimelineEnd(clip), range.end)
    if (end <= start) continue
    points.set(Math.max(0, start - clip.start - attack), baseline)
    points.set(start - clip.start, ducked)
    points.set(end - clip.start, ducked)
    points.set(Math.min(duration, end - clip.start + release), baseline)
  }
  return [...points.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([t, value]) => ({ t, value }))
}

export function planDuckMusicUnderSpeech(
  doc: ProjectDocument,
  speechRanges: TimeRange[],
  options: {
    musicClipIds?: string[]
    amount?: number
    attack?: number
    release?: number
  } = {}
): MacroPlan {
  const speech = clampRanges(speechRanges, projectDuration(doc))
  const requested = options.musicClipIds ? new Set(options.musicClipIds) : null
  const amount = Math.max(0, Math.min(1, options.amount ?? 0.25))
  const attack = Math.max(0, options.attack ?? 0.15)
  const release = Math.max(0, options.release ?? 0.25)
  const music = doc.tracks
    .filter((track) => track.kind === 'audio')
    .flatMap((track) => track.clips)
    .filter((clip) => requested?.has(clip.id) ?? isLikelyMusicClip(doc, clip))
  const commands: MacroCommand[] = music.map((clip) => ({
    op: 'update',
    clipId: clip.id,
    patch: { volumeKeyframes: duckKeyframes(clip, speech, amount, attack, release) }
  }))
  return basePlan('duckMusicUnderSpeech', doc, commands, {
    affectedClipIds: music.map((clip) => clip.id),
    warnings: music.length ? [] : ['No music clips were detected; pass valid musicClipIds explicitly.'],
    metadata: { speechRanges: speech, amount, attack, release }
  })
}

export function planReframeVertical(
  doc: ProjectDocument,
  options: { width?: number; height?: number; clipIds?: string[] } = {}
): MacroPlan {
  const width = Math.max(1, Math.round(options.width ?? 1080))
  const height = Math.max(1, Math.round(options.height ?? 1920))
  const requested = options.clipIds ? new Set(options.clipIds) : null
  const next = structuredClone(doc)
  next.canvas.width = width
  next.canvas.height = height
  const affected: string[] = []
  for (const track of next.tracks) {
    if (track.kind !== 'video') continue
    for (const clip of track.clips) {
      if (requested && !requested.has(clip.id)) continue
      const asset = next.assets.find((item) => item.id === clip.assetId)
      if (!asset?.width || !asset.height) continue
      const contain = Math.min(width / asset.width, height / asset.height)
      const cover = Math.max(width / asset.width, height / asset.height)
      const coverScale = cover / contain
      clip.transform = {
        x: clip.transform?.x ?? 0,
        y: clip.transform?.y ?? 0,
        rotation: clip.transform?.rotation ?? 0,
        scale: coverScale
      }
      affected.push(clip.id)
    }
  }
  return basePlan('reframeVertical', doc, [{ op: 'replaceDoc', doc: next }], {
    affectedClipIds: affected,
    warnings: affected.length ? [] : ['No selected video clips had source dimensions for reframing.'],
    metadata: { canvas: { width, height }, strategy: 'cover' }
  })
}

const DEFAULT_CAPTION_STYLE = migrateTextStyle({
  fontFamily: 'Bebas Neue',
  fontSize: 72,
  color: '#FFFFFF',
  bold: false,
  italic: false,
  x: 0.5,
  y: 0.85,
  align: 'center',
  maxWidth: 0.9,
  outlineColor: '#000000',
  outlineWidth: 6,
  shadowColor: '#000000',
  shadowBlur: 8,
  shadowOffsetX: 0,
  shadowOffsetY: 4
})

export function planCaptionSpeech(
  doc: ProjectDocument,
  segments: SpeechSegment[],
  options: {
    style?: Partial<TextStyle>
    animIn?: TextAnimIn
    animOut?: TextAnimOut
    minDuration?: number
  } = {}
): MacroPlan {
  const duration = projectDuration(doc)
  const minDuration = Math.max(0.05, options.minDuration ?? 0.25)
  const valid = segments
    .filter((segment) => finiteRange(segment) && segment.text.trim())
    .map((segment) => ({
      ...segment,
      start: Math.max(0, segment.start),
      end: Math.min(duration, Math.max(segment.end, segment.start + minDuration))
    }))
    .filter((segment) => segment.end > segment.start)
    .sort((left, right) => left.start - right.start || left.end - right.end || left.text.localeCompare(right.text))
  const commands: MacroCommand[] = valid.map((segment) => ({
    op: 'addText',
    source: 'subtitle',
    text: segment.text.trim(),
    at: segment.start,
    duration: segment.end - segment.start,
    style: mergeTextStyle(DEFAULT_CAPTION_STYLE, options.style ?? {}),
    animIn: options.animIn ?? 'none',
    animOut: options.animOut ?? 'none'
  }))
  return basePlan('captionSpeech', doc, commands, {
    metadata: { captionCount: commands.length, minDuration }
  })
}
