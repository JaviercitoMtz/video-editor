import type { ProjectDocument } from '../types/document'
import type { TimeRange } from '../document/ops'
import { isRecord } from '../document/validation'
import { InputError, invalidField, validationIssue } from '../document/validation-issue'
import { transcriptRange, transcriptUnits, type TranscriptCutReason } from '../subtitles/transcript-editing'

/** Both the proposed preview splice and the committed cut use the same bounds.
 * Unit indices refer to saved speech. A read-only Whisper pass returns absolute
 * times instead, so the user need not first add subtitles to the project. */
export function agentTranscriptRange(
  doc: ProjectDocument, sequence: string | null, selection: unknown, field = 'cutTranscript'
): TimeRange {
  if (!isRecord(selection)) throw invalidField(field, 'a transcript selection', selection)
  const { range, anchor, focus } = selection
  if (range !== undefined) {
    if (anchor !== undefined || focus !== undefined || !isRecord(range) ||
        typeof range.start !== 'number' || !Number.isFinite(range.start) || range.start < 0 ||
        typeof range.end !== 'number' || !Number.isFinite(range.end) || range.end <= range.start) {
      throw invalidField(field + '.range', 'an exclusive alternative to anchor/focus with finite seconds 0 <= start < end', range)
    }
    return { start: range.start, end: range.end }
  }
  const units = transcriptUnits(doc, sequence)
  for (const key of ['anchor', 'focus']) {
    const index = selection[key]
    if (key === 'focus' && index === undefined) continue
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= units.length) {
      throw invalidField(field + '.' + key, 'a zero-based unit index from GET /transcript', index)
    }
  }
  const selected = transcriptRange(units, anchor as number, (focus ?? anchor) as number)
  if (!selected) throw invalidField(field, 'an inclusive selection within GET /transcript units', selection)
  return selected
}

const cutExpectations: Record<TranscriptCutReason, string> = {
  invalid_range: 'a nonempty interval in timeline seconds',
  missing_sequence: 'a selection on an existing sequence',
  locked_track: 'a cut that leaves locked tracks unchanged',
  accepted_clip: 'a cut that leaves owner-accepted clips unchanged',
  unaligned_caption: 'a selection that includes each caption without word timings in full',
  partial_word: 'a selection whose boundaries do not cut through a timed word',
  outside_media: 'an interval within the material of the active sequence',
  incompatible_link: 'a cut that keeps linked video and audio synchronized',
  empty_sequence: 'a cut that leaves material in the sequence',
  invalid_result: 'a cut resulting in a valid project',
  revision_conflict: 'a selection from the current idle timeline'
}

export function blockedTranscriptCut(field: string, range: TimeRange, reason: TranscriptCutReason) {
  return new InputError({ ...validationIssue(field, cutExpectations[reason], range), reason })
}
