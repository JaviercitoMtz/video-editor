// Local HTTP automation API so AI agents (Claude Code, Codex, scripts) can
// drive the editor: read the timeline, run edit commands, import media,
// detect/remove silences, and export — all against the live window.
// Bound to 127.0.0.1 only. Documented for agents in AGENTS.md.

import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import { extname, isAbsolute, join } from 'path'
import { createHash } from 'crypto'
import { isDeepStrictEqual } from 'node:util'
import { app, BrowserWindow, ipcMain } from 'electron'
import { allowDocumentPaths, isProjectDocument, readProjectFile, writeProjectFile } from '../ipc'
import { probe, detectSilences, ensureWhooshSfx } from '../services/media'
import { readReelFolder } from '../services/reel-import'
import { isReelRegeneration, regenerateReel } from '@shared/reel/regenerate'
import { allowPath, isPathAllowed } from '../media-access'
import { runExport, validatedExportRange } from '../ffmpeg/runner'
import type { ExportSettings } from '../ffmpeg/compile'
import {
  clipSpeed,
  clipTimelineEnd,
  collapsedSeams,
  projectDuration,
  projectSequenceView,
  rangesKeepMaterial,
  removeTimeRanges,
  type TimeRange
} from '@shared/document/ops'
import type { ProjectDocument, VideoClip, AudioClip, DocumentTarget } from '@shared/types/document'
import { sameDocumentTarget } from '@shared/document/document-target'
import { COMMAND_CATALOG, MAX_COMMANDS, PREVIEW_CAPTURE, captureRequest, type CapturedPng } from '@shared/agent/commands'
import { serializeSubtitles, subtitleClips, SubtitleFileError } from '@shared/subtitles/files'
import { cutTranscriptRange, transcriptUnits } from '@shared/subtitles/transcript-editing'
import { agentTranscriptRange, blockedTranscriptCut } from '@shared/agent/transcript'
import { whisperModel } from '@shared/subtitles/whisper-models'
import { syncMulticamJob, trackMotionJob } from './edit-analysis'
import { isRecord, projectDocumentIssue } from '@shared/document/validation'
import { InputError, invalidField } from '@shared/document/validation-issue'
import { AgentJobManager, type AgentJobContext } from './jobs'
import { AgentArtifactStore } from './artifacts'
import { analyzeMedia, type MediaAnalysisRequest } from '../services/media-analysis'
import { verifyRenderedMedia } from '../services/render-verification'
import {
  planCaptionSpeech,
  planCreateHook,
  planDuckMusicUnderSpeech,
  planMakeHighlightCut,
  planReframeVertical,
  planRemoveDeadAir,
  planRemoveFillerWords,
  planEditVariants,
  verifyDocument
} from '@shared/agent'
import type { EditPlan, EditVariantId, EditPlannerOptions, MomentCandidate } from '@shared/agent'
import {
  classifyTranscriptSegments,
  detectSpeechRanges,
  scoreContentMoments,
  selectHighlightWindows,
  mapSourcePointToTimeline,
  mapSourceRangeToTimeline,
  type AudioFeatureBucket,
  type WhisperTranscriptSegment,
  type VisualEvent
} from '@shared/agent'

const PORT = Number(process.env.VIDEO_EDITOR_AGENT_PORT) || 7899
const jobs = new AgentJobManager(100)
app.on('before-quit', () => { for (const job of jobs.list()) if (job.state === 'queued' || job.state === 'running') jobs.cancel(job.id) })
let artifactStore: AgentArtifactStore | null = null

function artifacts(): AgentArtifactStore {
  artifactStore ??= new AgentArtifactStore(join(app.getPath('userData'), 'agent-artifacts'))
  return artifactStore
}

interface Checkpoint {
  id: string
  name: string
  createdAt: number
  revision: string
  doc: ProjectDocument
}

interface IdempotentResult {
  requestHash: string
  target: EditorState['target']
  result: object
}

const checkpoints = new Map<string, Checkpoint>()
const idempotentResults = new Map<string, IdempotentResult>()
const eventClients = new Set<ServerResponse>()
let checkpointSequence = 0
let commandQueue: Promise<void> = Promise.resolve()

function enqueueCommand<T>(work: () => Promise<T>): Promise<T> {
  const result = commandQueue.then(work, work)
  commandQueue = result.then(() => undefined, () => undefined)
  return result
}

class AgentApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message)
    this.name = 'AgentApiError'
  }
}

function revisionConflict(endpoint: string, expected: unknown, current: string, ui = false): AgentApiError {
  const issue = invalidField(`${endpoint}.expectedRevision`, `the current document revision (${current})`, expected)
  return new AgentApiError(409, 'revision_conflict', ui ? 'Document revision changed' : issue.message, {
    expectedRevision: issue.issue.received,
    currentRevision: current,
    ...issue.issue
  })
}

function revisionOf(doc: ProjectDocument): string {
  return createHash('sha256').update(JSON.stringify(doc)).digest('hex').slice(0, 20)
}

function clipMap(doc: ProjectDocument): Map<string, { start: number; end: number; trackId: string; content: string }> {
  const out = new Map<string, { start: number; end: number; trackId: string; content: string }>()
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      out.set(clip.id, { start: clip.start, end: clipTimelineEnd(clip), trackId: track.id, content: JSON.stringify(clip) })
    }
  }
  return out
}

function documentDiff(before: ProjectDocument, after: ProjectDocument): Record<string, unknown> {
  const trackStates = (doc: ProjectDocument) => doc.tracks.map(({ clips: _clips, ...state }) => state)
  const a = clipMap(before)
  const b = clipMap(after)
  const added = [...b.keys()].filter((id) => !a.has(id))
  const removed = [...a.keys()].filter((id) => !b.has(id))
  const changed = [...b.keys()].filter((id) => {
    const previous = a.get(id)
    const next = b.get(id)
    return previous && next && (
      previous.content !== next.content || previous.trackId !== next.trackId
    )
  })
  const beforeDuration = Math.max(0, ...[...a.values()].map((clip) => clip.end))
  const afterDuration = Math.max(0, ...[...b.values()].map((clip) => clip.end))
  return {
    revisionBefore: revisionOf(before),
    revisionAfter: revisionOf(after),
    durationBefore: beforeDuration,
    durationAfter: afterDuration,
    durationDelta: afterDuration - beforeDuration,
    clipsAdded: added,
    clipsRemoved: removed,
    clipsChanged: changed,
    markersChanged: JSON.stringify(before.markers ?? []) !== JSON.stringify(after.markers ?? []),
    trackStatesChanged: JSON.stringify(trackStates(before)) !== JSON.stringify(trackStates(after)),
    canvasChanged: JSON.stringify(before.canvas) !== JSON.stringify(after.canvas),
    projectNameChanged: before.name !== after.name,
    assetsChanged: after.assets.filter(asset => { const previous = before.assets.find(a => a.id === asset.id); return previous && JSON.stringify(previous) !== JSON.stringify(asset) }).map(asset => asset.id),
    assetsAdded: after.assets.filter((asset) => !before.assets.some((item) => item.id === asset.id)).map((asset) => asset.id),
    assetsRemoved: before.assets.filter((asset) => !after.assets.some((item) => item.id === asset.id)).map((asset) => asset.id)
  }
}

// These plans synthesize replaceDoc internally. Check track locks here before
// a replacement can bypass the store's normal per-clip guards.
function assertPlanRespectsLocks(before: ProjectDocument, after: ProjectDocument, ui = false): void {
  for (const track of before.tracks) {
    if (!track.locked) continue
    const next = after.tracks.find(t => t.id === track.id)
    if (isDeepStrictEqual(track, next)) continue
    const issue = invalidField('plan.trackId', 'an unlocked track for changes to a generated edit', track.id)
    throw new AgentApiError(409, 'locked_track', ui
      ? 'La propuesta modificaría una pista bloqueada. El montaje sigue intacto.'
      : issue.message, { ...issue.issue, trackId: track.id })
  }
}

function emptyEditPlan(field: string, ui = false): AgentApiError {
  const issue = invalidField(field, 'a selection that keeps at least one usable clip', [])
  return new AgentApiError(400, 'empty_edit_plan', ui
    ? 'La propuesta no conserva material. Genera otra propuesta antes de editar.'
    : issue.message, issue.issue)
}

function checkSequence(path: string, expected: unknown, current: string | null, ui = false): void {
  if (expected === undefined || expected === current) return
  const field = path + '.expectedSequenceId'
  if (expected !== null && typeof expected !== 'string') {
    throw invalidField(field, 'a sequence ID string or null for the main timeline', expected)
  }
  const issue = invalidField(field, 'the active sequence ID from GET /doc', expected)
  throw new AgentApiError(409, 'revision_conflict', ui
    ? 'Cambió la secuencia. Vuelve a la secuencia original o prepara otra propuesta.'
    : issue.message, { expectedSequenceId: expected, currentSequenceId: current, ...issue.issue })
}

function globalCanvasError(ui = false): AgentApiError {
  return new AgentApiError(409, 'sequence_scope', ui
    ? 'El formato de imagen afecta a todo el proyecto. Cámbialo desde la línea de tiempo principal.'
    : 'Reframing changes the project canvas. Return to the main timeline or apply the variant with reframe: false.')
}

function planMacro(
  name: string,
  project: ProjectDocument,
  input: Record<string, unknown>,
  options: Record<string, unknown>,
  sequenceId: string | null
) {
  const doc = projectSequenceView(project, sequenceId)
  function intervals(key: string, textRequired = false): TimeRange[] {
    const entries = input[key] ?? []
    const field = 'macros.input.' + key
    if (!Array.isArray(entries)) throw invalidField(field, 'an array of intervals', entries)
    entries.forEach((entry, i) => {
      if (!isRecord(entry) || !Number.isFinite(entry.start) || !Number.isFinite(entry.end)) {
        throw invalidField(`${field}[${i}]`, 'an interval with finite start and end times', entry)
      }
      if (textRequired && typeof entry.text !== 'string') throw invalidField(`${field}[${i}].text`, 'a string', entry.text)
    })
    return entries
  }
  switch (name) {
    case 'removeDeadAir':
      return planRemoveDeadAir(doc, intervals('silences'), options)
    case 'removeFillerWords':
      return planRemoveFillerWords(doc, intervals('words', true) as Parameters<typeof planRemoveFillerWords>[1], options)
    case 'makeHighlightCut':
      return planMakeHighlightCut(doc, intervals('highlights'), options)
    case 'createHook': {
      const range = input.range ?? input.hook
      if (!isRecord(range) || typeof range.start !== 'number' || !Number.isFinite(range.start) ||
          typeof range.end !== 'number' || !Number.isFinite(range.end) || range.end <= range.start) {
        throw invalidField('macros.input.range', 'an interval with finite start and end times and end > start', range)
      }
      return planCreateHook(project, { start: range.start, end: range.end }, options, sequenceId)
    }
    case 'duckMusicUnderSpeech':
      return planDuckMusicUnderSpeech(doc, intervals('speechRanges'), options)
    case 'reframeVertical':
      if (sequenceId) throw globalCanvasError()
      return planReframeVertical(doc, options)
    case 'captionSpeech':
      return planCaptionSpeech(doc, intervals('segments', true) as Parameters<typeof planCaptionSpeech>[1], options)
    default:
      throw invalidField('macros.name', 'one of removeDeadAir, removeFillerWords, makeHighlightCut, createHook, duckMusicUnderSpeech, reframeVertical, captionSpeech', name)
  }
}

