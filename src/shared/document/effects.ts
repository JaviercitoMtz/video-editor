// Procedural motion effects ("youtuber kit": shake, punch zoom, pulse, …).
// Each effect is a closed-form curve over clip-relative time, written twice
// from the same constants: sampleEffect evaluates it in JS for the preview,
// effectExprs emits the identical formula as ffmpeg expressions for the
// export. No keyframe baking — effects compose with keyframes/transforms.

import type { ClipEffect, EffectClip, EffectType, ProjectDocument } from '../types/document'

// pixel: true = a pixel-level effect applied to the
// composited program via a timeline EffectClip, not per-clip transform math.
// `label` is the Spanish name the editor shows everywhere (panel, timeline,
// Properties, review). The `type` is the API and project identifier: never
// translate or rename it.
export const EFFECTS: Array<{ type: EffectType; label: string; pixel?: boolean }> = [
  { type: 'shake', label: 'Sacudida' },
  { type: 'zoom-in', label: 'Acercar (golpe)' },
  { type: 'zoom-out', label: 'Alejar' },
  { type: 'pulse', label: 'Pulso (ritmo)' },
  { type: 'wiggle', label: 'Oscilación' },
  { type: 'spin', label: 'Giro' },
  { type: 'glitch', label: 'Interferencia RGB', pixel: true },
  { type: 'blur', label: 'Desenfoque', pixel: true },
  { type: 'flash', label: 'Destello', pixel: true },
  { type: 'grayscale', label: 'Blanco y negro', pixel: true },
  { type: 'sepia', label: 'Sepia', pixel: true },
  { type: 'invert', label: 'Negativo', pixel: true },
  { type: 'vignette', label: 'Viñeta', pixel: true },
  { type: 'program-fade', label: 'Fundido a negro', pixel: true }
]

/** Visible name of each effect, by identifier. The single source of effect names. */
export const EFFECT_LABELS = Object.fromEntries(EFFECTS.map(({ type, label }) => [type, label])) as Record<EffectType, string>

const PIXEL_EFFECTS = new Set(EFFECTS.filter(effect => effect.pixel).map(effect => effect.type))

export function isPixelEffect(t: EffectType): boolean {
  return PIXEL_EFFECTS.has(t)
}

// Stable sorting preserves track and clip order when two effects start together.
export function compareTimelineEffects(a: EffectClip, b: EffectClip): number {
  const phase = (clip: EffectClip) => clip.effect.region ? 2 : clip.effect.type === 'vignette' ? 1 : 0
  return phase(a) - phase(b) || a.start - b.start
}

// Default frequency per effect; 0 = the effect has no frequency parameter.
export const DEFAULT_FREQ: Record<EffectType, number> = {
  shake: 9,
  'zoom-in': 0,
  'zoom-out': 0,
  pulse: 2,
  wiggle: 1.2,
  spin: 0.5,
  glitch: 0,
  blur: 0,
  flash: 0,
  grayscale: 0,
  sepia: 0,
  invert: 0,
  vignette: 0,
  'program-fade': 0
}

export function programFades(doc: ProjectDocument) {
  return doc.tracks.flatMap(track => track.kind === 'effect' && !track.hidden
    ? track.clips.filter(clip => clip.effect.type === 'program-fade') : [])
}

export function programFadeOpacity(fades: ReturnType<typeof programFades>, time: number): number {
  let transmission = 1
  for (const clip of fades) {
    if (time < clip.start || time >= clip.end) continue
    const elapsed = time - clip.start
    transmission *= 1 - elapsed / (clip.end - clip.start) * sampleEffectIntensity(clip.effect, elapsed)
  }
  return 1 - transmission
}

const TAU = Math.PI * 2

// Amplitude constants at intensity 1 (intensity scales linearly).
const SHAKE_AMP = 0.04 // × canvas height, px
const ZOOM_AMT = 0.4 // extra scale
const PULSE_AMP = 0.2 // extra scale
const WIGGLE_DEG = 24 // degrees
const GLITCH_FRAC = 0.02 // RGB channel shift, × canvas height, px
const BLUR_SIGMA = 12 // gaussian sigma, px (CSS blur radius = sigma)
const FLASH_GAIN = 1 // extra RGB gain at the flash peak
const FLASH_DECAY = 0.3 // seconds from peak to nothing

