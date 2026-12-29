import { PROJECT_SCHEMA_VERSION, type ProjectDocument } from '../types/document'
import { isCensorshipRegion, validBounds } from './censorship'
import { EFFECTS } from './effects'
import { isClipCrop, isSolidColor } from './visual-source'
import { validationIssue, type ValidationIssue } from './validation-issue'

function isAbsoluteMediaPath(path: string): boolean {
  return !path.includes('\0') && (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('/') || /^\\\\[^\\]+\\[^\\]+/.test(path))
}

// Fields that feed timeline arithmetic or ffmpeg expressions must remain
// actual finite numbers after a document crosses the IPC boundary. TypeScript
// types alone do not protect the main process from a compromised renderer or
// a hand-edited project JSON containing strings such as filter fragments.
const NUMERIC_DOCUMENT_FIELDS = new Set([
  'width', 'height', 'fps', 'duration', 'fileSize', 'modifiedAt', 't',
  'start', 'end', 'inPoint', 'outPoint', 'speed', 'volume', 'opacity',
  'fadeIn', 'fadeOut', 'x', 'y', 'scale', 'rotation', 'fontSize', 'maxWidth',
  'outlineWidth', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY', 'intensity',
  'freq', 'value', 'gain', 'pan', 'gridSeconds', 'brightness', 'contrast',
  'saturation', 'exposure', 'temperature', 'tint', 'vibrance', 'gamma',
  'shadows', 'midtones', 'highlights', 'noiseReduction', 'targetLufs', 'low',
  'mid', 'high', 'thresholdDb', 'ratio', 'attackMs', 'releaseMs', 'makeupDb',
  'strength', 'smoothing', 'angle', 'speedRampStep', 'speedRampTotal',
  'animInDuration', 'animOutDuration', 'freezeFrame'
])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function projectVersionError(value: unknown): string | undefined {
  if (!isRecord(value) || value.schemaVersion === undefined) return
  const version = value.schemaVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return 'Project schemaVersion must be a positive integer.'
  }
  if (version > PROJECT_SCHEMA_VERSION) {
    return `Project format version ${version} exceeds the supported version ${PROJECT_SCHEMA_VERSION}.`
  }
}

type Issue = ValidationIssue | undefined
type Check = (value: unknown, field: string) => Issue

function check(valid: boolean, field: string, expected: string, value: unknown): Issue {
  if (!valid) return validationIssue(field, expected, value)
}

function string(value: unknown, field: string, limit = Infinity): Issue {
  return check(typeof value === 'string' && value.length <= limit, field,
    limit === Infinity ? 'a string' : `a string of at most ${limit} characters`, value)
}

function range(value: unknown, field: string, min: number, max = Infinity, exclusiveMin = false): Issue {
  if (typeof value === 'number' && Number.isFinite(value) &&
    (exclusiveMin ? value > min : value >= min) && value <= max) return
  const lower = min === -Infinity ? '' : ` ${exclusiveMin ? '>' : '>='} ${min}`
  const upper = max === Infinity ? '' : `${lower ? ' and' : ''} <= ${max}`
  return validationIssue(field, `a finite number${lower}${upper}`, value)
}

const finite: Check = (value, field) => check(Number.isFinite(value), field, 'a finite number', value)
const bool: Check = (value, field) => check(typeof value === 'boolean', field, 'a boolean', value)

function oneOf(value: unknown, field: string, choices: readonly string[], coerce = false): Issue {
  const candidate = coerce ? String(value) : value
  if (choices.some(choice => choice === candidate)) return
  return validationIssue(field, `one of ${choices.join(', ')}`, value)
}

function optional(value: unknown, field: string, validate: Check): Issue {
  if (value !== undefined) return validate(value, field)
}

function array(value: unknown, field: string, validate: Check, limit = Infinity): Issue {
  if (!Array.isArray(value) || value.length > limit) {
    return validationIssue(field, limit === Infinity ? 'an array' : `an array of at most ${limit} items`, value)
  }
  // Keep the same sparse-array semantics as Array.every.
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) continue
    const issue = validate(value[i], `${field}[${i}]`)
    if (issue) return issue
  }
}

