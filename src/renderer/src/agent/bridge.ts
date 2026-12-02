import { isRecord, projectDocumentIssue, rectangleIssue, textStyleIssue } from '@shared/document/validation'
import { InputError, invalidField, type ValidationIssue } from '@shared/document/validation-issue'
import { isSolidColor } from '@shared/document/visual-source'
import { EFFECTS } from '@shared/document/effects'
import { mergeTextStyle } from '@shared/subtitles/text-style'
// Agent automation bridge: executes commands sent by the main process's local
// HTTP API (see src/main/agent/agent-api.ts and AGENTS.md) against the editor
// store. A batch of commands is applied as ONE undo step so a human can revert
// an agent edit with a single Ctrl+Z.

import type {
  Asset,
  AnyClip,
  ClipOrigin,
  SubtitleWord,
  TextSource,
  TextStyle,
  TextAnimIn,
  TextAnimOut,
  TrackKind,
  EffectType,
  CensorshipRegion,
  ProjectDocument
} from '@shared/types/document'
import {
  findClip,
  clipTimelineEnd,
  projectDuration,
  collapsedSeams,
  genId,
  type ClipEditReason,
  type TimeRange
} from '@shared/document/ops'
import { useEditorStore, withClipOrigin } from '@renderer/store/editor-store'
import { getDocumentTarget, assertDocumentTarget, EditorConflict, type DocumentTarget } from '@renderer/store/document-target'
import { assertCanReplaceProject, replaceProject } from '@renderer/store/replace-project'
import { makeClipForAsset } from '@renderer/timeline/clip-factory'
import { makeTextClip } from '@renderer/subtitles/text-defaults'
import { applyAutoSubtitles, planAutoSubtitles, transcribeClips, runAutoSubtitles } from '@renderer/subtitles/auto'
import { clipPatch } from './clip-patch'

export type AgentCommand =
  | { op: 'addAsset'; asset: Asset }
  | { op: 'addMedia'; assetId: string; at?: number; trackId?: string; ref?: string }
  | { op: 'addColor'; color: string; at?: number; duration: number; trackId?: string; ref?: string }
  | { op: 'freezeFrame'; clipId: string; at: number; duration: number; start?: number; ref?: string }
  | {
      op: 'addText'
      text: string
      at: number
      duration?: number
      style?: Partial<TextStyle>
      animIn?: TextAnimIn
      animOut?: TextAnimOut
      source?: TextSource
      speaker?: string
      words?: SubtitleWord[]
      ref?: string
    }
  | { op: 'split'; clipId: string; at?: number; times?: number[] }
  | { op: 'remove'; clipId: string; ripple?: boolean }
  | {
      op: 'move'
      clipId: string
      start: number
      trackId?: string
      collision?: 'reject' | 'overwrite' | 'insert' | 'stack' | 'swap'
      includeLinked?: boolean
    }
  | { op: 'update'; clipId: string; patch: Partial<AnyClip> }
  | { op: 'detachAudio'; clipId: string }
  | {
      op: 'addEffect'
      type: EffectType
      at?: number
      duration?: number
      intensity?: number
      freq?: number
      region?: CensorshipRegion
      ref?: string
    }
  | { op: 'removeTimeRanges'; ranges: TimeRange[] }
  | { op: 'duplicate'; clipId: string }
  | { op: 'addTrack'; kind: TrackKind }
  | { op: 'setPlayhead'; t: number }
  | { op: 'select'; clipId: string | null }
  | { op: 'setProjectName'; name: string }
  | { op: 'setDoc'; doc: ProjectDocument; path?: string }
  | { op: 'replaceDoc'; doc: ProjectDocument }
  | { op: 'markSaved'; path: string; writtenDoc?: ProjectDocument; expectedSession?: number }
  | { op: 'addSfx'; assetId: string; at: number; volume?: number; ref?: string }
  | { op: 'undo' }
  | { op: 'redo' }

const EFFECT_TYPES = new Set(EFFECTS.map(({ type }) => type))
const TRACK_KINDS = new Set<TrackKind>(['video', 'audio', 'text', 'effect'])

function assertSafeValue(value: unknown, field: string, depth = 0): void {
  if (depth > 16) throw invalidField(field, 'nested at most 16 levels', value)
  if (typeof value === 'number' && !Number.isFinite(value)) throw invalidField(field, 'a finite number', value)
  if (typeof value === 'string' && value.length > 1_000_000) throw invalidField(field, 'a string of at most 1000000 characters', value)
  if (Array.isArray(value)) {
    if (value.length > 100_000) throw invalidField(field, 'an array of at most 100000 items', value)
    value.forEach((item, index) => assertSafeValue(item, `${field}[${index}]`, depth + 1))
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        throw invalidField(field, 'an object without reserved properties', key)
      }
      assertSafeValue(item, `${field}.${key.length <= 80 ? key : '<long property>'}`, depth + 1)
    }
  }
}

