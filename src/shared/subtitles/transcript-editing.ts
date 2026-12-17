import { clipSpeed, clipTimelineEnd, genId, rangesKeepMaterial, removeTimeRanges, type TimeRange } from '../document/ops'
import { trimTextMotion } from '../document/motion-path'
import { projectDocumentIssue } from '../document/validation'
import type { ProjectDocument, SubtitleWord, TextClip, TimedClip } from '../types/document'
import { isCaption } from './files'

export interface TranscriptUnit extends TimeRange {
  text: string
  speaker?: string
  clipId?: string
  source: 'transcription' | 'subtitle' | 'words' | 'asset' | 'whisper'
  precision: 'word' | 'segment'
}

type Segment = TimeRange & { text: string; speaker?: string; words?: SubtitleWord[] }
export interface TranscriptSelection { anchor: number; focus: number }
const EPS = 1e-6
const clean = (value: string) => value.replace(/\s+/g, ' ').trim()
const valid = (s: TimeRange) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start

// An edited caption can retain obsolete karaoke data. Don't silently put
// the old script back on screen or estimate timing from character counts.
function aligned(segment: Segment, offset: number): segment is Segment & { words: SubtitleWord[] } {
  const { words } = segment
  return !!words?.length && words.every((word, i) =>
    valid(word) && word.text.trim() && word.start + offset >= segment.start - EPS &&
    word.end + offset <= segment.end + EPS && (!i || word.start >= words[i - 1].end - EPS)
  ) && clean(words.map(w => w.text).join(' ')) === clean(segment.text)
}

function units(segment: Segment, source: TranscriptUnit['source'], offset: number, clipId?: string): TranscriptUnit[] {
  if (!valid(segment) || !segment.text.trim()) return []
  const info = { source, clipId, speaker: segment.speaker }
  if (!aligned(segment, offset)) {
    return [{ ...info, start: segment.start, end: segment.end, text: clean(segment.text), precision: 'segment' }]
  }
  return segment.words.map(w => ({
    ...info, start: w.start + offset, end: w.end + offset, text: w.text.trim(), precision: 'word'
  }))
}

// transcribeClips returns absolute times for both segments and their words.
export function unitsFromSegments(segments: readonly Segment[]): TranscriptUnit[] {
  return segments.flatMap(s => units(s, 'whisper', 0)).sort((a, b) => a.start - b.start)
}

/** Retain word timings while grouping short phrases for source search.
 * Chunk boundaries can clip the last word. Never store negative/empty spans. */
export function sourcePhrases(
  segments: readonly SubtitleWord[], granularity: 'word' | 'sentence', from: number, through: number
): Segment[] {
  const phrases: Segment[] = []
  for (const s of segments) {
    const word = { text: s.text.trim(), start: from + Math.max(0, s.start), end: Math.min(through, from + s.end) }
    if (!valid(word) || !word.text) continue
    const last = phrases.at(-1)
    if (last?.words && word.start - last.end < 1 && word.end - last.start < 8 && !/[.!?]$/.test(last.text)) {
      last.text += ' ' + word.text
      last.end = Math.max(last.end, word.end)
      last.words.push(word)
    } else {
      phrases.push(granularity === 'word' ? { ...word, words: [word] } : word)
    }
  }
  return phrases
}