export function textStyleIssue(value: unknown, field: string): Issue {
  if (!isRecord(value)) return validationIssue(field, 'an object', value)
  return string(value.fontFamily, `${field}.fontFamily`) ??
    range(value.fontSize, `${field}.fontSize`, 0, Infinity, true) ??
    string(value.color, `${field}.color`) ??
    optional(value.bold, `${field}.bold`, bool) ??
    optional(value.fontWeight, `${field}.fontWeight`, (v, f) => range(v, f, 100, 900)) ??
    optional(value.uppercase, `${field}.uppercase`, bool) ??
    optional(value.legacyFontSize, `${field}.legacyFontSize`, (v, f) => range(v, f, 0, Infinity, true)) ??
    optional(value.legacyShadow, `${field}.legacyShadow`, (v, f) => check(v === true, f, 'true', v)) ??
    bool(value.italic, `${field}.italic`) ??
    range(value.x, `${field}.x`, 0, 1) ??
    range(value.y, `${field}.y`, 0, 1) ??
    oneOf(value.align, `${field}.align`, ['left', 'center', 'right']) ??
    optional(value.background, `${field}.background`, string) ??
    optional(value.outlineColor, `${field}.outlineColor`, string) ??
    optional(value.shadowColor, `${field}.shadowColor`, string) ??
    optional(value.karaokeColor, `${field}.karaokeColor`, string) ??
    optional(value.maxWidth, `${field}.maxWidth`, (v, f) => range(v, f, 0, 1, true)) ??
    optional(value.outlineWidth, `${field}.outlineWidth`, (v, f) => range(v, f, 0)) ??
    optional(value.shadowBlur, `${field}.shadowBlur`, (v, f) => range(v, f, 0)) ??
    optional(value.shadowOffsetX, `${field}.shadowOffsetX`, finite) ??
    optional(value.shadowOffsetY, `${field}.shadowOffsetY`, finite)
}

export function isTextStyle(value: unknown): boolean {
  return !textStyleIssue(value, 'style')
}

export function clipTransformIssue(value: unknown, field: string): Issue {
  if (!isRecord(value)) return validationIssue(field, 'an object', value)
  return range(value.scale, `${field}.scale`, 0, Infinity, true) ??
    finite(value.x, `${field}.x`) ??
    finite(value.y, `${field}.y`) ??
    finite(value.rotation, `${field}.rotation`)
}

export function isClipTransform(value: unknown): boolean {
  return !clipTransformIssue(value, 'transform')
}

const MOTION_EFFECTS = EFFECTS.filter(effect => !effect.pixel).map(effect => effect.type)
const TIMELINE_EFFECTS = EFFECTS.map(effect => effect.type)

function pathIssue(value: unknown, field: string, isMask: boolean): Issue {
  if (!Array.isArray(value)) return validationIssue(field, 'an array of keyframes', value)
  let previous = -1
  for (let index = 0; index < value.length; index++) {
    const point: unknown = value[index]
    const name = `${field}[${index}]`
    if (!isRecord(point)) return validationIssue(name, 'a keyframe object', point)
    const issue = range(point.t, name + '.t', 0) ??
      check((point.t as number) > previous, name + '.t', 'a time after the preceding keyframe', point.t) ??
      (isMask ? check(validBounds(point), name, 'a normalized rectangle inside the canvas', point)
        : range(point.dx, name + '.dx', -1, 1) ?? range(point.dy, name + '.dy', -1, 1) ?? optional(point.rotation, name + '.rotation', finite))
    if (issue) return issue
    previous = point.t as number
  }
}

export function rectangleIssue(value: unknown, field: string, region: boolean): Issue {
  if (region ? isCensorshipRegion(value) : isClipCrop(value)) return
  if (!isRecord(value)) {
    return validationIssue(field, 'a normalized rectangle object', value)
  }
  const { mode, x, y, width, height } = value as Record<string, unknown>
  const max = region ? 1.00000001 : 1
  return (region ? oneOf(mode, `${field}.mode`, ['blur', 'pixelate']) : undefined) ??
    (region ? optional(value.shape, field + '.shape', (v, f) => oneOf(v, f, ['rectangle', 'ellipse'])) : undefined) ??
    (region ? optional(value.keyframes, field + '.keyframes', (v, f) => pathIssue(v, f, true)) : undefined) ??
    range(x, `${field}.x`, 0) ?? range(y, `${field}.y`, 0) ??
    range(width, `${field}.width`, 0, Infinity, true) ?? range(height, `${field}.height`, 0, Infinity, true) ??
    check(region || (x as number) < 1, `${field}.x`, 'less than 1', x) ??
    check(region || (y as number) < 1, `${field}.y`, 'less than 1', y) ??
    check((x as number) + (width as number) <= max, `${field}.width`, 'small enough that x + width <= 1', width) ??
    check((y as number) + (height as number) <= max, `${field}.height`, 'small enough that y + height <= 1', height)
}