function remapTimeAfterCuts(time: number, ranges: TimeRange[]): number {
  let removed = 0
  for (const range of [...ranges].sort((left, right) => left.start - right.start)) {
    if (time >= range.end) removed += range.end - range.start
    else if (time > range.start) removed += time - range.start
  }
  return Math.max(0, time - removed)
}

function materializeEditVariant(
  doc: ProjectDocument,
  plan: EditPlan,
  variantId: EditVariantId,
  options: { includeHook?: boolean; reframe?: boolean },
  ui = false
): { doc: ProjectDocument; decisions: Record<string, unknown> } {
  const variant = plan.variants.find((item) => item.id === variantId)
  if (!variant) throw new Error(`Unknown edit variant: ${variantId}`)
  // Older persisted artifacts could contain full-length deletions when
  // nothing matched. Do not apply their complementary cuts or reframe.
  const scope = plan.sequenceId ?? undefined
  if (!Array.isArray(variant.keptRanges) || !rangesKeepMaterial(doc, variant.keptRanges, scope)) {
    throw emptyEditPlan('variant.keptRanges', ui)
  }
  let next = variant.removeRanges.length ? removeTimeRanges(doc, variant.removeRanges, scope) : structuredClone(doc)
  const beforeView = projectSequenceView(doc, scope)
  const afterView = projectSequenceView(next, scope)
  const media = (project: ProjectDocument) => project.tracks.some(t => (t.kind === 'video' || t.kind === 'audio') && t.clips.length)
  if (media(beforeView) ? !media(afterView) : !afterView.tracks.some(t => t.kind === 'text' && t.clips.length)) {
    throw emptyEditPlan('variant.keptRanges', ui)
  }
  let hook: TimeRange | null = null
  if (options.includeHook === true && variant.hookRange) {
    hook = {
      start: remapTimeAfterCuts(variant.hookRange.start, variant.removeRanges),
      end: remapTimeAfterCuts(variant.hookRange.end, variant.removeRanges)
    }
    if (hook.end > hook.start + 1e-6) {
      const hookPlan = planCreateHook(next, hook, {}, plan.sequenceId)
      const replacement = hookPlan.commands.find((command) => command.op === 'replaceDoc')
      if (replacement?.op === 'replaceDoc') next = replacement.doc
    }
  }
  const shouldReframe = options.reframe !== false && plan.aspectRatio === '9:16'
  if (shouldReframe) {
    if (scope) throw globalCanvasError(ui)
    const reframe = planReframeVertical(next, { width: 1080, height: 1920 })
    const replacement = reframe.commands.find((command) => command.op === 'replaceDoc')
    if (replacement?.op === 'replaceDoc') next = replacement.doc
  }
  assertPlanRespectsLocks(doc, next, ui)
  return {
    doc: next,
    decisions: {
      variantId,
      keptRanges: variant.keptRanges,
      removeRanges: variant.removeRanges,
      hookRangeBeforeCuts: variant.hookRange,
      hookRangeAfterCuts: hook,
      reframed: shouldReframe,
      rationale: variant.rationale,
      confidence: variant.confidence,
      pacing: variant.pacing,
      warnings: variant.warnings
    }
  }
}

function primaryVideoAsset(doc: ProjectDocument, requestedId: unknown, ui: boolean) {
  if (typeof requestedId === 'string') {
    const requested = doc.assets.find((asset) => asset.id === requestedId)
    if (requested?.type !== 'video') {
      throw ui ? new Error('contentWorkflow assetId must reference a video asset in the current project') :
        invalidField('contentWorkflow.assetId', 'a video asset ID in the current project', requestedId)
    }
    return requested
  }
  const used = new Set(
    doc.tracks
      .filter((track) => track.kind === 'video')
      .flatMap((track) => track.clips.filter(clip => clip.freezeFrame === undefined).map(clip => clip.assetId))
  )
  const asset = doc.assets
    .filter((item) => item.type !== 'color')
    .filter((item) => item.type === 'video' && used.has(item.id))
    .sort((left, right) => right.duration - left.duration || left.id.localeCompare(right.id))[0]
  if (!asset) {
    throw ui ? new Error('contentWorkflow needs at least one video clip') :
      invalidField('contentWorkflow.assetId', 'a video asset ID when the timeline has no default video clip', requestedId)
  }
  return asset
}

function mappedAnalysisSignals(
  doc: ProjectDocument,
  assetId: string,
  analysis: Awaited<ReturnType<typeof analyzeMedia>>
): { audioBuckets: AudioFeatureBucket[]; scenes: Array<{ time: number; score: number }> } {
  const audioBuckets = (analysis.audio?.buckets ?? []).flatMap((bucket) =>
    mapSourceRangeToTimeline(doc, assetId, bucket).map((mapping) => ({
      ...mapping.timeline,
      peak: bucket.peak,
      rms: bucket.rms
    }))
  ).sort((left, right) => left.start - right.start || left.end - right.end)
  const scenes = (analysis.scenes ?? []).flatMap((scene) =>
    mapSourcePointToTimeline(doc, assetId, scene.time).map((mapping) => ({
      time: mapping.timelineTime,
      score: scene.score
    }))
  ).sort((left, right) => left.time - right.time)
  return { audioBuckets, scenes }
}

function sequenceInfo(doc: ProjectDocument, activeSequenceId: string | null, duration: number) {
  return {
    activeSequenceId,
    sequenceDuration: activeSequenceId ? projectDuration(projectSequenceView(doc, activeSequenceId)) : duration
  }
}

function stateWithRevision({ target, ...state }: EditorState) {
  return { ...state, revision: revisionOf(state.doc), ...sequenceInfo(state.doc, target.sequenceId, state.duration) }
}

function emitEvent(event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const client of eventClients) {
    try {
      client.write(payload)
    } catch {
      eventClients.delete(client)
    }
  }
}

jobs.subscribe((job) => {
  const { result: _result, ...summary } = job
  emitEvent('job', summary)
})

// ---- main <-> renderer command channel -------------------------------------

interface PendingCall {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
  webContentsId: number
  cleanup?: () => void
  onProgress?: (message: string) => void
}
const pending = new Map<string, PendingCall>()
let seq = 0

function callRenderer<T = unknown>(
  action: string,
  payload?: unknown,
  timeoutMs = 30000,
  signal?: AbortSignal,
  onProgress?: (message: string) => void
): Promise<T> {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) return Promise.reject(new Error('No editor window open'))
  if (signal?.aborted) return Promise.reject(new DOMException('Cancelled', 'AbortError'))
  const id = `agent_${++seq}`
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const current = pending.get(id)
      current?.cleanup?.()
      pending.delete(id)
      reject(new Error('Editor did not respond (renderer timeout)'))
    }, timeoutMs)
    const abort = (): void => {
      const current = pending.get(id)
      if (!current) return
      clearTimeout(current.timer)
      current.cleanup?.()
      pending.delete(id)
      win.webContents.send('agent:request', {
        id: `agent_cancel_${++seq}`,
        action: 'cancelRequest',
        payload: id
      })
      reject(new DOMException('Cancelled', 'AbortError'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    pending.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
      timer,
      webContentsId: win.webContents.id,
      cleanup: signal ? () => signal.removeEventListener('abort', abort) : undefined,
      onProgress
    })
    win.webContents.send('agent:request', { id, action, payload })
  })
}

interface EditorState {
  doc: ProjectDocument
  playhead: number
  selectedClipId: string | null
  duration: number
  dirty: boolean
  commandResults?: unknown[]
  recoveryId?: string
  target: DocumentTarget & { rendererSession: string }
}

const getState = (): Promise<EditorState> => callRenderer<EditorState>('getDoc')

async function jobSnapshot(type: string, payload: Record<string, unknown>, ui: boolean): Promise<EditorState | undefined> {
  if (!['trackMotion', 'syncMulticam', 'transcribe', 'removeSilences', 'autoSubtitles', 'renderPreview'].includes(type)) return
  return checkedSnapshot(type, payload, ui)
}

async function checkedSnapshot(type: string, payload: Record<string, unknown>, ui: boolean): Promise<EditorState> {
  const state = await getState()
  checkSequence(type, payload.expectedSequenceId, state.target.sequenceId, ui)
  if (payload.expectedRevision !== undefined) {
    const current = revisionOf(state.doc)
    if (payload.expectedRevision !== current) throw revisionConflict(type, payload.expectedRevision, current, ui)
  }
  return state
}

