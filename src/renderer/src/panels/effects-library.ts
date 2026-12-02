import type { ClipEffect } from '@shared/types/document'

export interface EffectPreset {
  id: string
  name: string
  effect: ClipEffect
  duration: number
}

const FAVORITES_KEY = 'video-editor.effect-favorites.v1'
const PRESETS_KEY = 'video-editor.effect-presets.v1'
export const EFFECT_LIBRARY_EVENT = 'video-editor:effects-library-changed'

function readJson<T>(key: string, fallback: T): T {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '') as T
    return value ?? fallback
  } catch {
    return fallback
  }
}

function announceChange(): void {
  window.dispatchEvent(new Event(EFFECT_LIBRARY_EVENT))
}

export function loadEffectFavorites(): string[] {
  const value = readJson<unknown>(FAVORITES_KEY, [])
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function toggleEffectFavorite(type: string): string[] {
  const favorites = new Set(loadEffectFavorites())
  if (favorites.has(type)) favorites.delete(type)
  else favorites.add(type)
  const next = [...favorites]
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(next))
  announceChange()
  return next
}

export function loadEffectPresets(): EffectPreset[] {
  const value = readJson<unknown>(PRESETS_KEY, [])
  if (!Array.isArray(value)) return []
  return value.filter(
    (item): item is EffectPreset =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as EffectPreset).id === 'string' &&
      typeof (item as EffectPreset).name === 'string' &&
      typeof (item as EffectPreset).duration === 'number' &&
      typeof (item as EffectPreset).effect?.type === 'string'
  )
}

export function saveEffectPreset(preset: EffectPreset): void {
  const presets = loadEffectPresets()
  const next = [...presets.filter((item) => item.id !== preset.id), preset]
  localStorage.setItem(PRESETS_KEY, JSON.stringify(next))
  announceChange()
}

export function removeEffectPreset(id: string): void {
  localStorage.setItem(
    PRESETS_KEY,
    JSON.stringify(loadEffectPresets().filter((item) => item.id !== id))
  )
  announceChange()
}