function valuePoint(max: number): Check {
  return (value, field) => !isRecord(value) ? validationIssue(field, 'an object', value) :
    range(value.t, `${field}.t`, 0) ?? range(value.value, `${field}.value`, 0, max)
}

function effectIssue(value: unknown, field: string, timeline: boolean): Issue {
  if (!isRecord(value)) return validationIssue(field, 'an object', value)
  return oneOf(value.type, `${field}.type`, timeline ? TIMELINE_EFFECTS : MOTION_EFFECTS) ??
    optional(value.intensity, `${field}.intensity`, (v, f) => range(v, f, 0, 1)) ??
    optional(value.freq, `${field}.freq`, (v, f) => range(v, f, 0)) ??
    optional(value.intensityKeyframes, `${field}.intensityKeyframes`, (v, f) => array(v, f, valuePoint(1))) ??
    optional(value.region, `${field}.region`, (v, f) => {
      return check(timeline && value.type === 'blur', f, 'present only on timeline blur effects', v) ??
        rectangleIssue(v, f, true) ??
        check(!Array.isArray(value.intensityKeyframes) || !value.intensityKeyframes.length,
          `${field}.intensityKeyframes`, 'empty for a region effect', value.intensityKeyframes)
    })
}

function audioIssue(value: unknown, field: string): Issue {
  if (!isRecord(value)) return validationIssue(field, 'an object', value)
  return optional(value.pan, `${field}.pan`, (v, f) => range(v, f, -1, 1)) ??
    optional(value.noiseReduction, `${field}.noiseReduction`, (v, f) => range(v, f, 0, 1)) ??
    optional(value.normalize, `${field}.normalize`, bool) ??
    optional(value.targetLufs, `${field}.targetLufs`, finite) ??
    optional(value.equalizer, `${field}.equalizer`, (v, f) => !isRecord(v) ? validationIssue(f, 'an object', v) :
      finite(v.low, `${f}.low`) ?? finite(v.mid, `${f}.mid`) ?? finite(v.high, `${f}.high`)) ??
    optional(value.compressor, `${field}.compressor`, (v, f) => !isRecord(v) ? validationIssue(f, 'an object', v) :
      bool(v.enabled, `${f}.enabled`) ?? finite(v.thresholdDb, `${f}.thresholdDb`) ?? finite(v.makeupDb, `${f}.makeupDb`) ??
      range(v.ratio, `${f}.ratio`, 1) ?? range(v.attackMs, `${f}.attackMs`, 0) ?? range(v.releaseMs, `${f}.releaseMs`, 0))
}

function transitionIssue(types: readonly string[]): Check {
  return (value, field) => !isRecord(value) ? validationIssue(field, 'an object', value) :
    oneOf(value.type, `${field}.type`, types) ?? range(value.duration, `${field}.duration`, 0)
}

const transitionInIssue = transitionIssue(['fade', 'dissolve', 'pop'])
const transitionOutIssue = transitionIssue(['fade', 'pop'])

// File reads only. Older editors stored outgoing dissolves but neither
// compositor rendered them. Leave malformed transitions for strict validation.
export function normalizeLegacyProjectDocument(raw: unknown): unknown {
  if (!isRecord(raw) || projectVersionError(raw) || !Array.isArray(raw.tracks)) return raw
  const tracks = raw.tracks.map(track => {
    if (!isRecord(track) || (track.kind !== 'video' && track.kind !== 'audio') || !Array.isArray(track.clips)) return track
    const clips = track.clips.map((clip: unknown) => {
      if (!isRecord(clip) || !isRecord(clip.transitionOut) || clip.transitionOut.type !== 'dissolve') return clip
      if (range(clip.transitionOut.duration, 'transitionOut.duration', 0)) return clip
      const { transitionOut, ...rest } = clip
      return rest
    })
    return { ...track, clips }
  })
  return { ...raw, tracks }
}

