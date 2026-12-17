import type {
  AnyClip,
  AudioClip,
  ProjectDocument,
  TextClip,
  Track,
  VideoClip
} from '../types/document'
import { clipTimelineEnd, projectDuration } from '../document/ops'
import { textOffsetAt } from '../document/motion-path'
import { displayText, requestedFontWeight, resolveTextFont } from '../subtitles/text-style'
import { DEFAULT_TEXT_MAX_WIDTH, wrapText } from '../subtitles/wrap'

export type VerificationSeverity = 'error' | 'warning' | 'info'

export interface VerificationIssue {
  severity: VerificationSeverity
  code: string
  message: string
  timestamp?: number
  clipId?: string
  trackId?: string
  assetId?: string
  details?: Record<string, unknown>
}

export interface DocumentSummary {
  duration: number
  assetCount: number
  trackCount: number
  clipCount: number
  clipsByKind: Record<Track['kind'], number>
  issueCount: number
  errors: number
  warnings: number
  infos: number
}

export interface VerificationReport {
  valid: boolean
  issues: VerificationIssue[]
  summary: {
    before: DocumentSummary | null
    after: DocumentSummary
    delta: {
      duration: number | null
      assets: number | null
      tracks: number | null
      clips: number | null
      errors: number | null
      warnings: number | null
    }
  }
}

export interface VerificationOptions {
  before?: ProjectDocument
  gapThreshold?: number
  checkGaps?: boolean
  assetAvailability?: Record<string, boolean>
}

const EPSILON = 1e-6

function issueSort(left: VerificationIssue, right: VerificationIssue): number {
  const order: Record<VerificationSeverity, number> = { error: 0, warning: 1, info: 2 }
  return (
    order[left.severity] - order[right.severity] ||
    (left.timestamp ?? -1) - (right.timestamp ?? -1) ||
    left.code.localeCompare(right.code) ||
    (left.clipId ?? '').localeCompare(right.clipId ?? '')
  )
}

function addFiniteIssue(
  issues: VerificationIssue[],
  value: number,
  field: string,
  clip: AnyClip,
  track: Track
): void {
  if (Number.isFinite(value)) return
  issues.push({
    severity: 'error',
    code: 'clip.non_finite_parameter',
    message: `Clip ${clip.id} has a non-finite ${field}.`,
    timestamp: Number.isFinite(clip.start) ? clip.start : undefined,
    clipId: clip.id,
    trackId: track.id,
    details: { field }
  })
}

