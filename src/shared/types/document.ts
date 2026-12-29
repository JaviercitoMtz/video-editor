// Timeline document model — the single source of truth for the editor.
// Both engines consume this: the live preview compositor and the ffmpeg export compiler.
// Extend the editor by adding a type here and handling it in both engines.

export interface CanvasSpec {
  width: number
  height: number
  fps: number
}

export type AssetType = 'video' | 'audio' | 'image' | 'color'

interface AssetMetadata {
  id: string
  name?: string
  folder?: string
  duration: number // seconds; 0 for still images
  width?: number
  height?: number
  hasAudio?: boolean
  fileSize?: number
  modifiedAt?: number
  // Source-viewer timings are absolute source seconds, including word times.
  transcript?: { start: number; end: number; text: string; words?: SubtitleWord[] }[]
  transcriptLanguage?: string
  transcriptThrough?: number
  sourceRanges?: { id: string; start: number; end: number; label: string; rating?: 'useful' | 'alternate' | 'discard' }[]
}

export interface FileAsset extends AssetMetadata {
  type: Exclude<AssetType, 'color'>
  path: string
  // Original video stream tags, using ffprobe names (e.g. smpte2084 for PQ).
  colorTransfer?: string
  colorPrimaries?: string
  colorSpace?: string
  // Lightweight copy for live preview. Export and analysis use the original.
  proxyPath?: string
}

export interface ColorAsset extends AssetMetadata {
  type: 'color'
  color: string // #RRGGBB; the generated source fills the project canvas
  path?: never
  proxyPath?: never
}

export type Asset = FileAsset | ColorAsset

export interface Transition {
  type: 'fade' | 'dissolve' | 'pop'
  duration: number // seconds
}

export interface ClipTransform {
  x: number // px offset from center
  y: number
  scale: number // 1 = fit canvas
  rotation: number // degrees
}

export type KeyframeEase = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out'

// Full snapshot of the animatable properties at one moment. Values hold
// before the first keyframe and after the last.
export interface Keyframe {
  t: number // seconds from clip start (timeline time)
  ease?: KeyframeEase // interpolation to the next keyframe, linear by default
  x: number
  y: number
  scale: number
  rotation: number
  opacity: number
}

// Procedural effect (YouTube-style shake, punch zoom, glitch, …). Evaluated
// per-frame from closed-form curves in shared/document/effects.ts — the same
// math runs in the preview (JS) and the export (ffmpeg expressions/filters).
// Motion effects compose on top of the static transform or keyframes; pixel
// effects (glitch/blur/flash) exist as timeline EffectClips over a range.
export type EffectType =
  | 'shake'
  | 'zoom-in'
  | 'zoom-out'
  | 'pulse'
  | 'wiggle'
  | 'spin'
  | 'glitch'
  | 'blur'
  | 'flash'
  | 'grayscale'
  | 'sepia'
  | 'invert'
  | 'vignette'
  | 'program-fade'

export interface ClipEffect {
  type: EffectType
  // A mask in program coordinates, applied after other FX and
  // before titles. Only timeline blur effects support a censorship region.
  region?: CensorshipRegion
  intensity?: number // 0..1 (default 1 for grayscale, sepia and invert, 0.5 otherwise)
  freq?: number // Hz (spin: revolutions/s); default per-effect, 0 = not periodic
  // Clip-relative intensity automation. The renderer interpolates this curve;
  // export compiles it into ffmpeg expressions (or short pixel-effect slices).
  intensityKeyframes?: ScalarKeyframe[]
}

export interface RegionBounds {
  x: number // normalized left edge, 0..1
  y: number // normalized top edge, 0..1
  width: number // normalized size, >0 and inside the canvas
  height: number
}

export interface RegionKeyframe extends RegionBounds {
  t: number // seconds from clip start
}

export interface CensorshipRegion extends RegionBounds {
  mode: 'blur' | 'pixelate'
  shape?: 'rectangle' | 'ellipse'
  keyframes?: RegionKeyframe[]
}

// Offset from the editable style anchor, in fractions of the program canvas.
export interface TextMotionPoint {
  rotation?: number
  t: number
  dx: number
  dy: number
}

export interface ScalarKeyframe {
  t: number
  value: number
}