function documentScalarIssue(
  value: unknown,
  field: string,
  depth = 0,
  seen: WeakSet<object> = new WeakSet()
): Issue {
  if (depth > 24) return validationIssue(field, 'nested at most 24 levels', value)
  if (typeof value === 'number') return finite(value, field)
  if (value === null || typeof value !== 'object' || seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    return array(value, field, (child, path) => documentScalarIssue(child, path, depth + 1, seen), 100_000)
  }
  const entries = Object.entries(value)
  if (entries.length > 10_000) return validationIssue(field, 'an object of at most 10000 properties', entries.length)
  for (const [key, item] of entries) {
    const path = `${field}.${key.length <= 80 ? key : '<long property>'}`
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
      return validationIssue(path, 'absent (reserved property)', key)
    }
    if (item !== undefined && NUMERIC_DOCUMENT_FIELDS.has(key)) {
      const issue = finite(item, path)
      if (issue) return issue
    }
    const issue = documentScalarIssue(item, path, depth + 1, seen)
    if (issue) return issue
  }
}

function mediaPath(value: unknown, field: string): Issue {
  return check(typeof value === 'string' && isAbsoluteMediaPath(value), field, 'an absolute media file path', value)
}

const wordsIssue: Check = (value, field) => array(value, field, (word, path) => {
  if (!isRecord(word)) return validationIssue(path, 'an object', word)
  return string(word.text, path + '.text') ?? range(word.start, path + '.start', 0) ??
    range(word.end, path + '.end', word.start as number, Infinity, true)
})

const assetIssue: Check = (asset, field) => {
  if (typeof asset !== 'object' || asset === null) return validationIssue(field, 'an object', asset)
  const item = asset as Record<string, unknown>
  for (const key of ['transcript', 'sourceRanges']) {
    const issue = optional(item[key], `${field}.${key}`, (value, path) => array(value, path, (entry, f) => {
      if (!entry || typeof entry !== 'object') return validationIssue(f, 'an object', entry)
      const r = entry as Record<string, unknown>
      return range(r.start, `${f}.start`, 0) ??
        range(r.end, `${f}.end`, r.start as number, Infinity, true) ??
        (key === 'transcript' ? string(r.text, f + '.text') ?? optional(r.words, f + '.words', wordsIssue)
          : string(r.id, f + '.id') ?? string(r.label, f + '.label'))
    }))
    if (issue) return issue
  }
  return optional(item.transcriptLanguage, `${field}.transcriptLanguage`, string) ??
    optional(item.transcriptThrough, `${field}.transcriptThrough`, (v, f) => range(v, f, 0)) ??
    string(item.id, `${field}.id`, 512) ??
    (item.type === 'color'
      ? check(isSolidColor(item.color), `${field}.color`, 'a #RRGGBB color', item.color) ??
        check(item.path === undefined, `${field}.path`, 'absent for a solid color asset', item.path) ??
        check(item.proxyPath === undefined, `${field}.proxyPath`, 'absent for a solid color asset', item.proxyPath) ??
        check(item.duration === 0, `${field}.duration`, '0 for a solid color asset', item.duration) ??
        check(item.hasAudio === undefined || item.hasAudio === false, `${field}.hasAudio`, 'false or absent', item.hasAudio)
      : oneOf(item.type, `${field}.type`, ['video', 'audio', 'image'], true) ??
        optional(item.colorTransfer, `${field}.colorTransfer`, string) ??
        optional(item.colorPrimaries, `${field}.colorPrimaries`, string) ??
        optional(item.colorSpace, `${field}.colorSpace`, string) ??
        mediaPath(item.path, `${field}.path`) ?? optional(item.proxyPath, `${field}.proxyPath`, mediaPath)) ??
    range(item.duration, `${field}.duration`, 0)
}

function originIssue(value: unknown, field: string): Issue {
  if (!isRecord(value)) return validationIssue(field, 'an object', value)
  return oneOf(value.by, `${field}.by`, ['user', 'agent']) ??
    optional(value.batch, `${field}.batch`, string) ?? optional(value.label, `${field}.label`, string) ??
    optional(value.ref, `${field}.ref`, string) ?? optional(value.touchedByUser, `${field}.touchedByUser`, bool) ??
    optional(value.accepted, `${field}.accepted`, bool)
}