// At half strength invert would flatten every pixel to middle gray.
export function defaultEffectIntensity(type: EffectType): number {
  return type === 'grayscale' || type === 'sepia' || type === 'invert' ? 1 : 0.5
}

export function sampleEffectIntensity(e: ClipEffect, tc: number): number {
  const frames = [...(e.intensityKeyframes ?? [])].sort((a, b) => a.t - b.t)
  if (frames.length === 0) return e.intensity ?? defaultEffectIntensity(e.type)
  if (tc <= frames[0].t) return frames[0].value
  const last = frames[frames.length - 1]
  if (tc >= last.t) return last.value
  for (let index = 1; index < frames.length; index++) {
    const right = frames[index]
    if (tc > right.t) continue
    const left = frames[index - 1]
    const span = Math.max(0.000001, right.t - left.t)
    const u = (tc - left.t) / span
    return left.value + (right.value - left.value) * u
  }
  return last.value
}

function params(e: ClipEffect, tc: number): { i: number; f: number } {
  return { i: sampleEffectIntensity(e, tc), f: e.freq ?? DEFAULT_FREQ[e.type] }
}

export interface EffectSample {
  dx: number // px
  dy: number // px
  scale: number // multiplier
  rot: number // degrees, additive
}

// Effect contribution at clip-relative time tc (timeline seconds).
export function sampleEffect(
  e: ClipEffect,
  tc: number,
  dur: number,
  canvasH: number
): EffectSample {
  const { i, f } = params(e, tc)
  const out: EffectSample = { dx: 0, dy: 0, scale: 1, rot: 0 }
  const u = Math.min(1, Math.max(0, dur > 0 ? tc / dur : 1))
  switch (e.type) {
    case 'shake': {
      // Two incommensurate sines per axis read as organic camera shake.
      const A = SHAKE_AMP * canvasH * i
      out.dx = A * (Math.sin(TAU * f * tc) + 0.5 * Math.sin(TAU * f * 2.7 * tc + 1.7))
      out.dy = A * (Math.cos(TAU * f * 1.3 * tc + 0.9) + 0.5 * Math.sin(TAU * f * 3.1 * tc))
      break
    }
    case 'zoom-in':
      out.scale = 1 + ZOOM_AMT * i * (1 - (1 - u) ** 2) // ease-out over the clip
      break
    case 'zoom-out':
      out.scale = 1 + ZOOM_AMT * i * (1 - u) ** 2
      break
    case 'pulse':
      out.scale = 1 + PULSE_AMP * i * Math.abs(Math.sin(Math.PI * f * tc))
      break
    case 'wiggle':
      out.rot = WIGGLE_DEG * i * Math.sin(TAU * f * tc)
      break
    case 'spin':
      out.rot = 360 * f * tc
      break
    default:
      break // pixel effects contribute no motion
  }
  return out
}

export interface PixelSample {
  blur: number // gaussian sigma / CSS blur px
  brightness: number // RGB multiplier minus one
  glitchShift: number // px of RGB channel separation
  colorFilter?: string // native Canvas CSS filter
}

// Pixel-effect values at clip-relative time tc, for the preview compositor.
export function samplePixelEffect(e: ClipEffect, tc: number, canvasH: number): PixelSample {
  const { i } = params(e, tc)
  const out: PixelSample = { blur: 0, brightness: 0, glitchShift: 0 }
  switch (e.type) {
    case 'blur':
      out.blur = BLUR_SIGMA * i
      break
    case 'flash':
      out.brightness = FLASH_GAIN * i * Math.max(0, 1 - tc / FLASH_DECAY)
      break
    case 'glitch':
      out.glitchShift = i > 0 ? Math.max(1, Math.round(GLITCH_FRAC * canvasH * i)) : 0
      break
    case 'grayscale':
    case 'sepia':
    case 'invert':
      if (i > 0) out.colorFilter = `${e.type}(${i})`
      break
    default:
      break
  }
  return out
}