function assertCommand(value: unknown): asserts value is AgentCommand {
  const op = isRecord(value) ? value.op : undefined
  assertSafeValue(value, typeof op === 'string' && /^[A-Za-z]{1,40}$/.test(op) ? op : 'command')
  if (typeof value !== 'object' || value === null || typeof (value as { op?: unknown }).op !== 'string') {
    throw invalidField('command.op', 'a command name string', op)
  }
  const command = value as Record<string, unknown>
  const invalid = (field: string, expected: string) => invalidField(`${command.op}.${field}`, expected, command[field])
  const finite = (field: string, optional = false): void => {
    if (optional && command[field] === undefined) return
    if (typeof command[field] !== 'number' || !Number.isFinite(command[field])) throw invalid(field, 'a finite number')
  }
  const string = (field: string, optional = false): void => {
    if (optional && command[field] === undefined) return
    if (typeof command[field] !== 'string') throw invalid(field, 'a string')
  }
  switch (command.op) {
    case 'addAsset':
      if (typeof command.asset !== 'object' || command.asset === null) throw invalid('asset', 'an object')
      break
    case 'addMedia':
      string('assetId'); finite('at', true); string('trackId', true)
      string('ref', true)
      if (typeof command.at === 'number' && command.at < 0) throw invalid('at', '>= 0 seconds')
      break
    case 'addColor':
      if (!isSolidColor(command.color)) throw invalid('color', 'a #RRGGBB color')
      finite('at', true); finite('duration'); string('trackId', true); string('ref', true)
      if ((command.at as number) < 0) throw invalid('at', '>= 0 seconds')
      if ((command.duration as number) <= 0) throw invalid('duration', '> 0 seconds')
      break
    case 'freezeFrame':
      string('clipId'); finite('at'); finite('duration'); finite('start', true); string('ref', true)
      break
    case 'addText':
      string('text'); finite('at'); finite('duration', true)
      string('ref', true); string('speaker', true)
      if ((command.at as number) < 0) throw invalid('at', '>= 0 seconds')
      if (typeof command.duration === 'number' && command.duration <= 0) throw invalid('duration', '> 0 seconds')
      break
    case 'split':
      string('clipId'); finite('at', true)
      if (command.times !== undefined) {
        if (!Array.isArray(command.times)) throw invalid('times', 'an array of finite numbers')
        const times = command.times
        const index = times.findIndex((item, index) => index in times && !Number.isFinite(item))
        if (index >= 0) throw invalidField(`split.times[${index}]`, 'a finite number', command.times[index])
      }
      break
    case 'remove': case 'detachAudio': case 'duplicate': string('clipId'); break
    case 'move':
      string('clipId'); finite('start')
      if ((command.start as number) < 0) throw invalid('start', '>= 0 seconds')
      string('trackId', true)
      if (
        command.collision !== undefined &&
        !['reject', 'overwrite', 'insert', 'stack', 'swap'].includes(String(command.collision))
      ) throw invalid('collision', 'one of reject, overwrite, insert, stack, swap')
      if (command.includeLinked !== undefined && typeof command.includeLinked !== 'boolean') {
        throw invalid('includeLinked', 'a boolean')
      }
      break
    case 'update':
      string('clipId')
      if (!isRecord(command.patch)) throw invalid('patch', 'an object')
      break
    case 'addEffect':
      string('ref', true)
      if (!EFFECT_TYPES.has(command.type as EffectType)) throw invalid('type', `one of ${[...EFFECT_TYPES].join(', ')}`)
      if (command.region !== undefined) {
        if (command.type !== 'blur') throw invalid('type', 'blur when region is provided')
        const issue = rectangleIssue(command.region, 'addEffect.region', true)
        if (issue) throw new InputError(issue)
      }
      finite('at', true); finite('duration', true); finite('intensity', true); finite('freq', true)
      if ((command.at as number) < 0) throw invalid('at', '>= 0 seconds')
      if ((command.duration as number) <= 0) throw invalid('duration', '> 0 seconds')
      if ((command.intensity as number) < 0 || (command.intensity as number) > 1) throw invalid('intensity', 'in the range [0, 1]')
      if ((command.freq as number) < 0) throw invalid('freq', '>= 0 Hz')
      break
    case 'removeTimeRanges':
      if (!Array.isArray(command.ranges)) throw invalid('ranges', 'an array of { start, end } objects')
      command.ranges.forEach((range: TimeRange, index) => {
        const path = `removeTimeRanges.ranges[${index}]`
        if (typeof range !== 'object' || range === null) throw invalidField(path, 'a { start, end } object', range)
        if (!Number.isFinite(range.start) || range.start < 0) throw invalidField(`${path}.start`, 'a finite number >= 0', range.start)
        if (!Number.isFinite(range.end) || range.end <= range.start) throw invalidField(`${path}.end`, `a finite number > ${range.start}`, range.end)
      })
      break
    case 'addTrack': if (!TRACK_KINDS.has(command.kind as TrackKind)) throw invalid('kind', `one of ${[...TRACK_KINDS].join(', ')}`); break
    case 'setPlayhead': finite('t'); if ((command.t as number) < 0) throw invalid('t', '>= 0 seconds'); break
    case 'select': if (command.clipId !== null) string('clipId'); break
    case 'setProjectName': string('name'); break
    case 'setDoc': if (typeof command.doc !== 'object' || command.doc === null) throw invalid('doc', 'a project object'); break
    case 'replaceDoc': if (typeof command.doc !== 'object' || command.doc === null) throw invalid('doc', 'a project object'); break
    case 'markSaved': string('path'); break
    case 'addSfx':
      string('assetId'); finite('at'); finite('volume', true)
      string('ref', true)
      if ((command.at as number) < 0) throw invalid('at', '>= 0 seconds')
      if ((command.volume as number) < 0) throw invalid('volume', '>= 0')
      break
    case 'undo': case 'redo': break
    default: throw invalidField('command.op', 'a supported command name (see GET /capabilities)', command.op)
  }
}