// Resolve the view before accepting a queued export. A later sequence change
// must not change what the worker renders.
async function prepareExport(
  payload: Record<string, unknown>,
  field: string,
  ui: boolean,
  deferPathCheck = false
) {
  const path = payload.path
  const checkPath = (): string => {
    if (!deferPathCheck) {
      if (typeof path !== 'string' || !isAbsolute(path)) {
        throw invalidField(`${field}.path`, 'an absolute file path', path)
      }
      if (extname(path).toLowerCase() !== '.mp4') {
        throw invalidField(`${field}.path`, 'an absolute .mp4 file path', path)
      }
      return path
    }
    if (typeof path !== 'string' || !isAbsolute(path) || extname(path).toLowerCase() !== '.mp4') {
      throw invalidField(`${field}.path`, 'an absolute .mp4 file path', path)
    }
    return path
  }
  if (!deferPathCheck) checkPath()
  const range = validatedExportRange(payload.range, `${field}.range`)
  const scope = payload.scope === undefined ? (payload.sequenceId === undefined ? 'active' : 'sequence') : payload.scope
  if (scope !== 'active' && scope !== 'main' && scope !== 'sequence') {
    throw invalidField(`${field}.scope`, 'active, main or sequence', scope)
  }
  if (scope !== 'sequence' && payload.sequenceId !== undefined) {
    throw invalidField(`${field}.sequenceId`, 'absent unless scope is sequence', payload.sequenceId)
  }
  const state = await checkedSnapshot(field, payload, ui)
  const sequenceId = scope === 'main' ? null : scope === 'active' ? state.target.sequenceId : payload.sequenceId
  if ((scope === 'sequence' || sequenceId !== null) && (typeof sequenceId !== 'string' || !sequenceId ||
      !state.doc.sequences?.some(sequence => sequence.id === sequenceId))) {
    throw invalidField(`${field}.sequenceId`, 'an existing sequence ID', sequenceId)
  }
  const doc = projectSequenceView(state.doc, sequenceId)
  const duration = projectDuration(doc)
  if (range && (range.start >= duration || range.end > duration + 1e-6)) {
    throw invalidField(`${field}.range.end`, `at most the selected timeline duration (${duration} seconds)`, range.end)
  }
  const settings = payload.settings as ExportSettings | undefined
  return async (context?: AgentJobContext) => {
    const outPath = checkPath()
    await exportForAgent(
      doc, outPath,
      (fraction, update) => context?.report(fraction, update?.detail ?? `Exporting ${Math.round(fraction * 100)}%`),
      context?.signal, context ? { masterLimiter: true, ...settings } : settings, range
    )
    allowPath(outPath)
    return { ok: true, path: outPath }
  }
}

async function exportForAgent(...args: Parameters<typeof runExport>): Promise<void> {
  try {
    await runExport(...args)
  } catch (error) {
    if (error instanceof InputError) throw new InputError(error.issue)
    throw error
  }
}
const apply = (
  commands: unknown[],
  options: { expectedTarget?: DocumentTarget; force?: boolean; origin?: unknown; keepSequence?: boolean } = {}
): Promise<EditorState> => callRenderer<EditorState>('apply', { commands, ...options })

// ---- silence removal --------------------------------------------------------

type TimedClip = VideoClip | AudioClip

function timedClips(doc: ProjectDocument): Array<{ clip: TimedClip; kind: string }> {
  const out: Array<{ clip: TimedClip; kind: string }> = []
  for (const t of doc.tracks) {
    if (t.kind === 'video' || t.kind === 'audio') {
      for (const c of t.clips) out.push({ clip: c as TimedClip, kind: t.kind })
    }
  }
  return out
}

// Pick the clip whose audio drives the edit: explicit id, else the longest
// audio-bearing clip on the timeline (the "main" recording).
function pickAudioClip(doc: ProjectDocument, endpoint: string, clipId?: string, sequenceId?: string | null): TimedClip {
  const all = timedClips(doc).filter(({ clip }) =>
    (sequenceId === undefined || (clip.sequenceId ?? null) === sequenceId) &&
    (clip as VideoClip).freezeFrame === undefined && doc.assets.some(asset =>
      asset.id === clip.assetId && (asset.type === 'video' || asset.type === 'audio')))
  if (clipId) {
    const hit = all.find((e) => e.clip.id === clipId)
    if (!hit) throw invalidField(`${endpoint}.clipId`, 'an existing, non-frozen video or audio clip ID', clipId)
    return hit.clip
  }
  const candidates = all.filter(({ clip, kind }) => {
    const asset = doc.assets.find((a) => a.id === clip.assetId)
    if (!asset) return false
    if (kind === 'audio') return true
    return asset.hasAudio && !(clip as VideoClip).muted
  })
  if (candidates.length === 0) {
    // Detached-audio projects mute the video clip; fall back to audio clips
    // already covered above, then to any video clip with audio at all.
    const anyAudio = all.filter(({ clip }) => {
      const asset = doc.assets.find((a) => a.id === clip.assetId)
      return asset?.hasAudio || asset?.type === 'audio'
    })
    if (anyAudio.length === 0) throw invalidField(`${endpoint}.clipId`, 'an audio-bearing clip ID when the timeline has no default audio source', clipId)
    anyAudio.sort((a, b) => clipTimelineEnd(b.clip) - b.clip.start - (clipTimelineEnd(a.clip) - a.clip.start))
    return anyAudio[0].clip
  }
  candidates.sort(
    (a, b) => clipTimelineEnd(b.clip) - b.clip.start - (clipTimelineEnd(a.clip) - a.clip.start)
  )
  return candidates[0].clip
}

async function removeSilences(body: {
  clipId?: string
  noiseDb?: number
  minDuration?: number
  pad?: number
  // Seam dressing: dissolve transition seconds (true = 0.25) and/or a cut
  // SFX (true = built-in whoosh, string = path to your own sample).
  transition?: number | boolean
  sound?: string | boolean
  soundVolume?: number
}, dispatched?: EditorState, context?: AgentJobContext): Promise<unknown> {
  const signal = context?.signal
  const state = dispatched ?? await getState()
  signal?.throwIfAborted()
  const doc = state.doc
  const clip = pickAudioClip(doc, 'removeSilences', body.clipId, state.target.sequenceId)
  const asset = doc.assets.find((a) => a.id === clip.assetId)
  if (!asset) throw invalidField('clip.assetId', 'an existing asset ID', clip.assetId)

  const noiseDb = body.noiseDb ?? -35
  const minDuration = body.minDuration ?? 0.5
  const pad = body.pad ?? 0.1
  if (!Number.isFinite(noiseDb)) throw invalidField('removeSilences.noiseDb', 'a finite number in dB', noiseDb)
  if (!Number.isFinite(minDuration) || minDuration <= 0) {
    throw invalidField('removeSilences.minDuration', 'a finite number > 0 seconds', minDuration)
  }
  if (!Number.isFinite(pad) || pad < 0) throw invalidField('removeSilences.pad', 'a finite number >= 0 seconds', pad)
  if (asset.type === 'color') throw invalidField('clip.assetId', 'an asset with source audio', clip.assetId)
  const silences = await detectSilences(asset.path, {
    from: clip.inPoint,
    to: clip.outPoint,
    noiseDb,
    minDuration,
    signal
  })

  // Source-time silences -> timeline ranges, padded so speech edges survive.
  const speed = clipSpeed(clip)
  const ranges: TimeRange[] = []
  for (const s of silences) {
    const start = clip.start + (s.start - clip.inPoint) / speed + pad
    const end = clip.start + (s.end - clip.inPoint) / speed - pad
    if (end - start > 0.05) ranges.push({ start, end })
  }

  const transition = typeof body.transition === 'number' ? body.transition : body.transition ? 0.25 : undefined
  if (transition !== undefined && (!Number.isFinite(transition) || transition < 0)) {
    throw invalidField('removeSilences.transition', 'a finite number >= 0 seconds or a boolean', body.transition)
  }
  const volume = body.soundVolume ?? 0.4
  if (!Number.isFinite(volume) || volume < 0) throw invalidField('removeSilences.soundVolume', 'a finite number >= 0', volume)
  let sfx: { asset: Awaited<ReturnType<typeof probe>>; volume: number } | undefined
  if (body.sound && collapsedSeams(ranges).some(seam => seam > 0.01)) {
    const sfxPath = typeof body.sound === 'string' ? body.sound : await ensureWhooshSfx()
    signal?.throwIfAborted()
    allowPath(sfxPath)
    sfx = { asset: await probe(sfxPath), volume }
  }
  const result = await enqueueCommand(() => {
    context?.beginCommit()
    return callRenderer<{ seams: number[]; durationAfter: number }>(
      'removeSilenceEdits', { expectedTarget: state.target, ranges, transition, sfx }
    )
  })
  if (ranges.length === 0) {
    return { removed: [], message: 'No silences found with these thresholds', duration: state.duration }
  }

  return { removed: ranges, durationBefore: state.duration, ...result }
}


