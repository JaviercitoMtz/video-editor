import {
  padFillerRanges, planDuckMusicUnderSpeech, planRemoveFillerWords,
  type FillerReviewCandidate, type TranscriptWord
} from '@shared/agent/macros'
import { clipTimelineEnd, mergeTimeRanges, projectDuration, type TimeRange } from '@shared/document/ops'
import { transcriptUnits } from '@shared/subtitles/transcript-editing'
import type { AudioClip, ProjectDocument, ScalarKeyframe } from '@shared/types/document'

function overlapsRange(a: TimeRange, b: TimeRange): boolean {
  return a.start < b.end - 1e-4 && a.end > b.start + 1e-4
}

function uncoveredSpeech(speech: TimeRange[], words: TranscriptWord[]): TimeRange[] {
  const covered = mergeTimeRanges(words)
  const extra: TimeRange[] = []
  for (const range of mergeTimeRanges(speech)) {
    let cursor = range.start
    for (const span of covered) {
      if (span.end <= cursor + 1e-6) continue
      if (span.start >= range.end - 1e-6) break
      if (span.start > cursor + 1e-6) extra.push({ start: cursor, end: Math.min(range.end, span.start) })
      cursor = Math.max(cursor, span.end)
    }
    if (cursor < range.end - 1e-6) extra.push({ start: cursor, end: range.end })
  }
  return extra
}

/** Use the same alignment, trimming, speed and linked-pair rules as the transcript editor. */
export function collectSpeech(doc: ProjectDocument, sequenceId: string | null, excludeTrack?: string) {
  const visible = doc.tracks.filter(t => !t.hidden && t.id !== excludeTrack)
  const captions = transcriptUnits({ ...doc, tracks: visible.filter(t => t.kind === 'text') }, sequenceId)
  const captionWords = captions.filter(c => c.precision === 'word')
  const hasSegmentCaptions = captions.some(c => c.precision !== 'word')
  // Segment-only captions (alone or mixed with word-timed captions) must not mask
  // word timings from the source transcript.
  const sources = !captionWords.length || hasSegmentCaptions ? transcriptUnits({
    ...doc, tracks: visible.filter(t => (t.kind === 'audio' || t.kind === 'video') && !t.muted)
  }, sequenceId) : []
  const sourceWords = sources.filter(u => u.precision === 'word')
  const words = captionWords.length
    ? [
        ...captionWords,
        ...sourceWords.filter(source => !captionWords.some(caption => overlapsRange(source, caption)))
      ].sort((left, right) => left.start - right.start || left.end - right.end)
    : sourceWords
  const speech = mergeTimeRanges(captions.length ? captions : sources)
  return { words, speech }
}

export interface Filler extends TranscriptWord {
  wordIndex: number
  review: boolean
  selected: boolean
}

export function findFillers(doc: ProjectDocument, words: TranscriptWord[]): Filler[] {
  const { metadata } = planRemoveFillerWords(doc, words)
  // The macro merges adjacent ranges. Keep the individual occurrences for review.
  const matched = new Set(metadata?.matchedWords as string[])
  const review = new Set((metadata?.reviewCandidates as FillerReviewCandidate[]).map(w => w.text))
  const safe: Filler[] = [], contextual: Filler[] = []
  words.forEach((word, wordIndex) => {
    if (matched.has(word.text)) safe.push({ ...word, wordIndex, review: false, selected: true })
    else if (review.has(word.text)) contextual.push({ ...word, wordIndex, review: true, selected: false })
  })
  return [...safe, ...contextual]
}

export function fillerCuts(
  doc: ProjectDocument,
  items: Filler[],
  padMs: number,
  words: TranscriptWord[],
  speech?: TimeRange[]
): TimeRange[] {
  const selected = new Set(items.filter(item => item.selected).map(item => item.wordIndex))
  const extraProtected = speech?.length ? uncoveredSpeech(speech, words) : []
  return padFillerRanges(words, selected, projectDuration(doc), Math.max(0, padMs / 1000), extraProtected)
}

export function blockedCut(doc: ProjectDocument, sequenceId: string | null, ranges: TimeRange[]) {
  if (!ranges.length) return
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      if ((clip.sequenceId ?? null) !== sequenceId || clipTimelineEnd(clip) <= ranges[0].start) continue
      if (track.locked) return 'El corte movería una pista bloqueada.'
      if (clip.origin?.accepted) return 'El corte afectaría a un clip aceptado.'
    }
  }
}

export function audibleClips(doc: ProjectDocument, sequenceId: string | null, trackId: string) {
  const track = doc.tracks.find(t => t.id === trackId)
  if (track?.kind !== 'audio' || track.hidden || track.muted || track.gain === 0) return []
  return track.clips.filter(c => (c.sequenceId ?? null) === sequenceId && !c.muted && c.multicam?.active !== false)
}

export interface DuckUpdate {
  clip: AudioClip
  dips: number
  volumeKeyframes: ScalarKeyframe[]
}

export function previewDucking(
  doc: ProjectDocument, sequenceId: string | null, musicId: string, speech: TimeRange[],
  { duckVolume, fadeDuration, pad }: { duckVolume: number; fadeDuration: number; pad: number }
): DuckUpdate[] {
  const track = doc.tracks.find(t => t.id === musicId)
  if (track?.locked || !speech.length) return []
  // Join pauses shorter than a pair of ramps to avoid pumping between words.
  const spans: TimeRange[] = []
  for (const range of mergeTimeRanges(speech.map(r => ({ start: r.start - pad, end: r.end + pad })))) {
    const last = spans.at(-1)
    if (last && range.start - last.end < fadeDuration * 2) last.end = range.end
    else spans.push(range)
  }
  const music = new Map<string, AudioClip>()
  for (const clip of audibleClips(doc, sequenceId, musicId)) {
    if (!clip.origin?.accepted && clip.volume > 0 &&
      spans.some(r => r.start < clipTimelineEnd(clip) && r.end > clip.start)) music.set(clip.id, clip)
  }
  const plan = planDuckMusicUnderSpeech(doc, spans, {
    musicClipIds: [...music.keys()], amount: duckVolume / 100, attack: fadeDuration, release: fadeDuration
  })
  const updates: DuckUpdate[] = []
  for (const cmd of plan.commands) {
    if (cmd.op !== 'update' || !('volumeKeyframes' in cmd.patch)) continue
    const clip = music.get(cmd.clipId)
    const points = cmd.patch.volumeKeyframes
    if (!clip || !points) continue
    const previous = clip.volumeKeyframes
    if (previous?.length === points.length && points.every((p, i) =>
      p.t === previous[i].t && p.value === previous[i].value)) continue
    const dips = points.filter((p, i) => p.value < clip.volume && (!i || points[i - 1].value === clip.volume)).length
    if (dips) updates.push({ clip, dips, volumeKeyframes: points })
  }
  return updates
}