export interface ColorAdjust {
  brightness?: number // -1..1, 0 = unchanged
  contrast?: number // -1..1, 0 = unchanged
  saturation?: number // 0..2, 1 = unchanged
  exposure?: number // stops, -3..3
  temperature?: number // -1 (cool) .. 1 (warm)
  tint?: number // -1 (green) .. 1 (magenta)
  vibrance?: number // -1..1
  gamma?: number // 0.1..3, 1 = unchanged
  curves?: ColorCurves
  lutPath?: string // optional .cube LUT; exact in export, approximated in preview
}

export interface ColorCurves {
  shadows: number // -1..1
  midtones: number // -1..1
  highlights: number // -1..1
}

export interface AudioEqualizer {
  low: number // dB, -18..18
  mid: number
  high: number
}

export interface AudioCompressor {
  enabled: boolean
  thresholdDb: number
  ratio: number
  attackMs: number
  releaseMs: number
  makeupDb: number
}

export interface AudioProcessing {
  pan?: number // -1 left .. 1 right
  equalizer?: AudioEqualizer
  noiseReduction?: number // 0..1
  compressor?: AudioCompressor
  normalize?: boolean
  targetLufs?: number // -24..-8
}

export interface Stabilization {
  enabled: boolean
  strength: number // 0..1
  smoothing: number // 0..1
}

export interface MulticamMembership {
  groupId: string
  segmentId: string
  angle: number
  active: boolean
}

export interface ClipOrigin {
  by: 'agent' | 'user'
  batch?: string
  label?: string
  ref?: string
  touchedByUser?: boolean
  // Set only by the owner in the editor UI after reviewing an agent clip.
  // Meaningful only with `by: 'agent'`; it keeps batch, label and ref intact.
  accepted?: boolean
}

export interface ClipRelations {
  origin?: ClipOrigin
  // Clips in the same editing group move/select together until ungrouped.
  groupId?: string
  // Explicit A/V relationship. Unlike assetId, this distinguishes duplicated
  // uses of the same source file and keeps only the intended pair in sync.
  linkId?: string
  // Logical nested sequence. The clips remain first-class timeline items, but
  // the editor can isolate this container and navigate back to the master.
  sequenceId?: string
  // A stepped, source-contiguous speed ramp expands into multiple clips. This
  // relation lets the timeline render the pieces as one visual ramp.
  speedRampId?: string
  speedRampStep?: number
  speedRampTotal?: number
}

export interface ClipCrop {
  x: number
  y: number
  width: number
  height: number
}

export interface VideoClip extends ClipRelations {
  id: string
  assetId: string
  start: number // position on the timeline (s)
  inPoint: number // trim-in within the source (s)
  outPoint: number // trim-out within the source (s)
  volume?: number // gain on the clip's own audio; 0..1+ (default 1)
  muted?: boolean // silence the clip's own audio (default false)
  speed?: number // playback rate; timeline duration = source duration / speed (default 1)
  opacity?: number // layer opacity 0..1 (default 1)
  adjust?: ColorAdjust
  audio?: AudioProcessing
  volumeKeyframes?: ScalarKeyframe[]
  stabilization?: Stabilization
  multicam?: MulticamMembership
  transform?: ClipTransform
  crop?: ClipCrop // normalized rectangle in source coordinates
  color?: string // per-clip override for a ColorAsset
  freezeFrame?: number // fixed source time; in/out points define the hold length
  // When present these drive x/y/scale/rotation/opacity, overriding the
  // static transform/opacity above. Kept sorted by t.
  keyframes?: Keyframe[]
  effect?: ClipEffect
  imageEffect?: ClipEffect
  transitionIn?: Transition
  transitionOut?: Transition
}

export interface AudioClip extends ClipRelations {
  id: string
  assetId: string
  start: number
  inPoint: number
  outPoint: number
  volume: number // 0..1+ (1 = unity gain)
  muted: boolean
  speed?: number // playback rate; timeline duration = source duration / speed (default 1)
  fadeIn?: number // seconds of gain ramp at the clip start (timeline time)
  fadeOut?: number // seconds of gain ramp at the clip end
  audio?: AudioProcessing
  volumeKeyframes?: ScalarKeyframe[]
  multicam?: MulticamMembership
}

export type TextAlign = 'left' | 'center' | 'right'

