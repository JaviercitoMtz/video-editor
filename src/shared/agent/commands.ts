import type {
  AnyClip, Asset, ClipEffect, ProjectDocument, SubtitleWord, TextAnimIn, TextAnimOut, TextMotionPoint, TextSource, TextStyle, TrackKind
} from '../types/document'
import type { TimeRange } from '../document/ops'
import { defaultEffectIntensity, EFFECTS } from '../document/effects'
import { ATTRIBUTE_GROUPS, type AttributeGroup } from '../document/attributes'
import { TEXT_PRESETS } from '../subtitles/text-presets'
import { TITLE_TEMPLATES } from '../subtitles/title-templates'
import { transcriptCutMessages } from '../subtitles/transcript-editing'
import { MAX_TRACKING_SECONDS, TRACKING_PLACEMENTS } from '../document/motion-tracking'
import { MAX_SYNC_CAMERAS, SYNC_SECONDS } from '../types/multicam-sync'
import { MAX_SUBTITLE_CHARS, MAX_SUBTITLE_CUES, type SubtitleFormat } from '../subtitles/files'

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
      trackId?: string
      preset?: string
      template?: string
      style?: Partial<TextStyle>
      animIn?: TextAnimIn
      animOut?: TextAnimOut
      animInDuration?: number
      animOutDuration?: number
      karaoke?: boolean
      source?: TextSource
      speaker?: string
      words?: SubtitleWord[]
      motionPath?: TextMotionPoint[]
      ref?: string
    }
  | { op: 'importSubtitles'; format: SubtitleFormat; content: string; at?: number; preset?: string }
  | { op: 'pasteAttributes'; sourceClipId: string; clipIds: string[]; groups: AttributeGroup[] }
  | { op: 'cutTranscript'; anchor?: number; focus?: number; range?: TimeRange }
  | { op: 'createMulticam'; clipIds: string[]; offsets?: Record<string, number> }
  | { op: 'cutMulticam'; groupId?: string; clipId?: string; angle: number; at: number }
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
  | ({ op: 'addEffect'; at?: number; duration?: number; ref?: string } & ClipEffect)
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

// markSaved and setDoc.path are internal IPC only. Every other operation and
// field (including optional ones) must appear with the correct requirement.
type PublicCommand = Exclude<AgentCommand, { op: 'markSaved' }>
type CommandFields<C> = {
  [K in Exclude<keyof C, 'op' | (C extends { op: 'setDoc' } ? 'path' : never)>]-?:
    undefined extends C[K] ? 'optional' : 'required'
}
type OperationCatalog = { [C in PublicCommand as C['op']]: CommandFields<C> }

const operations = {
  addAsset: { asset: 'required' },
  addMedia: { assetId: 'required', at: 'optional', trackId: 'optional', ref: 'optional' },
  addColor: { color: 'required', at: 'optional', duration: 'required', trackId: 'optional', ref: 'optional' },
  freezeFrame: { clipId: 'required', at: 'required', duration: 'required', start: 'optional', ref: 'optional' },
  addText: {
    text: 'required', at: 'required', duration: 'optional', trackId: 'optional', template: 'optional',
    preset: 'optional', style: 'optional', animIn: 'optional', animOut: 'optional', animInDuration: 'optional',
    animOutDuration: 'optional', karaoke: 'optional', source: 'optional', speaker: 'optional', words: 'optional',
    motionPath: 'optional', ref: 'optional'
  },
  importSubtitles: { format: 'required', content: 'required', at: 'optional', preset: 'optional' },
  pasteAttributes: { sourceClipId: 'required', clipIds: 'required', groups: 'required' },
  cutTranscript: { anchor: 'optional', focus: 'optional', range: 'optional' },
  createMulticam: { clipIds: 'required', offsets: 'optional' },
  cutMulticam: { groupId: 'optional', clipId: 'optional', angle: 'required', at: 'required' },
  split: { clipId: 'required', at: 'optional', times: 'optional' },
  remove: { clipId: 'required', ripple: 'optional' },
  move: { clipId: 'required', start: 'required', trackId: 'optional', collision: 'optional', includeLinked: 'optional' },
  update: { clipId: 'required', patch: 'required' },
  detachAudio: { clipId: 'required' },
  addEffect: {
    type: 'required', at: 'optional', duration: 'optional', intensity: 'optional', freq: 'optional',
    intensityKeyframes: 'optional', region: 'optional', ref: 'optional'
  },
  removeTimeRanges: { ranges: 'required' },
  duplicate: { clipId: 'required' },
  addTrack: { kind: 'required' },
  setPlayhead: { t: 'required' },
  select: { clipId: 'required' },
  setProjectName: { name: 'required' },
  setDoc: { doc: 'required' },
  replaceDoc: { doc: 'required' },
  addSfx: { assetId: 'required', at: 'required', volume: 'optional', ref: 'optional' },
  undo: {},
  redo: {}
} satisfies OperationCatalog