// Spanish names of the media-analysis stages, for the progress the owner reads
// in «Proponer edición con IA». Stage identifiers stay as they are.
const ANALYSIS_STAGE_NAMES: Record<string, string> = {
  metadata: 'datos del archivo',
  scenes: 'escenas',
  audio: 'audio',
  thumbnails: 'miniaturas',
  contactSheet: 'hoja de contactos',
  cache: 'caché'
}
async function runAgentJob(
  type: string,
  payload: Record<string, unknown>,
  context: AgentJobContext,
  dispatched?: EditorState,
  ui = false
): Promise<unknown> {
  context.report(0.02, 'Empezando')
  const reportModelProgress = (message: string): void => {
    const percent = /(\d{1,3})%/.exec(message)
    const fraction = percent ? Math.max(0.1, Math.min(0.9, Number(percent[1]) / 100)) : 0.1
    context.report(fraction, message)
  }
  switch (type) {
    case 'syncMulticam':
    case 'trackMotion': {
      const { doc, target } = dispatched ?? await getState()
      const run = type === 'trackMotion' ? trackMotionJob : syncMulticamJob
      const result = await run(doc, target.sequenceId, payload, context)
      return { ...result, revision: revisionOf(doc), activeSequenceId: target.sequenceId }
    }
    case 'transcribe': {
      context.report(0.1, 'Extracting audio and loading speech model')
      const { doc, target } = dispatched ?? await getState()
      const result = await callRenderer<object>('transcribe', { ...payload, expectedTarget: target }, 600_000, context.signal, reportModelProgress)
      context.report(1, 'Transcription complete')
      return { ...result, revision: revisionOf(doc), activeSequenceId: target.sequenceId }
    }
    case 'autoSubtitles': {
      context.report(0.1, 'Transcribing and creating captions')
      const plan = await callRenderer('planAutoSubtitles', {
        ...payload, expectedTarget: dispatched?.target
      }, 600_000, context.signal, reportModelProgress)
      const result = await enqueueCommand(() => {
        context.beginCommit()
        return callRenderer('applyAutoSubtitles', plan)
      })
      context.report(1, 'Captions complete')
      return result
    }
    case 'detectSilences': {
      const state = await getState()
      const clip = pickAudioClip(state.doc, 'detectSilences', payload.clipId as string | undefined)
      const asset = state.doc.assets.find((item) => item.id === clip.assetId)
      if (!asset) throw invalidField('clip.assetId', 'an existing asset ID', clip.assetId)
      context.report(0.15, 'Analyzing audio levels')
      if (asset.type === 'color') throw invalidField('clip.assetId', 'an asset with source audio', clip.assetId)
      const silences = await detectSilences(asset.path, {
        from: clip.inPoint,
        to: clip.outPoint,
        noiseDb: (payload.noiseDb as number) ?? -35,
        minDuration: (payload.minDuration as number) ?? 0.5
      })
      context.report(1, 'Silence analysis complete')
      return { clipId: clip.id, assetPath: asset.path, silences }
    }
    case 'removeSilences': {
      context.report(0.1, 'Analyzing and removing silence')
      const result = await removeSilences(payload as Parameters<typeof removeSilences>[0], dispatched, context)
      context.report(1, 'Silence removal complete')
      return result
    }
    case 'analyze': {
      const state = await getState()
      const assetId = payload.assetId
      const explicitPath = payload.path
      const asset = typeof assetId === 'string'
        ? state.doc.assets.find((item) => item.id === assetId)
        : undefined
      if (asset?.type === 'color') throw invalidField('analyze.assetId', 'an ID for file-backed media', assetId)
      const sourcePath = asset?.path ?? explicitPath
      if (typeof sourcePath !== 'string' || !isAbsolute(sourcePath)) {
        throw explicitPath === undefined && assetId !== undefined
          ? invalidField('analyze.assetId', 'an existing file-backed asset ID', assetId)
          : invalidField('analyze.path', 'an absolute path to media in the current project', sourcePath)
      }
      if (!asset && !state.doc.assets.some((item) => item.path === sourcePath)) {
        throw invalidField('analyze.path', 'a path in the current media bin', sourcePath)
      }
      const request = { ...payload, path: sourcePath } as MediaAnalysisRequest
      delete (request as unknown as Record<string, unknown>).assetId
      return analyzeMedia(request, {
        signal: context.signal,
        onProgress: (progress) => context.report(progress.fraction, progress.detail ?? progress.stage)
      })
    }
    case 'verifyRender': {
      const renderPath = payload.path
      if (typeof renderPath !== 'string' || !isAbsolute(renderPath) || !isPathAllowed(renderPath)) {
        throw invalidField('verifyRender.path', 'an absolute path registered by import or export', renderPath)
      }
      return verifyRenderedMedia(renderPath, {
        signal: context.signal,
        onProgress: context.report,
        blackMinDuration: payload.blackMinDuration as number | undefined,
        blackPixelThreshold: payload.blackPixelThreshold as number | undefined,
        clippingThresholdDb: payload.clippingThresholdDb as number | undefined
      })
    }
    case 'renderPreview': {
      const outPath = payload.path
      const from = payload.from === undefined ? 0 : payload.from
      const to = payload.to
      if (typeof outPath !== 'string' || !isAbsolute(outPath) || extname(outPath).toLowerCase() !== '.mp4') {
        throw invalidField('renderPreview.path', 'an absolute .mp4 file path', outPath)
      }
      if (typeof from !== 'number' || !Number.isFinite(from) || from < 0) throw invalidField('renderPreview.from', 'a finite number >= 0 seconds', from)
      if (typeof to !== 'number' || !Number.isFinite(to) || to <= from || to - from > 300) {
        throw invalidField('renderPreview.to', `a finite time > ${from} and no more than 300 seconds later`, to)
      }
      const state = dispatched ?? await getState()
      const sequence = state.target.sequenceId
      const transcriptCut = payload.transcriptCut === undefined ? undefined
        : agentTranscriptRange(state.doc, sequence, payload.transcriptCut, 'renderPreview.transcriptCut')
      const proposal = transcriptCut && cutTranscriptRange(state.doc, sequence, transcriptCut)
      if (proposal?.reason && transcriptCut) throw blockedTranscriptCut('renderPreview.transcriptCut', transcriptCut, proposal.reason)
      const previewDoc = projectSequenceView(proposal?.doc ?? state.doc, sequence)
      const duration = projectDuration(previewDoc)
      if (to > duration + 1e-6) throw invalidField('renderPreview.to', `at most the timeline duration (${duration} seconds)`, to)
      // Trim the composited output. Ripple-deleting the source would restart
      // effects and change the meaning of locked layers or moving captions.
      await exportForAgent(
        previewDoc,
        outPath,
        (fraction, update) => context.report(
          fraction * 0.9,
          update ? `Preview · ${update.detail}` : `Rendering preview ${Math.round(fraction * 100)}%`
        ),
        context.signal,
        { crf: 28, scalePercent: 50, masterLimiter: true, ...(payload.settings as ExportSettings | undefined) },
        { start: from, end: to }
      )
      allowPath(outPath)
      const verification = payload.verify === false
        ? undefined
        : await verifyRenderedMedia(outPath, {
            signal: context.signal,
            onProgress: (fraction, message) => context.report(0.9 + fraction * 0.1, message)
          })
      return { ok: true, path: outPath, range: { from, to }, verification, transcriptCut,
        revision: revisionOf(state.doc), activeSequenceId: state.target.sequenceId }
    }
    case 'contentWorkflow': {
      const state = await getState()
      const revision = revisionOf(state.doc)
      const view = projectSequenceView(state.doc, state.target.sequenceId)
      const duration = projectDuration(view)
      const asset = primaryVideoAsset(view, payload.assetId, ui)
      const mode = payload.mode === 'longform' ? 'longform' : 'tiktok'
      const aspectRatio = payload.aspectRatio === '16:9' ? '16:9' : '9:16'
      const fallbackTarget = mode === 'tiktok' ? 45 : Math.min(300, Math.max(60, duration * 0.35))
      const targetDuration = typeof payload.targetDuration === 'number' && Number.isFinite(payload.targetDuration)
        ? Math.max(5, Math.min(duration, payload.targetDuration))
        : fallbackTarget

      context.report(0.04, 'Analizando escenas y energía del audio')
      const analysis = await analyzeMedia({
        path: asset.path,
        features: ['metadata', 'scenes', 'audio', 'thumbnails', 'contactSheet'],
        audio: { buckets: 1_200, minSilenceDuration: 0.32 },
        thumbnails: { count: 12, width: 320 },
        contactSheet: { count: 16, columns: 4, cellWidth: 240 }
      }, {
        signal: context.signal,
        onProgress: (progress) => context.report(0.04 + progress.fraction * 0.43, `Análisis del medio · ${ANALYSIS_STAGE_NAMES[progress.stage] ?? progress.stage}`)
      })
      const signals = mappedAnalysisSignals(view, asset.id, analysis)
      const speechRanges = detectSpeechRanges(signals.audioBuckets, {
        minSpeechDuration: 0.16,
        minSilenceDuration: 0.28,
        pad: 0.08
      })

      let transcriptSegments: WhisperTranscriptSegment[] = []
      let transcriptionWarning: string | undefined
      if (payload.transcribe !== false && asset.hasAudio !== false) {
        context.report(0.49, 'Transcribiendo la voz y descartando alucinaciones')
        try {
          const quality = payload.quality === 'quality' ? 'base' : 'tiny'
          const result = await callRenderer<{ segments: WhisperTranscriptSegment[] }>('transcribe', {
            language: typeof payload.language === 'string' ? payload.language : 'es',
            model: typeof payload.model === 'string' ? payload.model : quality,
            maxChars: 42,
            filterHallucinations: true
          }, 900_000, context.signal, (message) => context.report(0.49, message))
          transcriptSegments = result.segments
        } catch (error) {
          if (context.signal.aborted) throw error
          transcriptionWarning = error instanceof Error ? error.message : String(error)
        }
      }
      const classified = classifyTranscriptSegments(transcriptSegments, {
        speechRanges,
        requireAudioSupport: speechRanges.length > 0,
        duplicateWindow: 10,
        minConfidence: 0.38,
        maxWordsPerSecond: 7
      })

      context.report(0.74, 'Ordenando momentos y preparando las variantes')
      const visualEvents = Array.isArray(payload.visualEvents) ? payload.visualEvents as VisualEvent[] : []
      const moments = scoreContentMoments({
        duration,
        scenes: signals.scenes,
        audioBuckets: signals.audioBuckets,
        speechRanges,
        transcript: classified.all,
        visualEvents
      })
      const highlights = selectHighlightWindows(moments, {
        targetDuration: Math.min(duration, Math.max(targetDuration * 1.8, targetDuration + 20)),
        maxWindows: mode === 'tiktok' ? 18 : 40,
        minWindowDuration: mode === 'tiktok' ? 1.2 : 2.5,
        maxWindowDuration: mode === 'tiktok' ? 9 : 18,
        diversityInterval: mode === 'tiktok' ? 25 : 60,
        diversityWeight: 0.42
      })
      const candidates: MomentCandidate[] = highlights.windows.map((window, index) => ({
        range: { start: window.start, end: window.end },
        score: window.score,
        confidence: Math.max(0.2, Math.min(1, window.score + (window.labels.length ? 0.12 : 0))),
        label: window.labels.join(' · ') || `Moment ${index + 1}`,
        category: window.labels.includes('reaction')
          ? 'reaction'
          : window.labels.includes('audio-peak')
            ? 'action'
            : window.labels.includes('scene-change')
              ? 'visual-change'
              : 'moment',
        reasons: window.labels
      }))
      if (!candidates.length) {
        throw new Error('No edit-worthy moments were detected. Try a lower analysis threshold or provide visualEvents.')
      }
      const plan = planEditVariants(state.doc, candidates, {
        mode,
        aspectRatio,
        targetDuration,
        hookMaxDuration: mode === 'tiktok' ? 3.5 : 8,
        minSegmentDuration: mode === 'tiktok' ? 0.75 : 1.5,
        maxSegmentDuration: mode === 'tiktok' ? 8 : 20
      }, state.target.sequenceId)
      const analysisArtifact = await artifacts().put('content-workflow', {
        asset: { id: asset.id, path: asset.path, name: asset.name, duration: asset.duration },
        analysis,
        signals,
        speechRanges,
        transcript: classified,
        moments,
        highlights,
        visualEvents,
        warnings: transcriptionWarning ? [transcriptionWarning] : []
      }, { label: `${mode} content analysis`, revision })
      const planArtifact = await artifacts().put('edit-plan', plan, {
        label: `${mode} edit variants`,
        revision
      })
      context.report(1, 'Las tres variantes están listas para revisar')
      return {
        revision,
        analysisArtifact,
        planArtifact,
        plan,
        summary: {
          sourceDuration: projectDuration(state.doc),
          scenes: signals.scenes.length,
          speechRanges: speechRanges.length,
          transcript: classified.summary,
          moments: moments.length,
          highlights: highlights.windows.length,
          transcriptionWarning
        }
      }
    }
    default:
      throw invalidField('jobs.type', 'a supported job type (see GET /capabilities)', type)
  }
}