const n = (v: number): string => String(Number(v.toFixed(6)))

export function effectIntensityExpr(e: ClipEffect, tc: string): string {
  const frames = [...(e.intensityKeyframes ?? [])].sort((a, b) => a.t - b.t)
  if (frames.length === 0) return n(e.intensity ?? defaultEffectIntensity(e.type))
  let expression = n(frames[frames.length - 1].value)
  for (let index = frames.length - 1; index > 0; index--) {
    const left = frames[index - 1]
    const right = frames[index]
    const span = Math.max(0.000001, right.t - left.t)
    const interpolation = `${n(left.value)}+(${n(right.value - left.value)})*(${tc}-${n(left.t)})/${n(span)}`
    expression = `if(lt(${tc},${n(right.t)}),${interpolation},${expression})`
  }
  return `if(lt(${tc},${n(frames[0].t)}),${n(frames[0].value)},${expression})`
}

export interface EffectExprs {
  dx?: string // px, additive
  dy?: string
  scale?: string // multiplier
  rot?: string // degrees, additive
}

// Same curves as sampleEffect, as ffmpeg expressions. `tc` is an expression
// for clip-relative time (e.g. 't' or '(t-3.5)').
export function effectExprs(
  e: ClipEffect,
  tc: string,
  dur: number,
  canvasH: number
): EffectExprs {
  const i = effectIntensityExpr(e, tc)
  const f = e.freq ?? DEFAULT_FREQ[e.type]
  const uExpr = `clip(${tc}/${n(Math.max(dur, 0.001))},0,1)`
  switch (e.type) {
    case 'shake': {
      const A = `${n(SHAKE_AMP * canvasH)}*(${i})`
      return {
        dx: `${A}*(sin(${n(TAU * f)}*${tc})+0.5*sin(${n(TAU * f * 2.7)}*${tc}+1.7))`,
        dy: `${A}*(cos(${n(TAU * f * 1.3)}*${tc}+0.9)+0.5*sin(${n(TAU * f * 3.1)}*${tc}))`
      }
    }
    case 'zoom-in':
      return { scale: `1+${n(ZOOM_AMT)}*(${i})*(1-pow(1-${uExpr},2))` }
    case 'zoom-out':
      return { scale: `1+${n(ZOOM_AMT)}*(${i})*pow(1-${uExpr},2)` }
    case 'pulse':
      return { scale: `1+${n(PULSE_AMP)}*(${i})*abs(sin(${n(Math.PI * f)}*${tc}))` }
    case 'wiggle':
      return { rot: `${n(WIGGLE_DEG)}*(${i})*sin(${n(TAU * f)}*${tc})` }
    case 'spin':
      return { rot: `${n(360 * f)}*${tc}` }
    default:
      return {} // pixel effects have no motion expressions
  }
}

// Full-strength CSS filter matrices, in sRGB. The program is opaque, so
// alpha supplies the constant 255 needed for invert's additive term.
const COLOR_MATRICES = {
  grayscale: {
    rr: 0.2126, rg: 0.7152, rb: 0.0722,
    gr: 0.2126, gg: 0.7152, gb: 0.0722,
    br: 0.2126, bg: 0.7152, bb: 0.0722
  },
  sepia: {
    rr: 0.393, rg: 0.769, rb: 0.189,
    gr: 0.349, gg: 0.686, gb: 0.168,
    br: 0.272, bg: 0.534, bb: 0.131
  },
  invert: { rr: -1, ra: 1, gg: -1, ga: 1, bb: -1, ba: 1 },
  flash: { rr: 1 + FLASH_GAIN, gg: 1 + FLASH_GAIN, bb: 1 + FLASH_GAIN }
}