// null is the main sequence itself, never a wildcard over nested interviews.
export function transcriptUnits(doc: ProjectDocument, sequenceId: string | null): TranscriptUnit[] {
  const result: TranscriptUnit[] = []
  const coverage: TimeRange[] = []
  for (const track of doc.tracks) {
    if (track.kind !== 'text') continue
    for (const clip of track.clips) {
      if ((clip.sequenceId ?? null) !== sequenceId || (!isCaption(clip) && !clip.words?.length)) continue
      const source = clip.source === 'transcription' || clip.source === 'subtitle' ? clip.source : 'words'
      const items = units(clip, source, clip.start, clip.id)
      if (items.length) coverage.push(clip)
      result.push(...items)
    }
  }

  // Fill gaps from the source viewer. Saved phrases are in source seconds,
  // including for trimmed, accelerated and duplicated uses of the same file.
  const assets = new Map(doc.assets.map(asset => [asset.id, asset]))
  const covered: TimeRange[] = []
  for (const range of coverage.sort((a, b) => a.start - b.start)) {
    const last = covered.at(-1)
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else covered.push({ start: range.start, end: range.end })
  }
  const hasCaption = (start: number, end: number) => {
    let lo = 0, hi = covered.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (covered[mid].end <= start) lo = mid + 1
      else hi = mid
    }
    return lo < covered.length && covered[lo].start < end
  }
  const seen = new Set<string>()
  for (const track of doc.tracks) {
    if (track.kind !== 'video' && track.kind !== 'audio') continue
    for (const clip of track.clips) {
      if ((clip.sequenceId ?? null) !== sequenceId || clip.multicam?.active === false ||
          ('freezeFrame' in clip && clip.freezeFrame !== undefined)) continue
      const transcript = assets.get(clip.assetId)?.transcript
      if (!Array.isArray(transcript)) continue
      for (const phrase of transcript) {
        if (!phrase || !valid(phrase) || typeof phrase.text !== 'string' || !phrase.text.trim()) continue
        if (phrase.end <= clip.inPoint || phrase.start >= clip.outPoint) continue
        for (const part of units(phrase, 'asset', 0, clip.id)) {
          // Only complete words or whole untimed phrases survive a trim.
          if (part.start < clip.inPoint - EPS || part.end > clip.outPoint + EPS) continue
          const start = clip.start + (Math.max(part.start, clip.inPoint) - clip.inPoint) / clipSpeed(clip)
          const end = clip.start + (Math.min(part.end, clip.outPoint) - clip.inPoint) / clipSpeed(clip)
          const key = JSON.stringify([clip.assetId, start, end, part.text])
          if (seen.has(key) || hasCaption(start, end)) continue
          seen.add(key)
          result.push({ ...part, start, end })
        }
      }
    }
  }
  return result.sort((a, b) => a.start - b.start)
}

export function transcriptRange(items: readonly TranscriptUnit[], anchor: number, focus: number): TimeRange | null {
  const from = Math.min(anchor, focus)
  const to = Math.max(anchor, focus)
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to >= items.length) return null
  let end = items[from].end
  for (let i = from; i <= to; i++) end = Math.max(end, items[i].end)
  const range = { start: items[from].start, end }
  return valid(range) ? range : null
}

export function searchTranscript(items: readonly TranscriptUnit[], query: string): TranscriptSelection[] {
  const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const needle = fold(query)
  if (!needle) return []
  const offsets: number[] = []
  let text = ''
  for (const item of items) {
    if (text) text += ' '
    offsets.push(text.length)
    text += fold(item.text)
  }
  const hits: TranscriptSelection[] = []
  let index = 0
  for (let pos = text.indexOf(needle); pos >= 0; pos = text.indexOf(needle, pos + needle.length)) {
    while (offsets[index + 1] <= pos) index++
    const anchor = index
    while (offsets[index + 1] < pos + needle.length) index++
    if (hits.at(-1)?.anchor !== anchor || hits.at(-1)?.focus !== index) hits.push({ anchor, focus: index })
  }
  return hits
}

// Keep the programmatic reason stable across the UI, dry run and MP4 preview.
export const transcriptCutMessages = {
  invalid_range: 'El intervalo no es válido.',
  missing_sequence: 'La secuencia ya no existe.',
  locked_track: 'El corte movería o recortaría una pista bloqueada.',
  accepted_clip: 'El corte afectaría a un clip aceptado en Revisión.',
  unaligned_caption: 'Incluye el subtítulo completo. No hay tiempos de palabra fiables para dividirlo.',
  partial_word: 'El límite atraviesa otra palabra. Amplía la selección.',
  outside_media: 'El intervalo queda fuera del material de la secuencia.',
  incompatible_link: 'El corte desincronizaría clips vinculados.',
  empty_sequence: 'El corte dejaría la secuencia sin material.',
  invalid_result: 'El resultado contiene tiempos o datos no válidos.',
  revision_conflict: 'Cambió el montaje o hay una edición en curso. Vuelve a abrir la transcripción.'
}
export type TranscriptCutReason = keyof typeof transcriptCutMessages

