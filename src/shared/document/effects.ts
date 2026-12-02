// Procedural motion effects ("youtuber kit": shake, punch zoom, pulse, …).
// Each effect is a closed-form curve over clip-relative time, written twice
// from the same constants: sampleEffect evaluates it in JS for the preview,
// effectExprs emits the identical formula as ffmpeg expressions for the
// export. No keyframe baking — effects compose with keyframes/transforms.

import type { ClipEffect, EffectType, ProjectDocument } from '../types/document'

// pixel: true = a pixel-level effect (glitch/blur/flash) — applied to the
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
  { type: 'vignette', label: 'Viñeta', pixel: true },
  { type: 'program-fade', label: 'Fundido a negro', pixel: true }
]

/** Visible name of each effect, by identifier. The single source of effect names. */
export const EFFECT_LABELS = Object.fromEntries(EFFECTS.map(({ type, label }) => [type, label])) as Record<EffectType, string>

export function isPixelEffect(t: EffectType): boolean {
  return t === 'glitch' || t === 'blur' || t === 'flash' || t === 'vignette' || t === 'program-fade'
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
const FLASH_GAIN = 1 // additive brightness at the flash peak
const FLASH_DECAY = 0.3 // seconds from peak to nothing

export function sampleEffectIntensity(e: ClipEffect, tc: number): number {
  const frames = [...(e.intensityKeyframes ?? [])].sort((a, b) => a.t - b.t)
  if (frames.length === 0) return e.intensity ?? 0.5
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
  brightness: number // additive, 0 = unchanged
  glitchShift: number // px of RGB channel separation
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
      out.glitchShift = Math.max(1, Math.round(GLITCH_FRAC * canvasH * i))
      break
    default:
      break
  }
  return out
}

const n = (v: number): string => String(Number(v.toFixed(6)))

export function effectIntensityExpr(e: ClipEffect, tc: string): string {
  const frames = [...(e.intensityKeyframes ?? [])].sort((a, b) => a.t - b.t)
  if (frames.length === 0) return n(e.intensity ?? 0.5)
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

// Complete ffmpeg filter (with its enable window) for a pixel effect applied
// to the program over [start, end). Mirrors samplePixelEffect.
export function pixelEffectFilter(
  e: ClipEffect,
  start: number,
  end: number,
  canvasH: number,
  effectStart = start
): string | null {
  const i = e.intensity ?? 0.5
  const enable = `:enable='between(t,${n(start)},${n(end)})'`
  switch (e.type) {
    case 'blur':
      return `gblur=sigma=${n(BLUR_SIGMA * i)}${enable}`
    case 'glitch': {
      const d = Math.max(1, Math.round(GLITCH_FRAC * canvasH * i))
      return `rgbashift=rh=${d}:bh=${-d}${enable}`
    }
    case 'flash':
      return `eq=brightness='${n(FLASH_GAIN * i)}*max(0,1-(t-${n(effectStart)})/${n(FLASH_DECAY)})'${enable}`
    default:
      return null
  }
}

// The ellipse and its alpha stops match the Clip Studio overlay.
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

// Pixel filters such as gblur and rgbashift do not accept a per-frame
// expression for every parameter. Bake an automated intensity curve into
// short enabled slices; the preview remains continuous and export closely
// follows it without changing the surrounding timeline.
export function pixelEffectFilters(
  e: ClipEffect,
  start: number,
  end: number,
  canvasH: number
): string[] {
  const frames = e.intensityKeyframes ?? []
  if (frames.length === 0) {
    const filter = pixelEffectFilter(e, start, end, canvasH)
    return filter ? [filter] : []
  }
  const duration = Math.max(0, end - start)
  const slices = Math.max(1, Math.min(90, Math.ceil(duration * 12)))
  const step = duration / slices
  const filters: string[] = []
  for (let index = 0; index < slices; index++) {
    const localStart = index * step
    const localEnd = index === slices - 1 ? duration : (index + 1) * step
    const intensity = sampleEffectIntensity(e, (localStart + localEnd) / 2)
    const filter = pixelEffectFilter(
      { ...e, intensity, intensityKeyframes: undefined },
      start + localStart,
      start + localEnd,
      canvasH,
      start
    )
    if (filter) filters.push(filter)
  }
  return filters
}