function snapshot(commandResults?: CommandResult[], recoveryId?: string) {
  const s = useEditorStore.getState()
  return {
    doc: s.doc,
    playhead: s.playhead,
    selectedClipId: s.selectedClipId,
    duration: projectDuration(s.doc),
    dirty: s.doc !== s.savedDoc,
    target: getDocumentTarget(),
    ...(commandResults ? { commandResults } : {}),
    ...(recoveryId ? { recoveryId } : {})
  }
}

interface ClipPlacement {
  clipId: string
  trackId: string
  start: number
}

interface CommandResult extends Partial<ClipPlacement> {
  applied: boolean
  reason?: string
  // `update` reports the final window; `move` reports the destination track.
  actual?: { start: number; end?: number; trackId?: string } | null
  createdClips?: ClipPlacement[]
}

class CommandRejected extends InputError {
  constructor(error: InputError, readonly result: CommandResult) { super(error.issue) }
}

class BatchRejected extends Error {
  readonly details: { index: number; op?: string; commandResults: CommandResult[] } & Partial<ValidationIssue>

  constructor(index: number, commands: AgentCommand[], cause: unknown, ranEarlier: boolean) {
    super(cause instanceof Error ? cause.message : String(cause))
    const failed = cause instanceof CommandRejected ? cause.result : undefined
    this.details = {
      index,
      ...(cause instanceof InputError ? cause.issue : {}),
      ...(typeof commands[index]?.op === 'string' && /^[A-Za-z]{1,40}$/.test(commands[index].op) ? { op: commands[index].op } : {}),
      commandResults: Array.from({ length: commands.length }, (_, i) => {
        if (i === index) return { applied: false, reason: this.message, ...failed }
        return { applied: false, reason: i < index && ranEarlier ? 'rolled_back' : 'not_run' }
      })
    }
  }
}

function placement(clipId: string): ClipPlacement {
  const result = findClip(useEditorStore.getState().doc, clipId)
  if (!result) throw new Error(`Clip not found: ${clipId}`)
  return { clipId, trackId: result.trackId, start: result.clip.start }
}

function createdClips(before: ProjectDocument): ClipPlacement[] {
  const existing = new Set(before.tracks.flatMap(track => track.clips.map(clip => clip.id)))
  return useEditorStore.getState().doc.tracks.flatMap(track => track.clips
    .filter(clip => !existing.has(clip.id))
    .map(clip => ({ clipId: clip.id, trackId: track.id, start: clip.start })))
}

function creation(before: ProjectDocument, clipId?: string, requestedStart?: number, ref?: string): CommandResult {
  const created = createdClips(before)
  const placed = clipId ? created.find(item => item.clipId === clipId) : created[0]
  if (!placed) throw new Error('No clip was created')
  if (ref !== undefined) {
    const store = useEditorStore.getState()
    const origin = findClip(store.doc, placed.clipId)?.clip.origin
    if (origin) store.updateClip(placed.clipId, { origin: { ...origin, ref } })
  }
  return {
    applied: true,
    ...placed,
    createdClips: created,
    ...(requestedStart !== undefined && Math.abs(placed.start - requestedStart) > 1e-6
      ? { reason: 'relocated_to_free_slot' }
      : {})
  }
}