function mediaClipIssue(value: Record<string, unknown>, field: string, kind: unknown, asset?: ProjectDocument['assets'][number]): Issue {
  if (!asset) return validationIssue(`${field}.assetId`, 'an ID in doc.assets', value.assetId)
  return optional(value.crop, `${field}.crop`, (v, f) => rectangleIssue(v, f, false)) ??
    (asset.type === 'color' ? check(kind === 'video', `${field}.assetId`, 'a non-color asset on an audio track', value.assetId) ??
      optional(value.speed, `${field}.speed`, (v, f) => check(v === 1, f, '1 for a solid color clip', v)) : undefined) ??
    optional(value.color, `${field}.color`, (v, f) => check(asset.type === 'color' && isSolidColor(v), f, 'a #RRGGBB override on a solid color clip', v)) ??
    optional(value.freezeFrame, `${field}.freezeFrame`, (v, f) => {
      return check(asset.type === 'video', f, 'a source time on a video asset', v) ??
        range(v, f, 0) ?? check((v as number) < asset.duration, f, `less than the source duration (${asset.duration} seconds)`, v) ??
        optional(value.speed, `${field}.speed`, (speed, path) => check(speed === 1, path, '1 for a freeze frame', speed))
    }) ??
    string(value.assetId, `${field}.assetId`) ??
    range(value.inPoint, `${field}.inPoint`, 0) ??
    range(value.outPoint, `${field}.outPoint`, value.inPoint as number, Infinity, true) ??
    optional(value.muted, `${field}.muted`, bool) ??
    optional(value.audio, `${field}.audio`, audioIssue) ??
    optional(value.fadeIn, `${field}.fadeIn`, (v, f) => range(v, f, 0)) ??
    optional(value.fadeOut, `${field}.fadeOut`, (v, f) => range(v, f, 0)) ??
    optional(value.imageEffect, `${field}.imageEffect`, (v, f) => effectIssue(v, f, true) ??
      check(isRecord(v) && ['blur', 'flash', 'grayscale', 'sepia', 'invert', 'glitch'].includes(String(v.type)) && !v.region, f, 'clip image effect', v)) ??
    optional(value.transitionIn, `${field}.transitionIn`, transitionInIssue) ??
    optional(value.transitionOut, `${field}.transitionOut`, transitionOutIssue) ??
    optional(value.keyframes, `${field}.keyframes`, (v, f) => array(v, f, (frame, path) => {
      const issue = clipTransformIssue(frame, path)
      if (issue) return issue
      const point = frame as Record<string, unknown>
      return range(point.t, `${path}.t`, 0) ??
        range(point.opacity, `${path}.opacity`, 0, 1) ??
        optional(point.ease, `${path}.ease`, (v, f) => oneOf(v, f, ['linear', 'ease-in', 'ease-out', 'ease-in-out']))
    })) ??
    optional(value.volumeKeyframes, `${field}.volumeKeyframes`, (v, f) => array(v, f, valuePoint(Infinity)))
}

function textClipIssue(value: Record<string, unknown>, field: string): Issue {
  return string(value.text, `${field}.text`) ?? textStyleIssue(value.style, `${field}.style`) ??
    optional(value.source, `${field}.source`, (v, f) => oneOf(v, f, ['manual', 'transcription', 'subtitle', 'agent'])) ??
    optional(value.speaker, `${field}.speaker`, string) ?? optional(value.karaoke, `${field}.karaoke`, bool) ??
    optional(value.motionPath, field + '.motionPath', (v, f) => pathIssue(v, f, false)) ??
    optional(value.words, field + '.words', wordsIssue) ??
    optional(value.animIn, `${field}.animIn`, (v, f) => oneOf(v, f, ['none', 'fade', 'pop', 'slide-up', 'typewriter', 'reel-title'])) ??
    optional(value.animOut, `${field}.animOut`, (v, f) => oneOf(v, f, ['none', 'fade', 'pop', 'slide-down'])) ??
    optional(value.animInDuration, `${field}.animInDuration`, (v, f) => range(v, f, 0)) ??
    optional(value.animOutDuration, `${field}.animOutDuration`, (v, f) => range(v, f, 0))
}