// ---- HTTP plumbing ----------------------------------------------------------

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let data = ''
    let failed = false
    req.setEncoding('utf8')
    req.on('data', (c) => {
      if (failed) return
      data += c
      if (data.length > 10_000_000) {
        failed = true
        reject(invalidField('request.body', 'at most 10000000 characters', data.length))
        data = ''
      }
    })
    req.on('end', () => {
      if (failed) return
      if (!data) return resolve({})
      try {
        const parsed = JSON.parse(data) as unknown
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(invalidField('request.body', 'a JSON object', parsed))
        } else {
          resolve(parsed as Record<string, unknown>)
        }
      } catch {
        reject(invalidField('request.body', 'valid JSON', `<invalid JSON, ${data.length} characters>`))
      }
    })
    req.on('error', reject)
  })
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(json)
}

class RawPreview {
  constructor(readonly png: CapturedPng) {}
}

async function capturePreview(url: URL, body: Record<string, unknown>) {
  const frame = url.pathname === '/frame'
  const input = frame ? {} as Record<string, unknown> : body
  const allowed = frame ? ['t', 'maxWidth', 'format'] : ['times', 'cuts', 'maxFrames', 'columns', 'thumbWidth']
  for (const key of frame ? url.searchParams.keys() : Object.keys(input)) {
    if (!allowed.includes(key)) throw invalidField(url.pathname, 'only ' + allowed.join(', '), key)
    if (!frame) continue
    const values = url.searchParams.getAll(key)
    if (values.length !== 1) throw invalidField('frame.' + key, 'a single value', values)
    const value = values[0]
    input[key] = key === 'format' || !/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ? value : Number(value)
  }
  const format = input.format ?? 'json'
  if (format !== 'json' && format !== 'png') throw invalidField('frame.format', 'json or png', format)
  const request = captureRequest(frame ? 'frame' : 'contactSheet', input)
  const { doc, target } = await getState()
  const png = await callRenderer<CapturedPng>('capturePreview', { request, expectedTarget: target }, 65000)
  if (format === 'png') return new RawPreview(png)
  return {
    ok: true, ...png, mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + png.base64,
    activeSequenceId: target.sequenceId, revision: revisionOf(doc)
  }
}