function runCommand(cmd: AgentCommand, cutSequenceId?: string | null): CommandResult {
  const st = useEditorStore.getState()
  switch (cmd.op) {
    case 'addAsset':
      st.addAsset(cmd.asset)
      break
    case 'addMedia': {
      const asset = st.doc.assets.find((a) => a.id === cmd.assetId)
      if (!asset) throw invalidField(`${cmd.op}.assetId`, 'an existing asset ID', cmd.assetId)
      const { trackKind, clip } = makeClipForAsset(asset, cmd.at ?? st.playhead)
      const track = cmd.trackId
        ? st.doc.tracks.find((t) => t.id === cmd.trackId)
        : st.doc.tracks.find((t) => t.kind === trackKind)
      if (!track) throw invalidField('addMedia.trackId', `an existing ${trackKind} track ID`, cmd.trackId)
      if (track.kind !== trackKind) throw invalidField('addMedia.trackId', `a ${trackKind} track ID (current kind: ${track.kind})`, track.id)
      if (track.locked) throw invalidField(`${cmd.op}.trackId`, 'an unlocked track ID', track.id)
      st.addClip(track.id, clip)
      return creation(st.doc, clip.id, clip.start, cmd.ref)
    }
    case 'addColor': {
      const at = cmd.at ?? st.playhead
      const track = cmd.trackId ? st.doc.tracks.find(track => track.id === cmd.trackId) : st.doc.tracks.find(track => track.kind === 'video')
      if (track?.kind !== 'video' || track.locked) {
        throw invalidField('addColor.trackId', 'an existing, unlocked video track ID', track?.id ?? cmd.trackId)
      }
      if (!Number.isFinite(at + cmd.duration) || at + cmd.duration <= at) throw invalidField('addColor.duration', `a positive duration whose sum with at (${at}) is finite and greater than at`, cmd.duration)
      return creation(st.doc, st.addColor(cmd.color, at, cmd.duration, cmd.trackId), at, cmd.ref)
    }
    case 'freezeFrame':
      try {
        return creation(st.doc, st.freezeFrame(cmd.clipId, cmd.at, cmd.duration, cmd.start), cmd.start, cmd.ref)
      } catch (error) {
        if (error instanceof InputError) throw new InputError(error.issue)
        throw error
      }
    case 'addText': {
      const clip = makeTextClip(cmd.at, cmd.text)
      if (cmd.duration) clip.end = cmd.at + cmd.duration
      if (cmd.style !== undefined) {
        if (!isRecord(cmd.style)) throw invalidField('addText.style', 'an object', cmd.style)
        clip.style = mergeTextStyle(clip.style, cmd.style)
        const issue = textStyleIssue(clip.style, 'addText.style')
        if (issue) throw new InputError(issue)
      }
      if (cmd.animIn) clip.animIn = cmd.animIn
      if (cmd.animOut) clip.animOut = cmd.animOut
      clip.source = cmd.source ?? 'agent'
      clip.speaker = cmd.speaker
      clip.words = cmd.words
      const track = st.doc.tracks.find((t) => t.kind === 'text')
      if (!track) throw invalidField('addText.trackId', 'an existing unlocked text track', undefined)
      if (track.locked) throw invalidField(`${cmd.op}.trackId`, 'an unlocked track ID', track.id)
      st.addClip(track.id, clip)
      return creation(st.doc, clip.id, clip.start, cmd.ref)
    }
    case 'split': {
      const found = findClip(st.doc, cmd.clipId)
      if (!found) throw invalidField(`${cmd.op}.clipId`, 'an existing clip ID', cmd.clipId)
      const times = cmd.times ?? (cmd.at !== undefined ? [cmd.at] : [])
      if (times.length === 0) throw invalidField('split.times', 'a non-empty array or a single time via split.at', cmd.times)
      const cuts = [...new Set(times)].sort((a, b) => a - b)
      const end = clipTimelineEnd(found.clip)
      const outside = times.findIndex(time => time <= found.clip.start || time >= end)
      if (outside >= 0) {
        throw invalidField(cmd.times ? `split.times[${outside}]` : 'split.at',
          `inside clip ${JSON.stringify(cmd.clipId)} (strictly between ${found.clip.start} and ${end} seconds)`, times[outside])
      }
      let tailId = cmd.clipId
      for (const time of cuts) {
        const current = useEditorStore.getState()
        current.split(tailId, time)
        const next = useEditorStore.getState().doc
        if (next === current.doc) throw invalidField('split.clipId', 'a splittable clip on unlocked tracks', tailId)
        const track = next.tracks.find(track => track.id === found.trackId)!
        // The split operator inserts the right piece immediately after its left piece.
        tailId = track.clips[track.clips.findIndex(clip => clip.id === tailId) + 1].id
      }
      return creation(st.doc)
    }
    case 'remove':
      if (!findClip(st.doc, cmd.clipId)) throw invalidField(`${cmd.op}.clipId`, 'an existing clip ID', cmd.clipId)
      if (cmd.ripple) {
        const reason = st.rippleRemove(cmd.clipId)
        if (reason !== 'removed') {
          throw new CommandRejected(invalidField('remove.clipId',
            `a clip that can be ripple-removed across unlocked tracks while preserving linked timing (${reason})`, cmd.clipId), { applied: false, reason })
        }
        return { applied: true, reason }
      }
      st.remove(cmd.clipId)
      if (st.doc === useEditorStore.getState().doc) throw invalidField('remove.clipId', 'a clip on unlocked tracks', cmd.clipId)
      break
    case 'move': {
      const { doc: _doc, ...feedback } = st.move(cmd.clipId, cmd.start, {
        trackId: cmd.trackId,
        collision: cmd.collision,
        includeLinked: cmd.includeLinked
      })
      if (!feedback.applied) {
        const { reason } = feedback
        const error = reason === 'clip-not-found' ? invalidField('move.clipId', 'an existing clip ID', cmd.clipId) :
          reason === 'track-not-found' || reason === 'incompatible-track' || reason === 'locked-track'
            ? invalidField('move.trackId', `an existing, unlocked track compatible with the source clip (${reason})`, feedback.requested.trackId)
            : reason === 'incompatible-link' ? invalidField('move.includeLinked', 'compatible with linked audio/video timing', cmd.includeLinked)
              : invalidField('move.start', `a destination where the ${feedback.requested.collision} policy can apply (${reason})`, cmd.start)
        throw new CommandRejected(error, feedback)
      }
      const actual = placement(cmd.clipId)
      return { ...feedback, ...actual, reason: Math.abs(actual.start - cmd.start) > 1e-6 ? 'relocated' : feedback.reason }
    }
    case 'update': {
      const found = findClip(st.doc, cmd.clipId)
      if (!found) throw invalidField(`${cmd.op}.clipId`, 'an existing clip ID', cmd.clipId)
      const track = st.doc.tracks.find(track => track.id === found.trackId)!
      if (track.locked) throw invalidField(`${cmd.op}.trackId`, 'an unlocked track ID', track.id)
      const target = found.clip
      if ('color' in cmd.patch && (track.kind !== 'video' || !('assetId' in target) ||
        st.doc.assets.find(asset => asset.id === target.assetId)?.type !== 'color')) {
        throw invalidField('update.patch.color', 'provided only for a solid color clip', cmd.patch.color)
      }
      const { applied, reason, actual } = st.updateClip(cmd.clipId, clipPatch(track.kind, found.clip, cmd.patch))
      if (!applied && reason !== 'no-change') {
        const patch = cmd.patch as Record<string, unknown>
        const timingField = ['start', 'speed', 'end', 'outPoint', 'inPoint'].find(key => key in patch) ?? 'start'
        const sourceField = 'outPoint' in patch ? 'outPoint' : 'inPoint'
        const timingIssues: Partial<Record<ClipEditReason, [string, string]>> = {
          'invalid-start': ['start', 'a finite start time >= 0'],
          'invalid-end': 'end' in patch
            ? ['end', `a finite end time greater than start (${patch.start ?? target.start})`]
            : ['start', `a finite start time before the clip end (${clipTimelineEnd(target)})`],
          'invalid-source-range': [sourceField, 'part of a source window with 0 <= inPoint < outPoint within the source duration'],
          'invalid-speed': ['speed', 'in the range (0, 100]'],
          'image-speed': ['speed', '1 for a still clip'],
          'incompatible-link': [timingField, 'compatible with linked audio/video timing'],
          collision: [timingField, 'compatible with a free clip window on the affected tracks']
        }
        const issue = timingIssues[reason]
        const error = issue
          ? invalidField(`update.patch.${issue[0]}`, issue[1], patch[issue[0]])
          : invalidField('update.clipId', `an editable clip (${reason})`, cmd.clipId)
        throw new CommandRejected(error, { applied: false, reason })
      }
      const placed = placement(cmd.clipId)
      const requestedStart = cmd.patch.start ?? found.clip.start
      const relocated = Math.abs(placed.start - requestedStart) > 1e-6
      return { applied, ...placed, actual, reason: relocated ? 'relocated_to_free_slot' : reason }
    }
    case 'detachAudio':
      st.detachAudio(cmd.clipId)
      if (st.doc === useEditorStore.getState().doc) {
        throw invalidField('detachAudio.clipId', 'an editable video clip with detachable audio', cmd.clipId)
      }
      return creation(st.doc)
    case 'addEffect':
      st.addEffect(
        { type: cmd.type, intensity: cmd.intensity, freq: cmd.freq, region: cmd.region },
        cmd.at,
        cmd.duration
      )
      return creation(st.doc, useEditorStore.getState().selectedClipId ?? undefined, cmd.at ?? st.playhead, cmd.ref)
    case 'removeTimeRanges':
      st.removeRanges(cmd.ranges, cutSequenceId)
      if (st.doc === useEditorStore.getState().doc) throw invalidField('removeTimeRanges.ranges', 'time ranges that intersect editable clips', cmd.ranges)
      break
    case 'duplicate':
      st.duplicate(cmd.clipId)
      if (st.doc === useEditorStore.getState().doc) {
        throw invalidField('duplicate.clipId', 'an existing clip that can be duplicated on its track', cmd.clipId)
      }
      return creation(st.doc, useEditorStore.getState().selectedClipId ?? undefined)
    case 'addTrack':
      st.addTrack(cmd.kind)
      return { applied: true, trackId: useEditorStore.getState().doc.tracks.find(track =>
        !st.doc.tracks.some(previous => previous.id === track.id))?.id }
    case 'setPlayhead':
      st.setPlayhead(cmd.t)
      break
    case 'select':
      if (cmd.clipId !== null && !findClip(st.doc, cmd.clipId)) throw invalidField(`${cmd.op}.clipId`, 'an existing clip ID', cmd.clipId)
      st.select(cmd.clipId)
      break
    case 'setProjectName':
      st.setProjectName(cmd.name)
      break
    case 'replaceDoc':
      // Used for dry runs only. Live replacement first preserves recovery.
      st.replaceDoc(cmd.doc)
      break
    case 'markSaved':
      if (cmd.expectedSession !== undefined && cmd.expectedSession !== st.documentSession) {
        throw new EditorConflict('revision_conflict', 'The project session changed while saving.')
      }
      st.markSaved(cmd.path, cmd.writtenDoc, cmd.expectedSession)
      break
    // Short sound effect at a timeline position, on an SFX-only audio track
    // (found or created) so it never collides with — or displaces — the main
    // audio. Used for cut whooshes.
    case 'addSfx': {
      const asset = st.doc.assets.find((a) => a.id === cmd.assetId)
      if (!asset) throw invalidField(`${cmd.op}.assetId`, 'an existing asset ID', cmd.assetId)
      let track = [...st.doc.tracks]
        .reverse()
        .find(
          (t) => t.kind === 'audio' && !t.locked && t.clips.every((c) => c.assetId === cmd.assetId)
        )
      if (!track) {
        st.addTrack('audio')
        const audios = useEditorStore.getState().doc.tracks.filter((t) => t.kind === 'audio')
        track = audios[audios.length - 1]
      }
      const id = genId('sfx')
      useEditorStore.getState().addClip(track.id, {
        id,
        assetId: cmd.assetId,
        start: cmd.at,
        inPoint: 0,
        outPoint: asset.duration,
        volume: cmd.volume ?? 1,
        muted: false
      })
      return creation(st.doc, id, cmd.at, cmd.ref)
    }
    case 'undo':
      st.undo()
      if (st.doc === useEditorStore.getState().doc) throw invalidField('undo.op', 'used with an available undo step', cmd.op)
      break
    case 'redo':
      st.redo()
      if (st.doc === useEditorStore.getState().doc) throw invalidField('redo.op', 'used with an available redo step', cmd.op)
      break
    default:
      throw invalidField('command.op', 'a supported command name (see GET /capabilities)', (cmd as { op?: string }).op)
  }
  return { applied: true }
}