export const MAX_COMMANDS = 1000

export const COMMAND_CATALOG = {
  operations,
  batch: {
    minCommands: 1, maxCommands: MAX_COMMANDS,
    fields: ['commands', 'dryRun', 'expectedRevision', 'expectedSequenceId', 'idempotencyKey', 'origin', 'force'],
    standalone: ['setDoc', 'replaceDoc'],
    historyOnly: ['undo', 'redo'],
    previewUnsupported: ['undo', 'redo'],
    originFields: ['batch', 'label'],
    idempotencyKeyLength: { min: 1, max: 200 }
  },
  effects: EFFECTS.map(({ type, label, pixel }) => ({
    type, label, perClip: !pixel, timeline: true, region: type === 'blur', defaultIntensity: defaultEffectIntensity(type)
  })),
  region: {
    type: 'blur', modes: ['blur', 'pixelate'], shapes: ['rectangle', 'ellipse'], intensityKeyframes: false,
    keyframeFields: ['t', 'x', 'y', 'width', 'height'], time: 'clip-relative seconds', interpolation: 'linear'
  },
  attributes: {
    groups: ATTRIBUTE_GROUPS.map(({ id, kinds, fields }) => ({ id, kinds, fields })),
    sameTrackKind: true, retimeKeyframes: true, regionalEffects: false
  },
  transcript: {
    endpoint: '/transcript', cutOperation: 'cutTranscript', selection: 'inclusive zero-based indices in units',
    precision: ['word', 'segment'], activeSequenceOnly: true, ripple: true,
    rejectionReasons: Object.keys(transcriptCutMessages).filter(key => key !== 'revision_conflict'),
    input: 'anchor with optional focus, or range {start,end} in timeline seconds',
    preview: 'renderPreview.transcriptCut uses the same selection and post-cut from/to',
    temporary: '/transcribe', sources: ['clipId', 'sourceTrackId']
  },
  multicam: {
    create: 'createMulticam', cut: 'cutMulticam', cutTarget: 'groupId or clipId',
    angleOrder: 'video tracks in document order, starting at 1', followsLinkedAudio: true,
    offsets: 'source seconds by video clip ID, presence requests common trim',
    syncJob: 'syncMulticam', syncMaxCameras: MAX_SYNC_CAMERAS, syncMaxSeconds: SYNC_SECONDS
  },
  tracking: {
    job: 'trackMotion', targets: ['text', 'region', 'overlay'], placements: TRACKING_PLACEMENTS,
    required: ['clipId', 'bounds'], optional: ['at', 'duration', 'placement', 'expectedSequenceId', 'expectedRevision'],
    bounds: ['x', 'y', 'width', 'height'], time: 'timeline seconds', maxSeconds: MAX_TRACKING_SECONDS,
    apply: 'review result.points and result.lostAt before using result.patch with update'
  },
  subtitles: {
    formats: ['srt', 'vtt'], maxCharacters: MAX_SUBTITLE_CHARS, maxCues: MAX_SUBTITLE_CUES,
    importOperation: 'importSubtitles', newTrack: true, defaultOffset: 0,
    exportEndpoint: '/subtitles', exportQuery: ['format', 'trackId', 'includeTitles'],
    visibleTracksOnly: true, activeSequenceOnly: true, includeTitlesByDefault: false
  },
  text: {
    sources: Object.keys({ manual: true, transcription: true, subtitle: true, agent: true } satisfies Record<TextSource, true>),
    presets: TEXT_PRESETS.map(({ id, name }) => ({ id, name })),
    templates: TITLE_TEMPLATES,
    motionPath: { fields: ['t', 'dx', 'dy'], time: 'clip-relative seconds', units: 'normalized offsets from style' },
    precedence: ['template', 'preset', 'explicit'],
    animIn: Object.keys({ none: true, fade: true, pop: true, 'slide-up': true, typewriter: true, 'reel-title': true } satisfies Record<TextAnimIn, true>),
    animOut: Object.keys({ none: true, fade: true, pop: true, 'slide-down': true } satisfies Record<TextAnimOut, true>),
    styleFields: Object.keys({
      fontFamily: true, fontSize: true, fontWeight: true, color: true, background: true, bold: true,
      italic: true, uppercase: true, x: true, y: true, align: true, maxWidth: true, outlineColor: true,
      outlineWidth: true, shadowColor: true, shadowBlur: true, shadowOffsetX: true, shadowOffsetY: true, karaokeColor: true
    } satisfies Record<Exclude<keyof TextStyle, 'legacyFontSize' | 'legacyShadow'>, true>)
  }
}