async function route(
  method: string,
  url: URL,
  body: Record<string, unknown>,
  ui = false
): Promise<unknown> {
  const path = url.pathname
  // A malformed preview request must never fall through to a live edit.
  if (method === 'POST' && body.dryRun !== undefined) {
    if (typeof body.dryRun !== 'boolean') throw invalidField(path + '.dryRun', 'a boolean', body.dryRun)
    if (body.dryRun && !['/command', '/command/preview', '/macros/apply', '/edit/apply-variant'].includes(path)) {
      throw invalidField(path + '.dryRun', 'absent because this endpoint cannot simulate edits', body.dryRun)
    }
  }
  if (method === 'GET' && path === '/ping') {
    return { ok: true, app: 'video-editor', version: 2 }
  }
  if (method === 'GET' && path === '/capabilities') {
    return {
      apiVersion: 2,
      preview: PREVIEW_CAPTURE,
      commands: {
        transactionalBatch: true,
        dryRun: true,
        expectedRevision: true,
        expectedSequenceId: true,
        idempotency: true,
        structuredMoveResult: true,
        addColor: true,
        freezeFrame: true,
        clipCrop: true,
        vignette: true,
        ...COMMAND_CATALOG
      },
      reelImport: { endpoint: '/import-reel', regeneration: true, expectedRevision: true },
      reelEditingExamples: {
        vignette: { op: 'addEffect', type: 'vignette', at: 2, duration: 1.5, intensity: 1 },
        color: { op: 'addColor', color: '#000000', at: 0, duration: 5, trackId: 'video-base' },
        freeze: { op: 'freezeFrame', clipId: 'clip_video', at: 5, duration: 0.5 },
        crop: { op: 'update', clipId: 'clip_video', patch: { crop: { x: 0.1, y: 0, width: 0.8, height: 1 } } }
      },
      analysis: {
        silence: true,
        transcription: true,
        speakerDiarization: true,
        scenes: true,
        audioEnergy: true,
        thumbnails: true,
        ocr: false
      },
      contentIntelligence: {
        adaptiveVad: true,
        transcriptHallucinationFiltering: true,
        sceneAudioSpeechScoring: true,
        externalVisualEvents: true,
        editVariants: ['fast', 'balanced', 'narrative'],
        workflowJobType: 'contentWorkflow'
      },
      verification: {
        document: true,
        renderedMedia: true,
        previewRangeRender: true,
        blackFrames: true,
        decodeErrors: true,
        audioPeakRisk: true
      },
      jobs: {
        asynchronous: true,
        cancellation: true,
        serverSentEvents: true,
        types: ['analyze', 'transcribe', 'autoSubtitles', 'detectSilences', 'removeSilences', 'export', 'renderPreview', 'verifyRender', 'contentWorkflow', 'trackMotion', 'syncMulticam']
      },
      artifacts: { persistent: true, list: true, retrieve: true, delete: true },
      models: {
        whisper: {
          default: whisperModel().id,
          legacyFallback: whisperModel().fallback,
          timestamps: ['word', 'segment'],
          cpuDtype: 'int8',
          fallback: 'fp32-with-conservative-graph-optimization',
          status: 'available-on-demand'
        },
        speaker: { default: 'Xenova/wavlm-base-plus-sv', status: 'available-on-demand' }
      },
      collisionPolicies: ['reject', 'overwrite', 'insert', 'stack', 'swap'],
      limitations: ['ocr-unavailable-without-an-installed-engine']
    }
  }
  if (method === 'GET' && path === '/doc') return stateWithRevision(await getState())
  if ((method === 'GET' && path === '/frame') || (method === 'POST' && path === '/contact-sheet')) {
    return capturePreview(url, body)
  }
  if (method === 'GET' && path === '/transcript') {
    const { doc, target } = await getState()
    const units = transcriptUnits(doc, target.sequenceId)
    return { units, count: units.length, revision: revisionOf(doc), activeSequenceId: target.sequenceId }
  }
  if (method === 'GET' && path === '/subtitles') {
    const format = url.searchParams.get('format') ?? 'srt'
    const trackId = url.searchParams.get('trackId') ?? undefined
    const includeTitles = url.searchParams.get('includeTitles') ?? 'false'
    if (format !== 'srt' && format !== 'vtt') throw invalidField('subtitles.format', 'srt or vtt', format)
    if (includeTitles !== 'true' && includeTitles !== 'false') throw invalidField('subtitles.includeTitles', 'true or false', includeTitles)
    const { doc, target } = await getState()
    if (trackId !== undefined && !doc.tracks.some(t => t.id === trackId && t.kind === 'text' && !t.hidden)) {
      throw invalidField('subtitles.trackId', 'a visible text track ID', trackId)
    }
    const clips = subtitleClips(doc, target.sequenceId, includeTitles === 'true', trackId)
    try {
      return {
        format, count: clips.length, content: serializeSubtitles(clips, format),
        revision: revisionOf(doc), activeSequenceId: target.sequenceId
      }
    } catch (err) {
      if (err instanceof SubtitleFileError) throw invalidField('subtitles.timing', 'times representable in milliseconds', undefined)
      throw err
    }
  }
  if (method === 'POST' && (path === '/command' || path === '/command/preview')) {
    const controls = COMMAND_CATALOG.batch.fields.filter(name => name !== 'commands')
    const commands = Array.isArray(body.commands)
      ? body.commands
      : typeof body.op === 'string'
        ? [Object.fromEntries(Object.entries(body).filter(([key]) => !controls.some(name => name === key)))]
        : []
    if (commands.length === 0 || commands.length > MAX_COMMANDS) {
      throw invalidField('command.commands', `an array of 1 to ${MAX_COMMANDS} commands or a single command object with op`, body.commands ?? commands)
    }
    const { expectedRevision, expectedSequenceId } = body
    if (expectedSequenceId !== undefined && expectedSequenceId !== null && typeof expectedSequenceId !== 'string') {
      throw invalidField(`${path}.expectedSequenceId`, 'a sequence ID string or null for the main timeline', expectedSequenceId)
    }
    const dryRun = path === '/command/preview' || body.dryRun === true
    const invalidCommand = commands.findIndex((command) =>
      typeof command !== 'object' || command === null || typeof (command as Record<string, unknown>).op !== 'string')
    if (invalidCommand >= 0) {
      const command = commands[invalidCommand]
      if (!isRecord(command)) throw invalidField(`commands[${invalidCommand}]`, 'a command object', command)
      throw invalidField(`commands[${invalidCommand}].op`, 'a command name string', command.op)
    }
    if (Array.isArray(body.commands)) {
      for (const [index, item] of commands.entries()) {
        const nested = controls.find(name => Object.hasOwn(item, name))
        if (nested) throw invalidField(`commands[${index}].${nested}`, 'a request-level field outside commands', item[nested])
      }
    }
    // Defer media permissions until after replay and destination checks.
    const mediaPaths = new Set<string>()
    for (const c of commands as Array<Record<string, unknown>>) {
      if (c.op === 'markSaved') throw invalidField('command.op', 'a public command name (use POST /save-project to mark a project saved)', c.op)
      if (c?.op === 'setDoc' || c?.op === 'replaceDoc') {
        const issue = projectDocumentIssue(c.doc, `${c.op}.doc`)
        if (issue) throw new InputError(issue)
        if (c.path !== undefined) throw invalidField(`${c.op}.path`, 'absent (use POST /load-project to associate a project path)', c.path)
        const assets = (c.doc as ProjectDocument).assets
        if (Array.isArray(assets)) {
          for (const a of assets) {
            if (!dryRun && typeof a?.path === 'string') mediaPaths.add(a.path)
            if (!dryRun && typeof a?.proxyPath === 'string') mediaPaths.add(a.proxyPath)
          }
          const tracks = (c.doc as ProjectDocument | undefined)?.tracks
          if (Array.isArray(tracks)) {
            for (const track of tracks) {
              if (track.kind !== 'video') continue
              for (const clip of track.clips) {
                if (!dryRun && typeof clip.adjust?.lutPath === 'string') mediaPaths.add(clip.adjust.lutPath)
              }
            }
          }
        }
      }
      if (c?.op === 'addAsset') {
        const asset = c.asset as Record<string, unknown> | undefined
        if (!asset) throw invalidField('addAsset.asset', 'an asset object', c.asset)
        if (typeof asset.id !== 'string') throw invalidField('addAsset.asset.id', 'a string', asset.id)
        if (!['video', 'audio', 'image'].includes(String(asset.type))) {
          throw invalidField('addAsset.asset.type', 'one of video, audio, image', asset.type)
        }
        if (typeof asset.path !== 'string' || !isAbsolute(asset.path)) {
          throw invalidField('addAsset.asset.path', 'an absolute media file path', asset.path)
        }
        if (typeof asset.duration !== 'number' || !Number.isFinite(asset.duration) || asset.duration < 0) {
          throw invalidField('addAsset.asset.duration', 'a finite number >= 0 seconds', asset.duration)
        }
        if (asset.proxyPath !== undefined && (typeof asset.proxyPath !== 'string' || !isAbsolute(asset.proxyPath))) {
          throw invalidField('addAsset.asset.proxyPath', 'an absolute media file path', asset.proxyPath)
        }
        if (!dryRun) mediaPaths.add(asset.path)
        if (!dryRun && typeof asset.proxyPath === 'string') mediaPaths.add(asset.proxyPath)
      }
    }
    return enqueueCommand(async () => {
      const idempotencyKey = body.idempotencyKey
      const force = body.force === true
      const origin = body.origin
      const { min, max } = COMMAND_CATALOG.batch.idempotencyKeyLength
      if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || idempotencyKey.length < min || idempotencyKey.length > max)) {
        throw invalidField('command.idempotencyKey', `a string of ${min} to ${max} characters`, idempotencyKey)
      }
      const before = await getState()
      const requestHash = idempotencyKey === undefined ? undefined : createHash('sha256').update(JSON.stringify({
        commands, dryRun, force, origin, expectedRevision, expectedSequenceId
      })).digest('hex')
      if (idempotencyKey !== undefined) {
        const cached = idempotentResults.get(idempotencyKey)
        if (cached) {
          // The original preconditions may now be stale because the edit itself succeeded.
          // Replay only against the saved destination, never across a reopen or a renderer reload.
          if (cached.requestHash !== requestHash || cached.target.rendererSession !== before.target.rendererSession ||
            !sameDocumentTarget(cached.target, before.target)) {
            const issue = invalidField('command.idempotencyKey', 'unused or previously used with the same request', idempotencyKey)
            throw new AgentApiError(409, 'idempotency_conflict', issue.message, issue.issue)
          }
          return { ...cached.result, idempotentReplay: true }
        }
      }
      const beforeRevision = revisionOf(before.doc)
      if (expectedRevision !== undefined && expectedRevision !== beforeRevision) {
        throw revisionConflict(path, expectedRevision, beforeRevision)
      }
      checkSequence(path, expectedSequenceId, before.target.sequenceId)
      for (const mediaPath of mediaPaths) allowPath(mediaPath)
      const options = { expectedTarget: before.target, force, origin }
      const after = dryRun
        ? await callRenderer<EditorState>('preview', { commands, ...options })
        : await apply(commands, options)
      const result = {
        ok: true,
        dryRun,
        revision: dryRun ? beforeRevision : revisionOf(after.doc),
        ...sequenceInfo(after.doc, after.target.sequenceId, after.duration),
        doc: after.doc,
        playhead: after.playhead,
        selectedClipId: after.selectedClipId,
        duration: after.duration,
        commandResults: after.commandResults,
        recoveryId: after.recoveryId,
        diff: documentDiff(before.doc, after.doc)
      }
      if (idempotencyKey !== undefined && requestHash !== undefined) {
        idempotentResults.set(idempotencyKey, { requestHash, result, target: dryRun ? before.target : after.target })
        while (idempotentResults.size > 200) {
          idempotentResults.delete(idempotentResults.keys().next().value!)
        }
      }
      if (!dryRun) emitEvent('document', { revision: result.revision, diff: result.diff })
      return result
    })
  }
  if (method === 'GET' && path === '/checkpoints') {
    return {
      checkpoints: [...checkpoints.values()].map(({ doc: _doc, ...checkpoint }) => checkpoint)
    }
  }
  if (method === 'POST' && path === '/checkpoints') {
    const state = await getState()
    const id = `checkpoint_${Date.now().toString(36)}_${(++checkpointSequence).toString(36)}`
    const checkpoint: Checkpoint = {
      id,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 160) : id,
      createdAt: Date.now(),
      revision: revisionOf(state.doc),
      doc: structuredClone(state.doc)
    }
    checkpoints.set(id, checkpoint)
    while (checkpoints.size > 50) checkpoints.delete(checkpoints.keys().next().value!)
    return { id, name: checkpoint.name, createdAt: checkpoint.createdAt, revision: checkpoint.revision }
  }
  const checkpointMatch = /^\/checkpoints\/([^/]+)$/.exec(path)
  if (checkpointMatch && method === 'POST') {
    return enqueueCommand(async () => {
      const checkpoint = checkpoints.get(decodeURIComponent(checkpointMatch[1]))
      if (!checkpoint) throw invalidField('checkpoints.id', 'an existing checkpoint ID', decodeURIComponent(checkpointMatch[1]))
      const before = await getState()
      const currentRevision = revisionOf(before.doc)
      if (body.expectedRevision !== undefined && body.expectedRevision !== currentRevision) {
        throw revisionConflict('/checkpoints/:id', body.expectedRevision, currentRevision)
      }
      const after = await apply([{ op: 'replaceDoc', doc: structuredClone(checkpoint.doc) }], {
        expectedTarget: before.target, force: body.force === true
      })
      return {
        ok: true,
        checkpointId: checkpoint.id,
        recoveryId: after.recoveryId,
        revision: revisionOf(after.doc),
        diff: documentDiff(before.doc, after.doc),
        doc: after.doc,
        duration: after.duration
      }
    })
  }
  if (checkpointMatch && method === 'DELETE') {
    return { ok: checkpoints.delete(decodeURIComponent(checkpointMatch[1])) }
  }
  if (method === 'GET' && path === '/artifacts') {
    return { artifacts: await artifacts().list() }
  }
  const artifactMatch = /^\/artifacts\/([^/]+)$/.exec(path)
  if (artifactMatch && method === 'GET') {
    const artifact = await artifacts().get(decodeURIComponent(artifactMatch[1]))
    if (!artifact) {
      const issue = invalidField('artifacts.id', 'an existing artifact ID', decodeURIComponent(artifactMatch[1]))
      throw new AgentApiError(404, 'artifact_not_found', issue.message, issue.issue)
    }
    return { artifact }
  }
  if (artifactMatch && method === 'DELETE') {
    return { ok: await artifacts().delete(decodeURIComponent(artifactMatch[1])) }
  }
  if (method === 'GET' && path === '/jobs') return { jobs: jobs.list() }
  if (method === 'POST' && path === '/jobs') {
    if (typeof body.type !== 'string') throw invalidField('jobs.type', 'a supported job type string (see GET /capabilities)', body.type)
    const type = body.type
    const payload = typeof body.payload === 'object' && body.payload !== null && !Array.isArray(body.payload)
      ? body.payload as Record<string, unknown>
      : {}
    if (type === 'export') return { job: jobs.create(type, await prepareExport(payload, 'export.payload', ui, true)) }
    const dispatched = await jobSnapshot(type, payload, ui)
    const job = jobs.create(type, context => runAgentJob(type, payload, context, dispatched, ui))
    return { job }
  }
  if (method === 'POST' && path === '/preview-render') {
    const dispatched = await jobSnapshot('renderPreview', body, ui)
    const job = jobs.create('renderPreview', (context) => runAgentJob('renderPreview', body, context, dispatched, ui))
    return { job }
  }
  if (method === 'POST' && path === '/analyze') {
    const state = await getState()
    const assetId = body.assetId
    const explicitPath = body.path
    const asset = typeof assetId === 'string'
      ? state.doc.assets.find((item) => item.id === assetId)
      : undefined
    if (asset?.type === 'color') throw invalidField('/analyze.assetId', 'an ID for file-backed media', assetId)
    const sourcePath = asset?.path ?? explicitPath
    if (typeof sourcePath !== 'string' || !isAbsolute(sourcePath)) {
      throw explicitPath === undefined && assetId !== undefined
        ? invalidField('/analyze.assetId', 'an existing file-backed asset ID', assetId)
        : invalidField('/analyze.path', 'an absolute path to media in the current project', sourcePath)
    }
    if (!asset && !state.doc.assets.some((item) => item.path === sourcePath)) {
      throw invalidField('/analyze.path', 'a path in the current media bin', sourcePath)
    }
    const request = { ...body, path: sourcePath } as MediaAnalysisRequest
    delete (request as unknown as Record<string, unknown>).assetId
    return analyzeMedia(request)
  }
  if (method === 'POST' && path === '/macros/plan') {
    if (typeof body.name !== 'string') throw invalidField(`${path}.name`, 'a supported macro name string', body.name)
    const state = await getState()
    const input = typeof body.input === 'object' && body.input !== null && !Array.isArray(body.input)
      ? body.input as Record<string, unknown>
      : {}
    const options = typeof body.options === 'object' && body.options !== null && !Array.isArray(body.options)
      ? body.options as Record<string, unknown>
      : {}
    checkSequence(path, body.expectedSequenceId, state.target.sequenceId)
    const plan = planMacro(body.name, state.doc, input, options, state.target.sequenceId)
    return { revision: revisionOf(state.doc), activeSequenceId: state.target.sequenceId, plan }
  }
  if (method === 'POST' && path === '/macros/apply') {
    if (typeof body.name !== 'string') throw invalidField(`${path}.name`, 'a supported macro name string', body.name)
    return enqueueCommand(async () => {
      const before = await getState()
      const currentRevision = revisionOf(before.doc)
      if (body.expectedRevision !== undefined && body.expectedRevision !== currentRevision) {
        throw revisionConflict(path, body.expectedRevision, currentRevision, ui)
      }
      const input = typeof body.input === 'object' && body.input !== null && !Array.isArray(body.input)
        ? body.input as Record<string, unknown>
        : {}
      const options = typeof body.options === 'object' && body.options !== null && !Array.isArray(body.options)
        ? body.options as Record<string, unknown>
        : {}
      checkSequence(path, body.expectedSequenceId, before.target.sequenceId, ui)
      const plan = planMacro(body.name as string, before.doc, input, options, before.target.sequenceId)
      if (plan.macro === 'makeHighlightCut') {
        const kept = plan.metadata?.selected as TimeRange[]
        if (!rangesKeepMaterial(before.doc, kept, before.target.sequenceId ?? undefined)) {
          throw emptyEditPlan('macros.input.highlights')
        }
      }
      for (const command of plan.commands) {
        if (command.op === 'replaceDoc') assertPlanRespectsLocks(before.doc, command.doc, ui)
      }
      const dryRun = body.dryRun === true
      if (plan.commands.length === 0) {
        return {
          ok: true, dryRun, revision: currentRevision, plan, diff: documentDiff(before.doc, before.doc),
          doc: before.doc, duration: before.duration,
          ...sequenceInfo(before.doc, before.target.sequenceId, before.duration)
        }
      }
      const applyOptions = { force: true, expectedTarget: before.target, keepSequence: true }
      const after = dryRun
        ? await callRenderer<EditorState>('preview', { commands: plan.commands, ...applyOptions })
        : await apply(plan.commands, applyOptions)
      const verification = verifyDocument(after.doc, { before: before.doc })
      const result = {
        ok: verification.valid,
        dryRun,
        revision: dryRun ? currentRevision : revisionOf(after.doc),
        ...sequenceInfo(after.doc, before.target.sequenceId, after.duration),
        plan,
        diff: documentDiff(before.doc, after.doc),
        verification,
        doc: after.doc,
        duration: after.duration
      }
      if (!dryRun) emitEvent('document', { revision: result.revision, diff: result.diff, macro: body.name })
      return result
    })
  }
  if (method === 'POST' && path === '/content/classify-transcript') {
    const segments = Array.isArray(body.segments) ? body.segments as WhisperTranscriptSegment[] : []
    const audioBuckets = Array.isArray(body.audioBuckets) ? body.audioBuckets as AudioFeatureBucket[] : []
    const speechRanges = detectSpeechRanges(audioBuckets, {
      ...(typeof body.vad === 'object' && body.vad !== null ? body.vad : {})
    })
    const classified = classifyTranscriptSegments(segments, {
      speechRanges,
      requireAudioSupport: body.requireAudioSupport !== false,
      ...(typeof body.options === 'object' && body.options !== null ? body.options : {})
    })
    const state = await getState()
    const meta = body.persist === false ? undefined : await artifacts().put('transcript-quality', {
      speechRanges,
      classified
    }, {
      label: typeof body.label === 'string' ? body.label : 'Transcript quality report',
      revision: revisionOf(state.doc)
    })
    return { revision: revisionOf(state.doc), speechRanges, classified, artifact: meta }
  }
  if (method === 'POST' && path === '/content/score') {
    const state = await getState()
    const audioBuckets = Array.isArray(body.audioBuckets) ? body.audioBuckets as AudioFeatureBucket[] : []
    const speechRanges = Array.isArray(body.speechRanges)
      ? body.speechRanges as ReturnType<typeof detectSpeechRanges>
      : detectSpeechRanges(audioBuckets)
    const transcript = Array.isArray(body.transcript)
      ? classifyTranscriptSegments(body.transcript as WhisperTranscriptSegment[], {
          speechRanges,
          requireAudioSupport: body.requireAudioSupport !== false
        }).all
      : []
    const moments = scoreContentMoments({
      duration: typeof body.duration === 'number' ? body.duration : projectDuration(state.doc),
      scenes: Array.isArray(body.scenes) ? body.scenes as Array<{ time: number; score: number }> : [],
      audioBuckets,
      speechRanges,
      transcript,
      visualEvents: Array.isArray(body.visualEvents) ? body.visualEvents as VisualEvent[] : []
    }, typeof body.options === 'object' && body.options !== null ? body.options : {})
    const highlights = selectHighlightWindows(moments, {
      ...(typeof body.selection === 'object' && body.selection !== null ? body.selection : {})
    })
    const meta = body.persist === false ? undefined : await artifacts().put('content-score', {
      speechRanges,
      transcript,
      moments,
      highlights
    }, {
      label: typeof body.label === 'string' ? body.label : 'Content intelligence score',
      revision: revisionOf(state.doc)
    })
    return { revision: revisionOf(state.doc), speechRanges, transcript, moments, highlights, artifact: meta }
  }
  if (method === 'POST' && path === '/edit/variants') {
    const state = await getState()
    const candidates = Array.isArray(body.candidates) ? body.candidates as MomentCandidate[] : []
    const options = typeof body.options === 'object' && body.options !== null
      ? body.options as unknown as EditPlannerOptions
      : { mode: 'tiktok' as const }
    checkSequence(path, body.expectedSequenceId, state.target.sequenceId)
    const plan = planEditVariants(state.doc, candidates, options, state.target.sequenceId)
    const meta = body.persist === false ? undefined : await artifacts().put('edit-plan', plan, {
      label: typeof body.label === 'string' ? body.label : `${plan.mode} edit variants`,
      revision: revisionOf(state.doc)
    })
    return { revision: revisionOf(state.doc), activeSequenceId: state.target.sequenceId, plan, artifact: meta }
  }
  if (method === 'POST' && path === '/edit/apply-variant') {
    for (const field of ['includeHook', 'reframe']) {
      if (body[field] !== undefined && typeof body[field] !== 'boolean') {
        throw invalidField(path + '.' + field, 'a boolean', body[field])
      }
    }
    if (typeof body.artifactId !== 'string') {
      throw ui ? new Error('artifactId is required') : invalidField('/edit/apply-variant.artifactId', 'an edit plan artifact ID string', body.artifactId)
    }
    const artifactId = body.artifactId
    if (!['fast', 'balanced', 'narrative'].includes(String(body.variantId))) {
      throw ui ? new Error('variantId must be fast, balanced or narrative') :
        invalidField('/edit/apply-variant.variantId', 'one of fast, balanced, narrative', body.variantId)
    }
    return enqueueCommand(async () => {
      const before = await getState()
      const currentRevision = revisionOf(before.doc)
      if (body.expectedRevision !== undefined && body.expectedRevision !== currentRevision) {
        throw revisionConflict(path, body.expectedRevision, currentRevision, ui)
      }
      const artifact = await artifacts().get<EditPlan>(artifactId)
      if (!artifact || artifact.meta.type !== 'edit-plan') {
        const issue = invalidField('/edit/apply-variant.artifactId', 'an existing edit-plan artifact ID', artifactId)
        throw new AgentApiError(404, 'edit_plan_not_found', ui ? 'Edit plan artifact not found' : issue.message, issue.issue)
      }
      if (artifact.meta.revision && artifact.meta.revision !== currentRevision) {
        const issue = invalidField('/edit/apply-variant.artifactId', `an edit plan for the current revision (${currentRevision})`, artifactId)
        throw new AgentApiError(409, 'stale_edit_plan', ui ? 'Edit plan was created for another document revision' : issue.message, {
          planRevision: artifact.meta.revision,
          currentRevision,
          ...issue.issue
        })
      }
      checkSequence(path, body.expectedSequenceId, before.target.sequenceId, ui)
      checkSequence(path, artifact.data.sequenceId ?? null, before.target.sequenceId, ui)
      const materialized = materializeEditVariant(before.doc, artifact.data, body.variantId as EditVariantId, {
        includeHook: body.includeHook !== false,
        reframe: body.reframe === undefined ? !before.target.sequenceId : body.reframe === true
      }, ui)
      const dryRun = body.dryRun === true
      const commands = [{ op: 'replaceDoc', doc: materialized.doc }]
      const options = { force: true, expectedTarget: before.target, keepSequence: true }
      const after = dryRun
        ? await callRenderer<EditorState>('preview', { commands, ...options })
        : await apply(commands, options)
      const verification = verifyDocument(after.doc, { before: before.doc })
      const result = {
        ok: verification.valid,
        dryRun,
        revision: dryRun ? currentRevision : revisionOf(after.doc),
        ...sequenceInfo(after.doc, before.target.sequenceId, after.duration),
        artifact: artifact.meta,
        decisions: materialized.decisions,
        diff: documentDiff(before.doc, after.doc),
        verification,
        doc: after.doc,
        duration: after.duration
      }
      if (!dryRun) emitEvent('document', { revision: result.revision, diff: result.diff, editVariant: body.variantId })
      return result
    })
  }
  if (method === 'POST' && path === '/verify') {
    const state = await getState()
    const availability = Object.fromEntries(
      await Promise.all(state.doc.assets.filter(asset => asset.type !== 'color').map(async (asset) => {
        try {
          const { promises: fs } = await import('fs')
          await fs.access(asset.path)
          return [asset.id, true] as const
        } catch {
          return [asset.id, false] as const
        }
      }))
    )
    return {
      revision: revisionOf(state.doc),
      report: verifyDocument(state.doc, {
        checkGaps: body.checkGaps !== false,
        gapThreshold: typeof body.gapThreshold === 'number' ? body.gapThreshold : undefined,
        assetAvailability: availability
      })
    }
  }
  if (method === 'POST' && path === '/verify-render') {
    const renderPath = body.path
    if (typeof renderPath !== 'string' || !isAbsolute(renderPath) || !isPathAllowed(renderPath)) {
      throw invalidField('verifyRender.path', 'an absolute path registered by import or export', renderPath)
    }
    return verifyRenderedMedia(renderPath, {
      blackMinDuration: body.blackMinDuration as number | undefined,
      blackPixelThreshold: body.blackPixelThreshold as number | undefined,
      clippingThresholdDb: body.clippingThresholdDb as number | undefined
    })
  }
  const jobMatch = /^\/jobs\/([^/]+)$/.exec(path)
  if (jobMatch && method === 'GET') {
    const job = jobs.get(decodeURIComponent(jobMatch[1]))
    if (!job) throw ui ? new Error('Job not found') : invalidField('jobs.id', 'an existing job ID', decodeURIComponent(jobMatch[1]))
    return { job }
  }
  if (jobMatch && method === 'DELETE') {
    const job = jobs.cancel(decodeURIComponent(jobMatch[1]))
    if (!job) throw ui ? new Error('Job not found') : invalidField('jobs.id', 'an existing job ID', decodeURIComponent(jobMatch[1]))
    return { job }
  }
  // Save/load the project as a JSON file — the agent-side counterpart of the
  // UI's Save/Open (no dialogs; absolute paths).
  if (method === 'POST' && path === '/save-project') {
    const outPath = body.path
    if (typeof outPath !== 'string' || !isAbsolute(outPath)) throw invalidField(`${path}.path`, 'an absolute file path', outPath)
    if (extname(outPath).toLowerCase() !== '.json') throw invalidField(`${path}.path`, 'an absolute .json file path', outPath)
    const state = await getState()
    const issue = projectDocumentIssue(state.doc, '/save-project.doc')
    if (issue) throw new InputError(issue)
    await writeProjectFile(outPath, state.doc)
    // markSaved (not setDoc) so saving doesn't clear the undo history.
    await apply([{ op: 'markSaved', path: outPath, writtenDoc: state.doc, expectedSession: state.target.session }])
    return { ok: true, path: outPath }
  }
  if (method === 'POST' && path === '/load-project') {
    const inPath = body.path
    if (typeof inPath !== 'string' || !isAbsolute(inPath)) throw invalidField(`${path}.path`, 'an absolute file path', inPath)
    if (extname(inPath).toLowerCase() !== '.json') throw invalidField(`${path}.path`, 'an absolute .json file path', inPath)
    return enqueueCommand(async () => {
      const before = await getState()
      const doc = await readProjectFile(inPath, parsed => {
        const issue = projectDocumentIssue(parsed, '/load-project.doc')
        return issue ? new InputError(issue) : undefined
      }).catch(error => {
        if (error instanceof InputError) throw error
        throw invalidField('/load-project.path', 'a readable .json file containing a Video Editor project', inPath)
      })
      const state = await apply([{ op: 'setDoc', doc, path: inPath }], {
        expectedTarget: before.target, force: body.force === true
      })
      return { ok: true, path: inPath, duration: state.duration, recoveryId: state.recoveryId }
    })
  }
  if (method === 'POST' && path === '/import-reel') {
    const folder = body.path
    if (typeof folder !== 'string' || !isAbsolute(folder)) throw new Error('An absolute reel folder `path` is required')
    return enqueueCommand(async () => {
      const before = await getState()
      const force = body.force === true
      const currentRevision = revisionOf(before.doc)
      if (body.expectedRevision !== undefined && body.expectedRevision !== currentRevision) {
        throw new AgentApiError(409, 'revision_conflict', 'Document revision changed', {
          expectedRevision: body.expectedRevision, currentRevision
        })
      }
      if (before.dirty && !force) {
        throw new AgentApiError(409, 'unsaved_changes', 'The open project has unsaved changes. Save it or confirm replacement.')
      }
      const converted = await readReelFolder(folder, before.doc.reelImport)
      const regenerated = isReelRegeneration(before.doc, converted.doc)
      const { doc, report } = regenerateReel(before.doc, converted.doc)
      allowDocumentPaths(doc)
      const after = await apply([{ op: regenerated ? 'replaceDoc' : 'setDoc', doc }], {
        expectedTarget: before.target, force
      })
      return { ok: true, regenerated, notices: converted.notices, report, ...stateWithRevision(after) }
    })
  }
  if (method === 'POST' && path === '/import') {
    const filePath = body.path
    if (typeof filePath !== 'string' || !isAbsolute(filePath)) throw invalidField(`${path}.path`, 'an absolute media file path', filePath)
    allowPath(filePath)
    const asset = await probe(filePath)
    const commands: unknown[] = [{ op: 'addAsset', asset }]
    if (body.at !== undefined) {
      commands.push({ op: 'addMedia', assetId: asset.id, at: Number(body.at) })
      if (!Number.isFinite(Number(body.at)) || Number(body.at) < 0) throw invalidField('/import.at', 'convertible to a finite number >= 0 seconds', body.at)
    }
    const state = await apply(commands)
    return { asset, doc: state.doc, duration: state.duration, commandResults: state.commandResults }
  }
  if (method === 'POST' && path === '/export') {
    const render = await prepareExport(body, path, ui)
    return render()
  }
  // Whisper runs in the renderer (WASM) and the first call downloads the
  // model — allow up to 10 minutes before declaring the editor unresponsive.
  if (method === 'POST' && path === '/transcribe') {
    const state = (await jobSnapshot('transcribe', body, ui))!
    const result = await callRenderer<object>('transcribe', { ...body, expectedTarget: state.target }, 600_000)
    return { ...result, revision: revisionOf(state.doc), activeSequenceId: state.target.sequenceId }
  }
  if (method === 'POST' && path === '/auto-subtitles') {
    const state = (await jobSnapshot('autoSubtitles', body, ui))!
    return callRenderer('autoSubtitles', { ...body, expectedTarget: state.target }, 600_000)
  }
  if (method === 'POST' && path === '/detect-silences') {
    const state = await getState()
    const clip = pickAudioClip(state.doc, '/detect-silences', body.clipId as string | undefined)
    const asset = state.doc.assets.find((a) => a.id === clip.assetId)
    if (!asset) throw invalidField('clip.assetId', 'an existing asset ID', clip.assetId)
    if (asset.type === 'color') throw invalidField('clip.assetId', 'an asset with source audio', clip.assetId)
    const silences = await detectSilences(asset.path, {
      from: clip.inPoint,
      to: clip.outPoint,
      noiseDb: (body.noiseDb as number) ?? -35,
      minDuration: (body.minDuration as number) ?? 0.5
    })
    return { clipId: clip.id, assetPath: asset.path, silences }
  }
  if (method === 'POST' && path === '/remove-silences') {
    const state = await jobSnapshot('removeSilences', body, ui)
    return removeSilences(body as Parameters<typeof removeSilences>[0], state)
  }
  throw invalidField('request.route', 'a supported HTTP method and path (see GET /capabilities)', `${method} ${path}`)
}