export function transcriptCutIssue(doc: ProjectDocument, sequenceId: string | null, range: TimeRange): TranscriptCutReason | undefined {
  if (!valid(range) || range.end - range.start <= 0.0001) return 'invalid_range'
  if (sequenceId !== null && !doc.sequences?.some(s => s.id === sequenceId)) return 'missing_sequence'
  const links = new Map<string, TimedClip>()
  const affected = new Set<string>()
  let duration = 0
  let overlaps = false
  for (const track of doc.tracks) {
    for (const c of track.clips) {
      if ((c.sequenceId ?? null) !== sequenceId) continue
      const end = clipTimelineEnd(c)
      duration = Math.max(duration, end)
      if (end <= range.start) continue
      if (track.locked) return 'locked_track'
      if (c.origin?.accepted) return 'accepted_clip'
      if (c.linkId) affected.add(c.linkId)
      if (c.start >= range.end) continue
      overlaps = true
      if ('text' in c && (isCaption(c) || c.words?.length) && (c.start < range.start || c.end > range.end)) {
        if (!aligned(c, c.start)) return 'unaligned_caption'
        if (c.words.some(w => [range.start, range.end].some(t =>
          c.start + w.start < t - EPS && c.start + w.end > t + EPS))) {
          return 'partial_word'
        }
      }
    }
  }
  if (!overlaps || range.end > duration + EPS) return 'outside_media'
  for (const track of doc.tracks) {
    if (track.kind !== 'video' && track.kind !== 'audio') continue
    for (const c of track.clips) {
      if (!c.linkId || !affected.has(c.linkId)) continue
      const other = links.get(c.linkId)
      if ((c.sequenceId ?? null) !== sequenceId || (other && (Math.abs(c.start - other.start) > EPS ||
        Math.abs(clipTimelineEnd(c) - clipTimelineEnd(other)) > EPS))) {
        return 'incompatible_link'
      }
      links.set(c.linkId, c)
    }
  }
  const keep = [{ start: 0, end: range.start }, { start: range.end, end: duration }]
  if (!rangesKeepMaterial(doc, keep, sequenceId)) return 'empty_sequence'
}

// Partition before ripple so a caption's silent padding cannot produce an
// empty fragment with the original text, even at fractional word boundaries.
function partition(clip: TextClip, range: TimeRange): TextClip[] {
  const head = clip.words!.filter(w => clip.start + w.end <= range.start + EPS)
  const tail = clip.words!.filter(w => clip.start + w.start >= range.end - EPS)
  const fragments: TextClip[] = []
  const text = (words: SubtitleWord[]) => clean(words.map(w => w.text).join(' '))
  if (head.length) fragments.push({
    ...clip, end: range.start, words: head, text: text(head),
    motionPath: clip.motionPath && trimTextMotion(clip.motionPath, 0, range.start - clip.start)
  })
  if (tail.length) {
    const offset = range.end - clip.start
    fragments.push({
      ...clip, id: head.length ? genId('text') : clip.id, start: range.end, text: text(tail),
      motionPath: clip.motionPath && trimTextMotion(clip.motionPath, offset, clip.end - clip.start),
      words: tail.map(w => ({ ...w, start: Math.max(0, w.start - offset), end: w.end - offset }))
    })
  }
  return fragments
}

export function cutTranscriptRange(doc: ProjectDocument, sequenceId: string | null, range: TimeRange):
  { doc: ProjectDocument; reason?: undefined; error?: undefined } |
  { doc: ProjectDocument; reason: TranscriptCutReason; error: string } {
  const rejected = (reason: TranscriptCutReason) => ({ doc, reason, error: transcriptCutMessages[reason] })
  const reason = transcriptCutIssue(doc, sequenceId, range)
  if (reason) return rejected(reason)
  const tracks = doc.tracks.map(track => {
    if (track.kind !== 'text') return track
    const clips = track.clips.flatMap(c => {
      if ((c.sequenceId ?? null) !== sequenceId || !c.words?.length || c.end <= range.start || c.start >= range.end) return [c]
      if (c.start >= range.start && c.end <= range.end) return []
      return partition(c, range)
    })
    return { ...track, clips }
  })
  const next = removeTimeRanges({ ...doc, tracks }, [range], sequenceId)
  // In a text-only sequence, the only "kept" time may be silent padding.
  if (!next.tracks.some(t => t.kind !== 'effect' && t.clips.some(c => (c.sequenceId ?? null) === sequenceId))) {
    return rejected('empty_sequence')
  }
  if (projectDocumentIssue(next)) return rejected('invalid_result')
  return { doc: next }
}
