import { validBounds } from '@shared/document/censorship'
import { trackingPatch, trackingTarget, trackingWindow, type TrackingRequest } from '@shared/document/motion-tracking'
import { multicamSyncOffsets, multicamSyncSources, planMulticamGroup } from '@shared/document/multicam'
import { invalidField } from '@shared/document/validation-issue'
import type { ProjectDocument } from '@shared/types/document'
import { MAX_SYNC_CAMERAS } from '@shared/types/multicam-sync'
import { analyzeMotion } from '../services/motion-tracking'
import { SubjectSelectionError } from '../services/subject-tracker'
import { syncMulticam } from '../services/multicam-sync'
import type { AgentJobContext } from './jobs'

// These jobs only propose changes. Their results include a revision from the
// caller's snapshot so a later command can reject an obsolete proposal.
export async function trackMotionJob(
  doc: ProjectDocument, sequenceId: string | null, payload: Record<string, unknown>, context: AgentJobContext
) {
  if (typeof payload.clipId !== 'string') throw invalidField('trackMotion.clipId', 'a target clip ID', payload.clipId)
  if (!validBounds(payload.bounds)) throw invalidField('trackMotion.bounds', 'a normalized rectangle inside the program canvas', payload.bounds)
  const target = trackingTarget(doc, payload.clipId, sequenceId)
  if ('error' in target) throw invalidField('trackMotion.clipId', 'an editable text, region or upper video layer in this sequence', payload.clipId)
  for (const key of ['at', 'duration']) {
    if (payload[key] !== undefined && !Number.isFinite(payload[key])) throw invalidField('trackMotion.' + key, 'finite seconds', payload[key])
  }
  const request: TrackingRequest = {
    clipId: payload.clipId, at: payload.at as number | undefined, duration: payload.duration as number | undefined,
    bounds: payload.bounds, placement: payload.placement as TrackingRequest['placement']
  }
  const window = trackingWindow(target, request, doc.canvas.fps)
  if ('error' in window || window.last === window.first) throw invalidField('trackMotion.payload', 'a valid placement and at least two frames inside the clip, up to 60 seconds', payload)
  const result = await analyzeMotion(doc, sequenceId, request, {
    signal: context.signal, onProgress: fraction => context.report(fraction, 'Following subject')
  }).catch((error: unknown) => {
    context.signal.throwIfAborted()
    if (error instanceof SubjectSelectionError) {
      throw invalidField('trackMotion.bounds', 'a high-contrast detail at least 8 pixels wide and high at analysis scale', payload.bounds)
    }
    // File-system and decoder errors may contain private media paths.
    throw Object.assign(new Error('Could not sample the video below the target. Check visible media, LUTs and canvas limits (4K, 120 fps), or try a shorter interval.'), {
      code: 'motion_analysis_failed'
    })
  })
  const patch = result.points.length >= 2 ? trackingPatch(target, doc.canvas, result.points, request.placement) : null
  return { clipId: target.clip.id, kind: target.kind, ...result, patch }
}

export async function syncMulticamJob(
  doc: ProjectDocument, sequenceId: string | null, payload: Record<string, unknown>, context: AgentJobContext
) {
  const ids = payload.clipIds
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > MAX_SYNC_CAMERAS ||
      ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
    throw invalidField('syncMulticam.clipIds', 'two to nine distinct video clip IDs', ids)
  }
  const plan = planMulticamGroup(doc, ids, {}, sequenceId)
  if (!plan.cameras) throw invalidField('syncMulticam.clipIds', 'compatible clips on separate unlocked video tracks with a common interval', ids)
  const sources = multicamSyncSources(doc, plan.cameras)
  context.report(0.1, 'Comparing audio with camera 1')
  const result = await syncMulticam({ id: 'agent-sync', sources }, context.signal)
  context.signal.throwIfAborted()
  if ('error' in result) throw invalidField('syncMulticam.clipIds', 'cameras with enough distinct shared sound to align reliably', ids)
  const offsets = multicamSyncOffsets(plan.cameras, sources, result.matches, 0)
  const synced = planMulticamGroup(doc, ids, offsets, sequenceId)
  if (!synced.cameras) throw invalidField('syncMulticam.clipIds', 'a valid common interval after alignment', ids)
  const cameras = synced.cameras.map(({ angle, video }, index) => ({
    clipId: video.id, angle, offset: offsets[video.id], confidence: index === 0 ? 1 : result.matches[index - 1].confidence
  }))
  return { cameras, offsets, range: { start: synced.start, end: synced.end } }
}
