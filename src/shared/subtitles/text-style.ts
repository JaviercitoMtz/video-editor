import { PROJECT_SCHEMA_VERSION, type ProjectDocument, type TextStyle } from '../types/document'
import { FONT_METRICS } from './font-metrics'

export const BUNDLED_FAMILIES = Object.keys(FONT_METRICS)
export const BUNDLED_FACES = Object.values(FONT_METRICS).flatMap(entry => [...entry.faces])
const WINDOWS_METRICS: Readonly<Record<string, { em: number; height: number }>> = {
  arial: { em: 2048, height: 2288 },
  impact: { em: 2048, height: 2498 }
}

export function requestedFontWeight(style: TextStyle): number {
  return style.fontWeight ?? (style.bold ? 700 : 400)
}

export function resolveTextFont(style: TextStyle) {
  const key = style.fontFamily.trim().toLowerCase()
  const family = BUNDLED_FAMILIES.find(name => name.toLowerCase() === key)
  const entry = family ? FONT_METRICS[family as keyof typeof FONT_METRICS] : undefined
  const requested = requestedFontWeight(style)
  const legacy = style.legacyFontSize !== undefined
  const faces = entry ? [...entry.faces] : []
  // Faces are listed in ascending order, so ties prefer the lighter face.
  const face = faces.reduce<(typeof faces)[number] | undefined>((best, next) =>
    !best || Math.abs(next.weight - requested) < Math.abs(best.weight - requested) ? next : best, undefined)
  const metrics = (legacy ? entry?.legacy : face) ??
    (Object.hasOwn(WINDOWS_METRICS, key) ? WINDOWS_METRICS[key] : undefined)
  return {
    family: legacy ? style.fontFamily : face?.family ?? style.fontFamily,
    weight: legacy ? (style.bold ? 700 : 400) : face?.weight ?? requested,
    assScale: metrics ? metrics.height / metrics.em : 1,
    face
  }
}

export function migrateTextStyle(style: TextStyle): TextStyle {
  const legacy: TextStyle = { ...style, legacyFontSize: style.fontSize, legacyShadow: true }
  return { ...legacy, fontSize: style.fontSize / resolveTextFont(legacy).assScale }
}

export function migrateProjectTypography(doc: ProjectDocument): ProjectDocument {
  if ((doc.schemaVersion ?? 1) >= 3) return doc
  return {
    ...doc,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    tracks: doc.tracks.map(track => track.kind === 'text'
      ? { ...track, clips: track.clips.map(clip => ({ ...clip, style: migrateTextStyle(clip.style) })) }
      : track)
  }
}

export function cssTextFont(style: TextStyle, forWrapping = false): string {
  const font = resolveTextFont(style)
  const size = forWrapping ? style.legacyFontSize ?? style.fontSize : style.fontSize
  const family = font.family.replace(/[\r\n]/g, ' ').trim() || 'Arial'
  return `${style.italic ? 'italic ' : ''}${font.weight} ${size}px ${JSON.stringify(family)}`
}

export function displayText(text: string, style: TextStyle): string {
  return style.uppercase ? text.toUpperCase() : text
}

export function mergeTextStyle(current: TextStyle, patch: Partial<TextStyle>): TextStyle {
  const style = { ...current, ...patch }
  if ('bold' in patch && !('fontWeight' in patch)) delete style.fontWeight
  if (patch.legacyFontSize === undefined && ['fontFamily', 'fontSize', 'fontWeight', 'bold'].some(key => Object.hasOwn(patch, key))) delete style.legacyFontSize
  if (!patch.legacyShadow && ('shadowOffsetX' in patch || 'shadowOffsetY' in patch)) delete style.legacyShadow
  return style
}