export function clipIssue(clip: unknown, field: string, kind: unknown, assetsById: Map<unknown, ProjectDocument['assets'][number]>): Issue {
  if (typeof clip !== 'object' || clip === null) return validationIssue(field, 'an object', clip)
  const value = clip as Record<string, unknown>
  const visualField = kind === 'video' ? undefined : ['crop', 'color', 'freezeFrame'].find(key => value[key] !== undefined)
  return optional(value.effect, `${field}.effect`, (v, f) => effectIssue(v, f, kind === 'effect')) ??
    optional(value.transform, `${field}.transform`, clipTransformIssue) ??
    (visualField ? validationIssue(`${field}.${visualField}`, 'absent on a non-video track', value[visualField]) : undefined) ??
    optional(value.origin, `${field}.origin`, originIssue) ??
    string(value.id, `${field}.id`, 512) ??
    range(value.start, `${field}.start`, 0) ??
    optional(value.speed, `${field}.speed`, (v, f) => range(v, f, 0, 100, true)) ??
    optional(value.volume, `${field}.volume`, (v, f) => range(v, f, 0)) ??
    optional(value.opacity, `${field}.opacity`, (v, f) => range(v, f, 0, 1)) ??
    (kind === 'video' || kind === 'audio' ? mediaClipIssue(value, field, kind, assetsById.get(value.assetId)) :
      range(value.end, `${field}.end`, value.start as number, Infinity, true) ??
      (kind === 'text' ? textClipIssue(value, field) : check(value.effect !== undefined, `${field}.effect`, 'an effect object', value.effect)))
}

// Keep the boolean guard and API diagnostics on the same set of checks.
const reelImportIssue: Check = (value, field) => {
  if (!isRecord(value)) return validationIssue(field, 'an object', value)
  return string(value.key, `${field}.key`) ?? string(value.batch, `${field}.batch`) ??
    array(value.refs, `${field}.refs`, string) ?? array(value.deleted, `${field}.deleted`, string)
}

const markerIssue: Check = (value, field) => {
  if (!isRecord(value)) return validationIssue(field, 'a timeline marker', value)
  return string(value.id, `${field}.id`) ?? range(value.time, `${field}.time`, 0) ??
    string(value.label, `${field}.label`) ?? optional(value.color, `${field}.color`, string)
}

const sequenceIssue: Check = (value, field) => {
  if (!isRecord(value)) return validationIssue(field, 'a sequence', value)
  return string(value.id, `${field}.id`) ?? string(value.name, `${field}.name`)
}

export function projectDocumentIssue(v: unknown, field = 'doc'): Issue {
  if (typeof v !== 'object' || v === null) return validationIssue(field, 'a project object', v)
  if (projectVersionError(v)) {
    return validationIssue(`${field}.schemaVersion`, `an integer from 1 to ${PROJECT_SCHEMA_VERSION}`, (v as Record<string, unknown>).schemaVersion)
  }
  const scalar = documentScalarIssue(v, field)
  if (scalar) return scalar
  const d = v as Record<string, unknown>
  const canvas = d.canvas as Record<string, unknown> | null
  const header = string(d.id, `${field}.id`, 512) ?? string(d.name, `${field}.name`, 10_000) ??
    optional(d.markers, `${field}.markers`, (v, f) => array(v, f, markerIssue)) ??
    optional(d.sequences, `${field}.sequences`, (v, f) => array(v, f, sequenceIssue)) ??
    optional(d.reelImport, `${field}.reelImport`, reelImportIssue)
  if (header) return header
  if (typeof canvas !== 'object' || canvas === null) return validationIssue(`${field}.canvas`, 'an object', canvas)
  const media = range(canvas.width, `${field}.canvas.width`, 0, 16384, true) ??
    range(canvas.height, `${field}.canvas.height`, 0, 16384, true) ??
    range(canvas.fps, `${field}.canvas.fps`, 0, 240, true) ??
    array(d.assets, `${field}.assets`, assetIssue, 100_000)
  if (media) return media
  const assets = d.assets as ProjectDocument['assets']
  const assetsById = new Map<unknown, ProjectDocument['assets'][number]>()
  for (let i = 0; i < assets.length; i++) {
    if (!(i in assets)) return validationIssue(`${field}.assets[${i}]`, 'an asset object', undefined)
    assetsById.set(assets[i].id, assets[i])
  }
  return array(d.tracks, `${field}.tracks`, (track, path) => {
    if (typeof track !== 'object' || track === null) return validationIssue(path, 'an object', track)
    const item = track as Record<string, unknown>
    return string(item.id, `${path}.id`) ??
      oneOf(item.kind, `${path}.kind`, ['video', 'audio', 'text', 'effect'], true) ??
      array(item.clips, `${path}.clips`, (clip, f) => clipIssue(clip, f, item.kind, assetsById), 100_000)
  }, 10_000)
}

export function isProjectDocument(value: unknown): value is ProjectDocument {
  return !projectDocumentIssue(value)
}
