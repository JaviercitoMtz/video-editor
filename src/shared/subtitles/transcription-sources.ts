import type { ProjectDocument, TimedClip } from '../types/document'
import { clipTimelineEnd } from '../document/ops'
import { invalidField } from '../document/validation-issue'

/** Follow the program angle and its synchronized microphone. An explicit
 * source track or clip lets the owner isolate a recording for transcription. */
export function transcriptionSources(
  doc: ProjectDocument, sequenceId: string | null,
  clipId?: string, sourceTrackId?: string
): TimedClip[] {
  if (clipId !== undefined && (typeof clipId !== 'string' || !clipId.length)) {
    throw invalidField('transcribe.clipId', 'a video or audio clip ID', clipId)
  }
  if (sourceTrackId !== undefined && (typeof sourceTrackId !== 'string' || !sourceTrackId.length)) {
    throw invalidField('transcribe.sourceTrackId', 'a video or audio track ID', sourceTrackId)
  }
  const tracks = doc.tracks.filter(t => t.kind === 'video' || t.kind === 'audio')
  const inScope = (clip: TimedClip) => (clip.sequenceId ?? null) === sequenceId
  const selected = sourceTrackId !== undefined ? tracks.find(t => t.id === sourceTrackId)
    : clipId !== undefined ? tracks.find(t => t.clips.some(c => c.id === clipId && inScope(c)))
    : tracks.find(t => t.kind === 'video' && t.clips.some(inScope)) ??
      tracks.find(t => t.kind === 'audio' && t.clips.some(inScope))
  if (!selected && sourceTrackId !== undefined) {
    throw invalidField('transcribe.sourceTrackId', 'a video or audio track in the current project', sourceTrackId)
  }
  const clips: TimedClip[] = selected?.clips.filter(c => inScope(c) && (clipId === undefined || c.id === clipId)) ?? []
  if (!clips.length) {
    if (clipId !== undefined) throw invalidField('transcribe.clipId', sourceTrackId === undefined
      ? 'a video or audio clip ID in the active sequence'
      : 'a clip ID in the requested track and active sequence', clipId)
    throw invalidField('transcribe.sourceTrackId', 'a nonempty media track in the active sequence', sourceTrackId, 'No video clips or audio clips in this sequence')
  }
  clips.sort((a, b) => a.start - b.start)
  if (sourceTrackId !== undefined || clipId !== undefined) return clips

  const active = new Map<string, TimedClip>()
  const microphones = new Map<string, TimedClip>()
  for (const track of tracks) {
    for (const c of track.clips) {
      if (!inScope(c)) continue
      if (c.multicam?.active && track.kind === selected?.kind) active.set(c.multicam.segmentId, c)
      if (track.kind === 'audio' && c.linkId && c.multicam?.active !== false) microphones.set(c.linkId, c)
    }
  }
  return clips.flatMap(c => {
    const shot = c.multicam ? active.get(c.multicam.segmentId) : c
    if (!shot || shot.multicam?.groupId !== c.multicam?.groupId) return []
    const mic = shot.linkId && microphones.get(shot.linkId)
    if (mic && Math.abs(mic.start - shot.start) < 1e-6 && Math.abs(clipTimelineEnd(mic) - clipTimelineEnd(shot)) < 1e-6) {
      return [mic]
    }
    return [shot]
  })
}