// Evaluate native filter options once per frame. sendcmd and the filtergraph
// each consume an escaping level before the expression parser sees commas.
function animatedFilter(name: string, index: number, start: number, end: number, options: Record<string, string>): string {
  const target = `${name}@fx${index}`
  const commands = Object.entries(options).map(([key, expr]) =>
    `[expr] ${target} ${key} ${expr.replaceAll(',', '\\\\,')}`
  )
  // sendcmd compares microsecond timestamps. Include a small margin around
  // fractional frame boundaries. The filter's enable guard owns visibility.
  const interval = `${n(Math.max(0, start - 0.00001))}-${n(end + 0.00001)}`
  return `sendcmd=c='${interval} ${commands.join(',')}',${target}=`
}

// Complete FFmpeg filter for [start, end). Only animated effects need
// runtime commands. Each targets its own filter, including overlapping FX.
export function pixelEffectFilter(
  e: ClipEffect,
  start: number,
  end: number,
  canvasH: number,
  index = 0,
  guard = `gte(t,${start})*lt(t,${end})`,
  time = 'T'
): string | null {
  const i = e.intensity ?? defaultEffectIntensity(e.type)
  const animated = !!e.intensityKeyframes?.length
  if (!animated && i === 0) return null
  const elapsed = `(${time}-${start})`
  const intensity = effectIntensityExpr(e, elapsed)
  const enable = `enable='${guard}'`
  switch (e.type) {
    case 'blur': {
      if (!animated) return `gblur=sigma=${n(BLUR_SIGMA * i)}:${enable}`
      const sigma = `${BLUR_SIGMA}*(${intensity})`
      return animatedFilter('gblur', index, start, end, { sigma, sigmaV: sigma }) + enable
    }
    case 'glitch': {
      if (!animated) {
        const d = samplePixelEffect(e, 0, canvasH).glitchShift
        return `rgbashift=rh=${-d}:gh=${d}:bh=${d}:${enable}`
      }
      const d = `if(gt(${intensity},0),max(1,round(${n(GLITCH_FRAC * canvasH)}*(${intensity}))),0)`
      return animatedFilter('rgbashift', index, start, end, { rh: `-${d}`, gh: d, bh: d }) + enable
    }
    case 'grayscale':
    case 'sepia':
    case 'invert':
    case 'flash': {
      const amount = e.type === 'flash'
        ? `(${intensity})*max(0,1-${elapsed}/${FLASH_DECAY})`
        : intensity
      const options: Record<string, string> = {}
      const dynamic = animated || e.type === 'flash'
      for (const [key, value] of Object.entries(COLOR_MATRICES[e.type])) {
        const identity = key[0] === key[1] ? 1 : 0
        const delta = value - identity
        options[key] = dynamic ? `${identity}+(${n(delta)})*(${amount})` : n(identity + delta * i)
      }
      const mixer = dynamic
        ? animatedFilter('colorchannelmixer', index, start, end, options)
        : `colorchannelmixer=${Object.entries(options).map(([k, v]) => `${k}=${v}`).join(':')}:`
      // Use rounded YUV→RGB conversion to avoid darkening the program on
      // entry to the RGB chain, including frames where the mixer is off.
      return `scale=flags=accurate_rnd+full_chroma_int,format=rgba,${mixer}${enable}`
    }
    default:
      return null
  }
}

// The ellipse and its alpha stops match the MTZ reel overlay.
export const VIGNETTE_RADII = { x: 0.62, y: 0.48 }
export const VIGNETTE_STOPS = [
  [0.35, 0], [0.7, 0.55], [1, 0.92]
] as const

export function vignetteAlphaExpr(e: ClipEffect, start: number): string {
  const { x, y } = VIGNETTE_RADII
  const radius = `hypot(((X+0.5)/W-0.5)/${x},((Y+0.5)/H-0.5)/${y})`
  const [[inner], [middle, midAlpha], [outer, maxAlpha]] = VIGNETTE_STOPS
  const alpha = [
    `${midAlpha}*clip((ld(0)-${inner})/(${middle}-${inner}),0,1)`,
    `(${maxAlpha}-${midAlpha})*clip((ld(0)-${middle})/(${outer}-${middle}),0,1)`
  ].join('+')
  const intensity = effectIntensityExpr(e, `(T-(${start}))`)
  return `st(0,${radius});255*(${alpha})*(${intensity})`
}