interface CommandBatch {
  commands: AgentCommand[]
  force?: boolean
  origin?: unknown
  expectedTarget?: DocumentTarget
}

function batchOrigin(value: unknown): ClipOrigin {
  if (value === undefined) return { by: 'agent' }
  if (!isRecord(value)) throw invalidField('origin', 'an object with optional batch and label fields', value)
  for (const [key, item] of Object.entries(value)) {
    if (!['batch', 'label'].includes(key)) throw invalidField('origin', 'an object with only batch and label fields', key)
    if (typeof item !== 'string' || item.length > 512) {
      throw invalidField(`origin.${key}`, 'a string of at most 512 characters', item)
    }
  }
  return { by: 'agent', ...value }
}

function runBatch(commands: AgentCommand[], origin: ClipOrigin, preview = false, cutSequenceId?: string | null): ReturnType<typeof snapshot> {
  const previous = useEditorStore.getState()
  const historyOnly = commands.every(command => command.op === 'undo' || command.op === 'redo')
  const results: CommandResult[] = []
  let succeeded = false
  if (!historyOnly) previous.beginGesture()
  try {
    return withClipOrigin(origin, () => {
      for (const command of commands) results.push(runCommand(command, cutSequenceId))
      const field = commands.length === 1 ? `${commands[0].op}.result.doc` : 'commands.result.doc'
      const issue = projectDocumentIssue(useEditorStore.getState().doc, field)
      if (issue) throw new InputError(issue)
      if (!historyOnly) useEditorStore.getState().endGesture()
      const result = snapshot(results)
      succeeded = true
      return result
    })
  } catch (error) {
    if (error instanceof EditorConflict) throw error
    const index = Math.min(results.length, commands.length - 1)
    const cause = error instanceof InputError || !(error instanceof Error) ? error :
      invalidField(`${commands[index].op}.result`, 'a successful edit', error.message)
    throw new BatchRejected(index, commands, cause, true)
  } finally {
    if (preview || !succeeded) {
      useEditorStore.setState(previous, true)
    }
  }
}

