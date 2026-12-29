import type { AnyClip, TrackKind } from '@shared/types/document'
import { clipTransformIssue, isRecord, rectangleIssue, textStyleIssue } from '@shared/document/validation'
import { InputError, invalidField } from '@shared/document/validation-issue'
import { FULL_CROP, isSolidColor } from '@shared/document/visual-source'
import type { TextStyle } from '@shared/types/document'
import { mergeTextStyle } from '@shared/subtitles/text-style'

const relations = ['groupId', 'linkId', 'sequenceId', 'speedRampId', 'speedRampStep', 'speedRampTotal']
const media = ['inPoint', 'outPoint', 'volume', 'muted', 'speed', 'audio', 'volumeKeyframes', 'multicam']
const clipFields: Record<TrackKind, string[]> = {
  video: [...media, 'opacity', 'transform', 'adjust', 'stabilization', 'keyframes', 'effect', 'imageEffect', 'transitionIn', 'transitionOut', 'crop', 'color'],
  audio: [...media, 'fadeIn', 'fadeOut'],
  text: ['end', 'text', 'style', 'animIn', 'animOut', 'animInDuration', 'animOutDuration', 'source', 'speaker', 'karaoke', 'words', 'motionPath'],
  effect: ['end', 'effect']
}

// These objects support partial updates. All other fields are replaced whole.
const mergedFields: Record<string, string[]> = {
  style: ['fontFamily', 'fontSize', 'fontWeight', 'color', 'background', 'bold', 'italic', 'uppercase', 'x', 'y', 'align', 'maxWidth',
    'outlineColor', 'outlineWidth', 'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY', 'karaokeColor'],
  transform: ['x', 'y', 'scale', 'rotation'],
  crop: ['x', 'y', 'width', 'height'],
  adjust: ['brightness', 'contrast', 'saturation', 'exposure', 'temperature', 'tint', 'vibrance', 'gamma', 'curves', 'lutPath'],
  'adjust.curves': ['shadows', 'midtones', 'highlights'],
  audio: ['pan', 'equalizer', 'noiseReduction', 'compressor', 'normalize', 'targetLufs'],
  'audio.equalizer': ['low', 'mid', 'high'],
  'audio.compressor': ['enabled', 'thresholdDb', 'ratio', 'attackMs', 'releaseMs', 'makeupDb'],
  effect: ['type', 'region', 'intensity', 'freq', 'intensityKeyframes'],
  'effect.region': ['mode', 'shape', 'x', 'y', 'width', 'height', 'keyframes']
}

const ranges: Record<string, [number, number]> = {
  start: [0, Infinity], inPoint: [0, Infinity], outPoint: [Number.MIN_VALUE, Infinity],
  speed: [Number.MIN_VALUE, 100], volume: [0, Infinity], opacity: [0, 1],
  fadeIn: [0, Infinity], fadeOut: [0, Infinity],
  'transform.scale': [Number.MIN_VALUE, Infinity],
  'adjust.brightness': [-1, 1], 'adjust.contrast': [-1, 1], 'adjust.saturation': [0, 2],
  'adjust.exposure': [-3, 3], 'adjust.temperature': [-1, 1], 'adjust.tint': [-1, 1],
  'adjust.vibrance': [-1, 1], 'adjust.gamma': [0.1, 3],
  'adjust.curves.shadows': [-1, 1], 'adjust.curves.midtones': [-1, 1], 'adjust.curves.highlights': [-1, 1],
  'audio.pan': [-1, 1], 'audio.noiseReduction': [0, 1], 'audio.targetLufs': [-24, -8],
  'audio.equalizer.low': [-18, 18], 'audio.equalizer.mid': [-18, 18], 'audio.equalizer.high': [-18, 18],
  'audio.compressor.ratio': [1, Infinity], 'audio.compressor.attackMs': [0, Infinity], 'audio.compressor.releaseMs': [0, Infinity],
  'effect.intensity': [0, 1], 'effect.freq': [0, Infinity]
}

function mergeField(path: string, current: unknown, patch: unknown): unknown {
  if (patch === null && (path === 'motionPath' || path === 'effect.region.keyframes')) return undefined
  const fields = mergedFields[path]
  if (fields) {
    if (patch === null) return undefined
    if (!isRecord(patch)) throw invalidField(`update.patch.${path}`, 'an object or null', patch)
    const merged = { ...(isRecord(current) ? current : {}) }
    for (const [name, value] of Object.entries(patch)) {
      const field = `${path}.${name}`
      if (!fields.includes(name)) throw invalidField(`update.patch.${path}`, `an object with fields ${fields.join(', ')}`, name)
      merged[name] = mergeField(field, merged[name], value)
    }
    if (path === 'style') return mergeTextStyle(current as TextStyle, patch)
    return merged
  }
  const range = ranges[path]
  if (range && (typeof patch !== 'number' || patch < range[0] || patch > range[1])) {
    const [min, max] = range
    const lower = min === Number.MIN_VALUE ? '> 0' : `>= ${min}`
    const upper = Number.isFinite(max) ? ` and <= ${max}` : ''
    throw invalidField(`update.patch.${path}`, `a finite number ${lower}${upper}`, patch)
  }
  return patch
}

export function clipPatch(kind: TrackKind, clip: AnyClip, patch: Partial<AnyClip>): Partial<AnyClip> {
  const result: Record<string, unknown> = {}
  const current = clip as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries(patch)) {
    if (key !== 'start' && !relations.includes(key) && !clipFields[kind].includes(key)) {
      throw invalidField('update.patch', `an object with ${kind} fields: start, ${[...relations, ...clipFields[kind]].join(', ')}`, key)
    }
    const base = key === 'transform' ? current.transform ?? { x: 0, y: 0, scale: 1, rotation: 0 } : key === 'crop' ? current.crop ?? FULL_CROP : current[key]
    result[key] = mergeField(key, base, value)
  }
  const crop = result.crop === undefined ? undefined : rectangleIssue(result.crop, 'update.patch.crop', false)
  if (crop) throw new InputError(crop)
  if ('color' in result && !isSolidColor(result.color)) throw invalidField('update.patch.color', 'a #RRGGBB color', result.color)
  const style = 'style' in result ? textStyleIssue(result.style, 'update.patch.style') : undefined
  if (style) throw new InputError(style)
  const transform = result.transform === undefined ? undefined : clipTransformIssue(result.transform, 'update.patch.transform')
  if (transform) throw new InputError(transform)
  if ('effect' in result && result.effect === undefined && kind === 'effect') {
    throw invalidField('update.patch.effect', 'an effect object on an effect clip', null)
  }
  return result as Partial<AnyClip>
}