export interface TextStyle {
  fontFamily: string
  fontSize: number // CSS em size in px at canvas resolution
  fontWeight?: number // CSS weight, 100–900; takes precedence over bold
  color: string // #RRGGBB
  background?: string // optional box color #RRGGBB
  bold?: boolean // legacy weight: true = 700, false = 400
  italic: boolean
  uppercase?: boolean
  legacyFontSize?: number // v1/v2 ASS size retained for exact legacy font selection and wrapping
  legacyShadow?: true // preserve v1/v2 diagonal shadow approximation
  x: number // normalized 0..1 (anchor center)
  y: number // normalized 0..1
  align: TextAlign
  // Wrap width as a fraction of canvas width (default 0.9); lines longer than
  // this are word-wrapped in both preview and export.
  maxWidth?: number
  // Outline / stroke around glyphs
  outlineColor?: string // #RRGGBB
  outlineWidth?: number // px (0 = none)
  // Drop shadow / glow
  shadowColor?: string // #RRGGBB
  shadowBlur?: number // px
  shadowOffsetX?: number // px
  shadowOffsetY?: number // px
  karaokeColor?: string // active/spoken word color
}

export interface SubtitleWord {
  start: number // clip-relative seconds
  end: number
  text: string
}

// File and manually timed subtitles survive speech regeneration.
export type TextSource = 'manual' | 'transcription' | 'subtitle' | 'agent'

export type TextAnimIn = 'none' | 'fade' | 'pop' | 'slide-up' | 'typewriter' | 'reel-title'
export type TextAnimOut = 'none' | 'fade' | 'pop' | 'slide-down'

export interface TextClip extends ClipRelations {
  id: string
  start: number // timeline (s)
  end: number // timeline (s)
  text: string
  style: TextStyle
  animIn?: TextAnimIn
  animOut?: TextAnimOut
  animInDuration?: number // seconds; default 0.3
  animOutDuration?: number // seconds; default 0.3
  source: TextSource
  speaker?: string
  karaoke?: boolean
  words?: SubtitleWord[]
  motionPath?: TextMotionPoint[]
}

// An effect applied over a timeline range (CapCut-style): affects the whole
// composited program below it, regardless of which clips are playing.
export interface EffectClip extends ClipRelations {
  id: string
  start: number // timeline (s)
  end: number // timeline (s)
  effect: ClipEffect
}

export type AnyClip = VideoClip | AudioClip | TextClip | EffectClip
export type TimedClip = VideoClip | AudioClip // clips backed by a source with in/out points

export interface TrackState {
  name?: string
  locked?: boolean
  hidden?: boolean
  muted?: boolean
  gain?: number // 0..2; mixed after clip gain
  pan?: number // -1..1
}

export interface VideoTrack extends TrackState {
  id: string
  kind: 'video'
  clips: VideoClip[]
}

export interface AudioTrack extends TrackState {
  id: string
  kind: 'audio'
  clips: AudioClip[]
}

export interface TextTrack extends TrackState {
  id: string
  kind: 'text'
  clips: TextClip[]
}

export interface EffectTrack extends TrackState {
  id: string
  kind: 'effect'
  clips: EffectClip[]
}

export type Track = VideoTrack | AudioTrack | TextTrack | EffectTrack
export type TrackKind = Track['kind']

export interface TimelineMarker {
  id: string
  time: number
  label: string
  color?: string
}

export interface SnapSettings {
  enabled: boolean
  clips: boolean
  playhead: boolean
  markers: boolean
  grid: boolean
  gridSeconds: number
}

export interface NestedSequence {
  id: string
  name: string
}

export const PROJECT_SCHEMA_VERSION = 3

// Renderer-local identity for delayed edits. The HTTP API's revision is a
// separate content hash that callers can compare across requests.
export interface DocumentTarget {
  documentId: string
  revision: number
  session: number
  sequenceId: string | null
}

export interface ProjectDocument {
  schemaVersion?: number // absent in legacy project files (version 1)
  id: string
  name: string
  canvas: CanvasSpec
  assets: Asset[]
  tracks: Track[]
  markers?: TimelineMarker[]
  snap?: SnapSettings
  sequences?: NestedSequence[]
  reelImport?: {
    key: string
    batch: string
    refs: string[] // pieces emitted by the last conversion
    deleted: string[] // owner removals carried across regenerations
  }
}