interface SilenceEdits {
  expectedTarget: DocumentTarget
  ranges: TimeRange[]
  transition?: number
  sfx?: { asset: Asset; volume: number }
}

function applySilenceEdits({ expectedTarget, ranges, transition, sfx }: SilenceEdits) {
  assertDocumentTarget(expectedTarget)
  if (!ranges.length) return { seams: [], durationAfter: projectDuration(useEditorStore.getState().doc) }
  const previous = useEditorStore.getState()
  const origin: ClipOrigin = { by: 'agent' }
  if (previous.gestureBase) throw new EditorConflict('revision_conflict', 'A timeline gesture is in progress.')
  const seams = collapsedSeams(ranges).filter(seam => seam > 0.01)
  try {
    const cut = runBatch([{ op: 'removeTimeRanges', ranges }], origin, false, expectedTarget.sequenceId)
    const dress: AgentCommand[] = []
    if (transition) {
      const video = cut.doc.tracks.find(track => track.kind === 'video')
      for (const seam of seams) {
        const tail = video?.clips.find(clip => (clip.sequenceId ?? null) === expectedTarget.sequenceId &&
          Math.abs(clip.start - seam) < 0.02)
        if (tail) dress.push({
          op: 'update', clipId: tail.id, patch: { transitionIn: { type: 'dissolve', duration: transition } }
        })
      }
    }
    if (sfx && seams.length) {
      dress.push({ op: 'addAsset', asset: sfx.asset })
      for (const seam of seams) dress.push({
        op: 'addSfx', assetId: sfx.asset.id,
        at: Math.max(0, seam - sfx.asset.duration / 2), volume: sfx.volume
      })
    }
    // Preserve the existing two undo steps while committing both synchronously.
    const final = dress.length ? runBatch(dress, origin) : cut
    return { seams, durationAfter: final.duration }
  } catch (error) {
    useEditorStore.setState(previous, true)
    throw error
  }
}