export function startAgentApi(): void {
  ipcMain.handle('agent-ui:request', async (event, request: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner || !request || typeof request !== 'object' || Array.isArray(request)) {
      throw new Error('Invalid AI edit request')
    }
    const input = request as { action?: unknown; payload?: unknown; jobId?: unknown; body?: unknown }
    const payload = input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)
      ? input.payload as Record<string, unknown>
      : {}
    const body = input.body && typeof input.body === 'object' && !Array.isArray(input.body)
      ? input.body as Record<string, unknown>
      : {}
    if (input.action === 'start-content-workflow') {
      return route('POST', new URL('http://127.0.0.1/jobs'), { type: 'contentWorkflow', payload }, true)
    }
    if (input.action === 'get-job' && typeof input.jobId === 'string') {
      return route('GET', new URL(`http://127.0.0.1/jobs/${encodeURIComponent(input.jobId)}`), {}, true)
    }
    if (input.action === 'cancel-job' && typeof input.jobId === 'string') {
      return route('DELETE', new URL(`http://127.0.0.1/jobs/${encodeURIComponent(input.jobId)}`), {}, true)
    }
    if (input.action === 'apply-variant') {
      return route('POST', new URL('http://127.0.0.1/edit/apply-variant'), body, true)
    }
    throw new Error('Unsupported AI edit request')
  })
  ipcMain.on(
    'agent:progress',
    (event, progress: { id?: string; message?: string }) => {
      if (typeof progress?.id !== 'string' || typeof progress.message !== 'string') return
      const call = pending.get(progress.id)
      if (!call || call.webContentsId !== event.sender.id) return
      call.onProgress?.(progress.message.slice(0, 2_000))
    }
  )
  ipcMain.on(
    'agent:response',
    (event, res: { id: string; ok: boolean; result?: unknown; error?: string; code?: string; details?: unknown }) => {
      const p = pending.get(res.id)
      if (!p || p.webContentsId !== event.sender.id) return
      pending.delete(res.id)
      clearTimeout(p.timer)
      p.cleanup?.()
      if (res.ok) p.resolve(res.result)
      else {
        const status = res.code === 'revision_conflict' || res.code === 'unsaved_changes' ? 409 : 400
        p.reject(new AgentApiError(status, res.code ?? 'invalid_request', res.error ?? 'Agent command failed', res.details))
      }
    }
  )

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const host = req.headers.host?.toLowerCase()
        if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) {
          const issue = invalidField('request.headers.host', `127.0.0.1:${PORT} or localhost:${PORT}`, host)
          send(res, 403, { error: issue.message, details: issue.issue })
          return
        }
        const origin = req.headers.origin
        if (origin && origin !== 'null') {
          let parsedOrigin: URL
          try { parsedOrigin = new URL(origin) } catch {
            throw invalidField('request.headers.origin', 'a valid local origin URL', '<invalid URL>')
          }
          if (!['127.0.0.1', 'localhost'].includes(parsedOrigin.hostname)) {
            const issue = invalidField('request.headers.origin', 'a local origin with host 127.0.0.1 or localhost', parsedOrigin.hostname)
            send(res, 403, { error: issue.message, details: issue.issue })
            return
          }
        } else if (origin === 'null') {
          const issue = invalidField('request.headers.origin', 'a non-opaque local origin or an absent header', origin)
          send(res, 403, { error: issue.message, details: issue.issue })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (req.method === 'GET' && url.pathname === '/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store',
            Connection: 'keep-alive',
            'X-Content-Type-Options': 'nosniff'
          })
          eventClients.add(res)
          res.write(`event: ready\ndata: ${JSON.stringify({ apiVersion: 2, jobs: jobs.list() })}\n\n`)
          const heartbeat = setInterval(() => {
            if (!res.writableEnded) res.write(': heartbeat\n\n')
          }, 15_000)
          req.on('close', () => {
            clearInterval(heartbeat)
            eventClients.delete(res)
          })
          return
        }
        const body = req.method === 'POST' ? await readJson(req) : {}
        const result = await route(req.method ?? 'GET', url, body)
        if (result instanceof RawPreview) {
          const { base64, approximations } = result.png
          res.writeHead(200, {
            'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
            ...(approximations.length ? { 'X-Preview-Approximations': approximations.join(', ') } : {})
          })
          res.end(Buffer.from(base64, 'base64'))
          return
        }
        send(res, 200, result)
      } catch (e) {
        if (e instanceof AgentApiError) {
          if (e.code === 'command_not_applied' && isRecord(e.details)) {
            const { commandResults, ...details } = e.details
            send(res, e.status, { error: e.message, code: e.code, commandResults, details })
          } else {
            // Conflicts from the renderer are shared with the UI. Provide HTTP guidance here.
            const issue = e.code === 'unsaved_changes' && e.details === undefined
              ? invalidField('request.force', 'true after explicitly confirming replacement, or save the current project first', undefined)
              : e.code === 'revision_conflict' && e.details === undefined
                ? invalidField('request.expectedRevision', 'the revision of the active, idle timeline (fetch GET /doc and retry)', undefined)
                : undefined
            send(res, e.status, {
              error: issue ? `${e.message} ${issue.message}` : e.message,
              code: e.code,
              details: e.details ?? issue?.issue
            })
          }
        } else {
          send(res, 400, {
            error: e instanceof Error ? e.message : String(e),
            code: 'invalid_request',
            ...(e instanceof InputError ? { details: e.issue } : {})
          })
        }
      }
    })()
  })
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[agent-api] listening on http://127.0.0.1:${PORT}`)
  })
  server.on('error', (e) => {
    // ponytail: port collision just disables the API for this run; set
    // VIDEO_EDITOR_AGENT_PORT if 7899 is taken.
    console.warn(`[agent-api] not started: ${e.message}`)
  })
}