function validateAudioParameters(
  issues: VerificationIssue[],
  clip: AudioClip | VideoClip,
  track: Track
): void {
  const volume = clip.volume ?? 1
  addFiniteIssue(issues, volume, 'volume', clip, track)
  if (Number.isFinite(volume) && volume < 0) {
    issues.push({ severity: 'error', code: 'audio.invalid_volume', message: 'Volume cannot be negative.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { volume } })
  } else if (Number.isFinite(volume) && volume * (track.gain ?? 1) > 1 + EPSILON && !clip.muted && !track.muted) {
    issues.push({ severity: 'warning', code: 'audio.clipping_risk', message: 'Clip gain multiplied by track gain exceeds unity.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { clipVolume: volume, trackGain: track.gain ?? 1 } })
  }
  const pan = clip.audio?.pan
  if (pan !== undefined && (!Number.isFinite(pan) || pan < -1 || pan > 1)) {
    issues.push({ severity: 'error', code: 'audio.invalid_pan', message: 'Audio pan must be between -1 and 1.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { pan } })
  }
  const noise = clip.audio?.noiseReduction
  if (noise !== undefined && (!Number.isFinite(noise) || noise < 0 || noise > 1)) {
    issues.push({ severity: 'error', code: 'audio.invalid_noise_reduction', message: 'Noise reduction must be between 0 and 1.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { noiseReduction: noise } })
  }
  for (const point of clip.volumeKeyframes ?? []) {
    if (!Number.isFinite(point.t) || !Number.isFinite(point.value) || point.t < 0 || point.value < 0) {
      issues.push({ severity: 'error', code: 'audio.invalid_keyframe', message: 'Volume keyframe has invalid time or value.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { keyframe: point } })
    } else if (point.value * (track.gain ?? 1) > 1 + EPSILON) {
      issues.push({ severity: 'warning', code: 'audio.keyframe_clipping_risk', message: 'A volume keyframe exceeds unity after track gain.', timestamp: clip.start + point.t, clipId: clip.id, trackId: track.id, details: { value: point.value, trackGain: track.gain ?? 1 } })
    }
  }
}

function validateSubtitle(
  issues: VerificationIssue[],
  clip: TextClip,
  track: Track,
  doc: ProjectDocument
): void {
  if (!clip.style || typeof clip.style !== 'object') {
    issues.push({ severity: 'error', code: 'subtitle.invalid_style', message: 'Subtitle style is missing.', timestamp: clip.start, clipId: clip.id, trackId: track.id })
    return
  }
  const { x, y, fontSize, maxWidth = DEFAULT_TEXT_MAX_WIDTH, align } = clip.style
  const finite = [x, y, fontSize, maxWidth].every(Number.isFinite)
  if (!finite || fontSize <= 0 || maxWidth <= 0) {
    issues.push({ severity: 'error', code: 'subtitle.invalid_style', message: 'Subtitle position, size, or maxWidth is invalid.', timestamp: clip.start, clipId: clip.id, trackId: track.id })
    return
  }
  const font = resolveTextFont(clip.style)
  const family = clip.style.fontFamily
  const requested = requestedFontWeight(clip.style)
  if (!font.face) {
    issues.push({ severity: 'warning', code: 'subtitle.font_not_bundled', message: `Font “${family}” is not bundled. Rendering depends on fonts available to each engine.`, timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { family, requested } })
  } else if (font.face.weight !== requested) {
    const message = clip.style.legacyFontSize !== undefined
      ? `Weight ${requested} is not bundled for “${family}”. This clip keeps its legacy font rendering.`
      : `Weight ${requested} is not bundled for “${family}”. Using weight ${font.weight}.`
    issues.push({ severity: 'warning', code: 'subtitle.font_weight_not_bundled', message, timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { family, requested, resolved: font.weight } })
  }
  // Main has no canvas. Estimate glyph widths but use the preview's wrapping,
  // line height and horizontal anchor, including left-aligned lower thirds.
  const width = Math.max(1, doc.canvas.width)
  const measure = (text: string) => text.length * fontSize * 0.58
  const lines = wrapText(displayText(clip.text ?? '', clip.style), maxWidth * width, measure)
  const estimatedWidth = lines.reduce((max, line) => Math.max(max, measure(line)), 0) / width
  const lineHeight = fontSize * (clip.animIn === 'reel-title' ? 1.02 : 1.2)
  const estimatedHeight = lines.length * lineHeight / Math.max(1, doc.canvas.height)
  const anchor = estimatedWidth * (align === 'left' ? 0 : align === 'right' ? 1 : 0.5)
  const pad = clip.style.background ? fontSize * 0.25 / width : 0
  // The path is piecewise linear. Check its endpoints once, including an
  // interpolated end if the owner shortened a clip after applying tracking.
  const duration = clip.end - clip.start
  const points = clip.motionPath?.length
    ? [{ t: 0, ...textOffsetAt(clip.motionPath, 0) },
      ...clip.motionPath.filter(p => p.t > 0 && p.t < duration),
      { t: duration, ...textOffsetAt(clip.motionPath, duration) }]
    : [{ t: 0, dx: 0, dy: 0 }]
  for (const { dx, dy, t } of points) {
    const left = x + dx - anchor
    if (left - pad >= 0 && left + estimatedWidth + pad <= 1 &&
        y + dy - estimatedHeight / 2 >= 0 && y + dy + estimatedHeight / 2 <= 1) continue
    issues.push({ severity: 'warning', code: 'subtitle.outside_canvas', message: 'Estimated text bounds extend outside the canvas. Check the preview.',
      timestamp: clip.start + t, clipId: clip.id, trackId: track.id, details: { x: x + dx, y: y + dy, align, estimatedWidth, estimatedHeight } })
    break
  }
  for (const word of clip.words ?? []) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < 0 || word.end <= word.start || word.end > clip.end - clip.start + EPSILON) {
      issues.push({ severity: 'error', code: 'subtitle.invalid_word_timing', message: 'Subtitle word timing is outside its clip.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { word } })
    }
  }
}

function validateVideoParameters(
  issues: VerificationIssue[],
  clip: VideoClip,
  track: Track
): void {
  if (clip.opacity !== undefined && (!Number.isFinite(clip.opacity) || clip.opacity < 0 || clip.opacity > 1)) {
    issues.push({ severity: 'error', code: 'video.invalid_opacity', message: 'Video opacity must be between 0 and 1.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { opacity: clip.opacity } })
  }
  if (clip.transform) {
    const values = Object.values(clip.transform)
    if (values.some((value) => !Number.isFinite(value)) || clip.transform.scale <= 0) {
      issues.push({ severity: 'error', code: 'video.invalid_transform', message: 'Video transform values must be finite and scale must be positive.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { transform: clip.transform } })
    }
  }
  const duration = clipTimelineEnd(clip) - clip.start
  for (const [field, transition] of [['transitionIn', clip.transitionIn], ['transitionOut', clip.transitionOut]] as const) {
    if (transition && (!Number.isFinite(transition.duration) || transition.duration <= 0 || transition.duration > duration + EPSILON)) {
      issues.push({ severity: 'error', code: 'video.invalid_transition', message: `${field} duration is invalid for this clip.`, timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { field, duration: transition.duration, clipDuration: duration } })
    }
  }
  for (const keyframe of clip.keyframes ?? []) {
    const values = [keyframe.t, keyframe.x, keyframe.y, keyframe.scale, keyframe.rotation, keyframe.opacity]
    if (values.some((value) => !Number.isFinite(value)) || keyframe.t < 0 || keyframe.t > duration + EPSILON || keyframe.scale <= 0 || keyframe.opacity < 0 || keyframe.opacity > 1) {
      issues.push({ severity: 'error', code: 'video.invalid_keyframe', message: 'Video keyframe is outside the clip or has invalid values.', timestamp: clip.start + (Number.isFinite(keyframe.t) ? keyframe.t : 0), clipId: clip.id, trackId: track.id, details: { keyframe } })
    }
  }
}

function inspectDocument(doc: ProjectDocument, options: VerificationOptions): VerificationIssue[] {
  const issues: VerificationIssue[] = []
  if (!Number.isFinite(doc.canvas.width) || !Number.isFinite(doc.canvas.height) || !Number.isFinite(doc.canvas.fps) || doc.canvas.width <= 0 || doc.canvas.height <= 0 || doc.canvas.fps <= 0) {
    issues.push({ severity: 'error', code: 'document.invalid_canvas', message: 'Canvas width, height, and fps must be positive finite values.' })
  }
  const assetIds = new Set<string>()
  for (const asset of doc.assets) {
    if (assetIds.has(asset.id)) issues.push({ severity: 'error', code: 'asset.duplicate_id', message: `Duplicate asset id: ${asset.id}.`, assetId: asset.id })
    assetIds.add(asset.id)
    if (asset.type === 'color') continue
    if (!asset.path?.trim()) issues.push({ severity: 'error', code: 'media.missing_path', message: `Asset ${asset.id} has no media path.`, assetId: asset.id })
    if (options.assetAvailability?.[asset.id] === false || options.assetAvailability?.[asset.path] === false) {
      issues.push({ severity: 'error', code: 'media.unavailable', message: `Media for asset ${asset.id} is unavailable.`, assetId: asset.id, details: { path: asset.path } })
    }
    if (!Number.isFinite(asset.duration) || asset.duration < 0) issues.push({ severity: 'error', code: 'asset.invalid_duration', message: `Asset ${asset.id} has an invalid duration.`, assetId: asset.id, details: { duration: asset.duration } })
  }

  const clipIds = new Set<string>()
  const trackIds = new Set<string>()
  const gapThreshold = Math.max(0, options.gapThreshold ?? 0.05)
  for (const track of doc.tracks) {
    if (trackIds.has(track.id)) issues.push({ severity: 'error', code: 'track.duplicate_id', message: `Duplicate track id: ${track.id}.`, trackId: track.id })
    trackIds.add(track.id)
    if (track.gain !== undefined && (!Number.isFinite(track.gain) || track.gain < 0 || track.gain > 2)) issues.push({ severity: 'error', code: 'audio.invalid_track_gain', message: 'Track gain must be between 0 and 2.', trackId: track.id, details: { gain: track.gain } })
    if (track.pan !== undefined && (!Number.isFinite(track.pan) || track.pan < -1 || track.pan > 1)) issues.push({ severity: 'error', code: 'audio.invalid_track_pan', message: 'Track pan must be between -1 and 1.', trackId: track.id, details: { pan: track.pan } })
    const sorted = [...(track.clips as AnyClip[])].sort((left, right) => left.start - right.start || left.id.localeCompare(right.id))
    const cursors = new Map<string, number>()
    for (const clip of sorted) {
      if (!clip.id?.trim()) issues.push({ severity: 'error', code: 'clip.missing_id', message: 'Clip id is required.', timestamp: clip.start, trackId: track.id })
      if (clipIds.has(clip.id)) issues.push({ severity: 'error', code: 'clip.duplicate_id', message: `Duplicate clip id: ${clip.id}.`, timestamp: clip.start, clipId: clip.id, trackId: track.id })
      clipIds.add(clip.id)
      addFiniteIssue(issues, clip.start, 'start', clip, track)
      const end = clipTimelineEnd(clip)
      addFiniteIssue(issues, end, 'end', clip, track)
      if (clip.start < 0 || !Number.isFinite(end) || end <= clip.start + EPSILON) issues.push({ severity: 'error', code: 'clip.invalid_timing', message: 'Clip timing must be non-negative and have positive duration.', timestamp: Number.isFinite(clip.start) ? clip.start : undefined, clipId: clip.id, trackId: track.id, details: { start: clip.start, end } })
      const sequenceKey = clip.sequenceId ?? '__master__'
      const cursor = cursors.get(sequenceKey) ?? 0
      if ((track.kind === 'video' || track.kind === 'audio') && clip.start < cursor - EPSILON) issues.push({ severity: 'error', code: 'timeline.invalid_overlap', message: 'Clips overlap on a track that requires non-overlapping clips.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { previousEnd: cursor, overlap: cursor - clip.start } })
      if (options.checkGaps !== false && (track.kind === 'video' || track.kind === 'audio') && clip.start - cursor > gapThreshold) issues.push({ severity: 'info', code: 'timeline.gap', message: 'Timeline contains a gap between clips.', timestamp: cursor, clipId: clip.id, trackId: track.id, details: { start: cursor, end: clip.start, duration: clip.start - cursor } })
      cursors.set(sequenceKey, Math.max(cursor, end))
      if ('assetId' in clip) {
        const asset = doc.assets.find((item) => item.id === clip.assetId)
        if (!asset) issues.push({ severity: 'error', code: 'media.missing_asset', message: `Clip references missing asset ${clip.assetId}.`, timestamp: clip.start, clipId: clip.id, trackId: track.id, assetId: clip.assetId })
        if (!Number.isFinite(clip.inPoint) || !Number.isFinite(clip.outPoint) || clip.inPoint < 0 || clip.outPoint <= clip.inPoint) issues.push({ severity: 'error', code: 'clip.invalid_source_range', message: 'Media clip has an invalid source range.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { inPoint: clip.inPoint, outPoint: clip.outPoint } })
        else if (asset && (clip as VideoClip).freezeFrame === undefined && asset.duration > 0 && clip.outPoint > asset.duration + EPSILON) issues.push({ severity: 'error', code: 'clip.source_out_of_bounds', message: 'Clip source range exceeds the asset duration.', timestamp: clip.start, clipId: clip.id, trackId: track.id, assetId: asset.id, details: { outPoint: clip.outPoint, assetDuration: asset.duration } })
        if (clip.speed !== undefined && (!Number.isFinite(clip.speed) || clip.speed <= 0)) issues.push({ severity: 'error', code: 'clip.invalid_speed', message: 'Clip speed must be positive and finite.', timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { speed: clip.speed } })
        validateAudioParameters(issues, clip as AudioClip | VideoClip, track)
        if (track.kind === 'video') validateVideoParameters(issues, clip as VideoClip, track)
        if (track.kind === 'audio') {
          const audio = clip as AudioClip
          const clipDuration = end - clip.start
          for (const [field, fade] of [['fadeIn', audio.fadeIn], ['fadeOut', audio.fadeOut]] as const) {
            if (fade !== undefined && (!Number.isFinite(fade) || fade < 0 || fade > clipDuration + EPSILON)) issues.push({ severity: 'error', code: 'audio.invalid_fade', message: `${field} is invalid for this clip.`, timestamp: clip.start, clipId: clip.id, trackId: track.id, details: { field, fade, clipDuration } })
          }
        }
      } else if (track.kind === 'text') {
        const text = clip as TextClip
        if (!text.text?.trim()) issues.push({ severity: 'warning', code: 'subtitle.empty_text', message: 'Subtitle has no visible text.', timestamp: clip.start, clipId: clip.id, trackId: track.id })
        validateSubtitle(issues, text, track, doc)
      } else if (track.kind === 'effect') {
        const effect = (clip as Extract<AnyClip, { effect: object }>).effect
        if (!effect || !effect.type || (effect.intensity !== undefined && (!Number.isFinite(effect.intensity) || effect.intensity < 0 || effect.intensity > 1)) || (effect.freq !== undefined && (!Number.isFinite(effect.freq) || effect.freq < 0))) {
          issues.push({ severity: 'error', code: 'effect.invalid_parameters', message: 'Effect type, intensity, or frequency is invalid.', timestamp: clip.start, clipId: clip.id, trackId: track.id })
        }
      }
    }
  }
  return issues.sort(issueSort)
}

function makeSummary(doc: ProjectDocument, issues: VerificationIssue[]): DocumentSummary {
  const clipsByKind: Record<Track['kind'], number> = { video: 0, audio: 0, text: 0, effect: 0 }
  for (const track of doc.tracks) clipsByKind[track.kind] += track.clips.length
  return {
    duration: projectDuration(doc),
    assetCount: doc.assets.length,
    trackCount: doc.tracks.length,
    clipCount: Object.values(clipsByKind).reduce((total, count) => total + count, 0),
    clipsByKind,
    issueCount: issues.length,
    errors: issues.filter((issue) => issue.severity === 'error').length,
    warnings: issues.filter((issue) => issue.severity === 'warning').length,
    infos: issues.filter((issue) => issue.severity === 'info').length
  }
}

export function verifyDocument(doc: ProjectDocument, options: VerificationOptions = {}): VerificationReport {
  const afterIssues = inspectDocument(doc, options)
  const after = makeSummary(doc, afterIssues)
  const beforeIssues = options.before ? inspectDocument(options.before, { ...options, before: undefined }) : null
  const before = options.before && beforeIssues ? makeSummary(options.before, beforeIssues) : null
  return {
    valid: after.errors === 0,
    issues: afterIssues,
    summary: {
      before,
      after,
      delta: {
        duration: before ? after.duration - before.duration : null,
        assets: before ? after.assetCount - before.assetCount : null,
        tracks: before ? after.trackCount - before.trackCount : null,
        clips: before ? after.clipCount - before.clipCount : null,
        errors: before ? after.errors - before.errors : null,
        warnings: before ? after.warnings - before.warnings : null
      }
    }
  }
}

export function verifyDocumentChange(
  before: ProjectDocument,
  after: ProjectDocument,
  options: Omit<VerificationOptions, 'before'> = {}
): VerificationReport {
  return verifyDocument(after, { ...options, before })
}