export async function handleAgentAction(
  action: string,
  payload: unknown,
  onProgress?: (message: string) => void,
  signal?: AbortSignal
): Promise<unknown> {
  if (action === 'getDoc') return snapshot()
  // Subtitle macros (local Whisper). 'transcribe' is read-only; 'autoSubtitles'
  // applies everything as one undo step (gesture managed inside the helper).
  if (action === 'transcribe') {
    const p = (payload ?? {}) as Parameters<typeof transcribeClips>[2] & { clipId?: string }
    return {
      segments: await transcribeClips(p.clipId, onProgress, { ...p, signal })
    }
  }
  if (action === 'autoSubtitles') {
    const p = (payload ?? {}) as Parameters<typeof runAutoSubtitles>[0]
    const result = await runAutoSubtitles({ ...p, onStatus: onProgress, signal, by: 'agent' })
    return { ...result, ...(snapshot() as object) }
  }
  if (action === 'planAutoSubtitles') {
    const options = (payload ?? {}) as Parameters<typeof planAutoSubtitles>[0]
    return planAutoSubtitles({ ...options, onStatus: onProgress, signal })
  }
  if (action === 'applyAutoSubtitles') {
    signal?.throwIfAborted()
    const result = applyAutoSubtitles(payload as Parameters<typeof applyAutoSubtitles>[0], 'agent')
    return { ...result, ...snapshot() }
  }
  if (action === 'removeSilenceEdits') {
    signal?.throwIfAborted()
    return applySilenceEdits(payload as SilenceEdits)
  }
  if (action === 'apply' || action === 'preview') {
    const batch = (payload ?? {}) as CommandBatch
    const { commands } = batch
    if (!Array.isArray(commands) || commands.length === 0) {
      throw invalidField(`${action}.commands`, 'a non-empty array of commands', commands)
    }
    commands.forEach((command, index) => {
      try { assertCommand(command) } catch (error) {
        throw new BatchRejected(index, commands, error, false)
      }
    })
    // History-only commands run bare; edits batch into one undo step.
    const historyOnly = commands.every((c) => c.op === 'undo' || c.op === 'redo')
    const hasHistory = commands.some((c) => c.op === 'undo' || c.op === 'redo')
    if (hasHistory && !historyOnly) throw invalidField('commands', 'all undo/redo commands or all edit commands', commands)
    if (commands.length > 1 && commands.some((c) => c.op === 'setDoc' || c.op === 'replaceDoc' || c.op === 'markSaved')) {
      throw invalidField('commands', 'exactly one command when using setDoc, replaceDoc or markSaved', commands)
    }
    if (batch.expectedTarget) assertDocumentTarget(batch.expectedTarget)
    signal?.throwIfAborted()
    const preview = action === 'preview'
    const origin = batchOrigin(batch.origin)
    const first = commands[0]
    if (first.op === 'setDoc' || first.op === 'replaceDoc') {
      if (preview) {
        const previous = useEditorStore.getState()
        try {
          assertCanReplaceProject(first.doc, previous.doc !== previous.savedDoc, batch.force)
        } catch (error) {
          if (!(error instanceof EditorConflict)) {
            const issue = projectDocumentIssue(first.doc, `${first.op}.doc`)
            if (issue) throw new InputError(issue)
          }
          throw error
        }
        try {
          if (first.op === 'setDoc') previous.setDoc(first.doc)
          else previous.replaceDoc(first.doc)
          return snapshot([{ applied: true }])
        } finally {
          useEditorStore.setState(previous, true)
        }
      }
      try {
        const recoveryId = await replaceProject(first.doc, {
          force: batch.force === true,
          expected: batch.expectedTarget,
          undoable: first.op === 'replaceDoc',
          path: first.op === 'setDoc' ? first.path : undefined
        })
        return snapshot([{ applied: true }], recoveryId)
      } catch (error) {
        if (!(error instanceof EditorConflict)) {
          const issue = projectDocumentIssue(first.doc, `${first.op}.doc`)
          if (issue) throw new InputError(issue)
        }
        throw error
      }
    }
    if (preview && (hasHistory || first.op === 'markSaved')) {
      throw invalidField('preview.commands', 'edit commands without undo, redo or markSaved', first.op)
    }
    if (!preview && first.op !== 'markSaved' && useEditorStore.getState().gestureBase) {
      throw new EditorConflict('revision_conflict', 'A timeline gesture is in progress.')
    }
    return runBatch(commands, origin, preview)
  }
  throw invalidField('agent.action', 'a supported renderer action', action)
}

let disposer: (() => void) | null = null

export function initAgentBridge(): () => void {
  disposer?.()
  const calls = new Map<string, AbortController>()
  disposer = window.api.onAgentRequest(({ id, action, payload }) => {
    if (action === 'cancelRequest') {
      calls.get(String(payload))?.abort()
      return
    }
    const controller = new AbortController()
    calls.set(id, controller)
    void handleAgentAction(action, payload, (message) => window.api.agentProgress({ id, message }), controller.signal)
      .then((result) => window.api.agentResponse({ id, ok: true, result }))
      .catch((e: unknown) =>
        window.api.agentResponse({
          id,
          ok: false,
          error: e instanceof InputError ? new InputError(e.issue).message : e instanceof Error ? e.message : String(e),
          ...(e instanceof EditorConflict ? { code: e.code } : {}),
          ...(e instanceof BatchRejected ? { code: 'command_not_applied', details: e.details } : {}),
          ...(e instanceof InputError ? { details: e.issue } : {})
        })
      )
      .finally(() => { calls.delete(id) })
  })
  return disposer
}
