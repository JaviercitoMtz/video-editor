// What the Efectos panel says about each effect and how its search matches.
// Pure functions: the panel and its tests share them.
import type { ClipEffect, EffectType } from '@shared/types/document'
import { EFFECTS } from '@shared/document/effects'
import { isCensorshipRegion } from '@shared/document/censorship'
import { words } from '@renderer/app/action-search'
import type { EffectPreset } from './effects-library'

export type EffectGroup = 'movimiento' | 'imagen'
/** What an effect changes: the video only, or the video and the texts on top. */
export type EffectScope = 'video' | 'todo'

export interface EffectMeta {
  description: string
  group: EffectGroup
  scope: EffectScope
  keywords: string
}

const META: Record<EffectType, EffectMeta> = {
  shake: { description: 'Cámara en mano', group: 'movimiento', scope: 'video', keywords: 'shake temblor vibrar terremoto camara' },
  'zoom-in': { description: 'Golpe rápido hacia el sujeto', group: 'movimiento', scope: 'video', keywords: 'zoom in punch acercar golpe impacto' },
  'zoom-out': { description: 'Se aleja del sujeto', group: 'movimiento', scope: 'video', keywords: 'zoom out alejar' },
  pulse: { description: 'Latido de escala para golpes y ritmo', group: 'movimiento', scope: 'video', keywords: 'pulse beat latido ritmo' },
  wiggle: { description: 'Balanceo de lado a lado', group: 'movimiento', scope: 'video', keywords: 'wiggle balanceo vaiven' },
  spin: { description: 'Giro continuo', group: 'movimiento', scope: 'video', keywords: 'spin rotar girar' },
  glitch: { description: 'Canales de color separados', group: 'imagen', scope: 'video', keywords: 'glitch rgb interferencia error' },
  blur: { description: 'Desenfoca todo durante un rato', group: 'imagen', scope: 'video', keywords: 'blur desenfocar borroso' },
  flash: { description: 'Golpe de brillo', group: 'imagen', scope: 'video', keywords: 'flash brillo blanco' },
  vignette: { description: 'Oscurece los bordes de la imagen', group: 'imagen', scope: 'video', keywords: 'vignette vineta bordes oscuros' },
  grayscale: { description: 'Convierte los colores en tonos de gris', group: 'imagen', scope: 'video', keywords: 'grayscale blanco negro byn gris grises monocromo desaturar sin color' },
  sepia: { description: 'Tono marrón de foto antigua', group: 'imagen', scope: 'video', keywords: 'sepia antiguo vintage retro viejo calido' },
  invert: { description: 'Invierte colores y luces', group: 'imagen', scope: 'video', keywords: 'invert invertir negativo colores' },
  'program-fade': { description: 'Funde todo a negro, textos incluidos', group: 'imagen', scope: 'todo', keywords: 'fade fundido negro salida final' }
}

export function effectMeta(type: string): EffectMeta {
  return isKnownEffect(type) ? META[type] : { description: '', group: 'imagen', scope: 'video', keywords: '' }
}

export const SCOPE_TEXT: Record<EffectScope, string> = {
  video: 'Solo el video, sin textos',
  todo: 'Video y textos'
}

const LABELS = new Map<string, string>(EFFECTS.map(({ type, label }) => [type, label]))
export const effectLabel = (type: string): string => LABELS.get(type) ?? type
export const isKnownEffect = (type: unknown): type is EffectType => typeof type === 'string' && LABELS.has(type)

/**
 * True when every word of the query starts a word of the text (or, from three
 * letters on, sits inside one). No case, no accents: «vineta» finds «Viñeta»,
 * «camara» finds «Cámara en mano», «desenfocar zona» only the zone blur.
 */
export function matchesQuery(text: string, query: string): boolean {
  const tokens = words(query)
  if (!tokens.length) return true
  const haystack = words(text)
  return tokens.every((token) => haystack.some((word) => word.startsWith(token) || (token.length >= 3 && word.includes(token))))
}

export function effectMatches(type: string, query: string, name = effectLabel(type)): boolean {
  const meta = effectMeta(type)
  return matchesQuery(`${name} ${effectLabel(type)} ${meta.description} ${meta.keywords}`, query)
}

export const CENSORSHIP_ITEMS = [
  {
    mode: 'pixelate' as const,
    label: 'Pixelar zona',
    added: 'Pixelado de zona',
    description: 'Mosaico sobre un rectángulo',
    keywords: 'censura pixelado pixelate mosaico ocultar tapar cara matricula zona region'
  },
  {
    mode: 'blur' as const,
    label: 'Desenfocar zona',
    added: 'Desenfoque de zona',
    description: 'Desenfoque sobre un rectángulo',
    keywords: 'censura desenfoque borroso blur ocultar tapar cara matricula zona region'
  }
]

export function censorshipMatches(item: (typeof CENSORSHIP_ITEMS)[number], query: string): boolean {
  return matchesQuery(`${item.label} ${item.description} ${item.keywords}`, query)
}

const finiteIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

/**
 * A saved preset the panel can insert, rebuilt from known fields only; null
 * for one this version cannot use (unknown type, bad duration or region…).
 * Stored presets are left untouched, so a newer version can still read them.
 */
export function usablePreset(value: EffectPreset): EffectPreset | null {
  const effect = value.effect as Partial<ClipEffect> | undefined
  if (!effect || !isKnownEffect(effect.type)) return null
  if (!Number.isFinite(value.duration) || value.duration <= 0) return null
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  if (!name) return null
  const clean: ClipEffect = { type: effect.type }
  if (effect.intensity !== undefined) {
    if (!finiteIn(effect.intensity, 0, 1)) return null
    clean.intensity = effect.intensity
  }
  if (effect.freq !== undefined) {
    if (!finiteIn(effect.freq, 0, Number.MAX_VALUE)) return null
    clean.freq = effect.freq
  }
  if (effect.region !== undefined) {
    if (effect.type !== 'blur' || !isCensorshipRegion(effect.region)) return null
    const { x, y, width, height, mode } = effect.region
    clean.region = { x, y, width, height, mode }
    if (effect.region.shape) clean.region.shape = effect.region.shape
    if (effect.region.keyframes?.length) {
      clean.region.keyframes = effect.region.keyframes.map(({ t, x, y, width, height }) => ({ t, x, y, width, height }))
    }
  }
  if (effect.intensityKeyframes !== undefined) {
    const frames = effect.intensityKeyframes
    if (!Array.isArray(frames) || (clean.region && frames.length)) return null
    if (!frames.every((frame) => frame && finiteIn(frame.t, 0, Number.MAX_VALUE) && finiteIn(frame.value, 0, 1))) return null
    clean.intensityKeyframes = frames.map(({ t, value }) => ({ t, value }))
  }
  return { id: value.id, name: name.slice(0, 80), effect: clean, duration: value.duration }
}
