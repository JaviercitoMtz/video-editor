import type { AssetType, ClipCrop } from '../types/document'

export const FULL_CROP: ClipCrop = { x: 0, y: 0, width: 1, height: 1 }

export function isClipCrop(value: unknown): value is ClipCrop {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { x, y, width, height } = value as ClipCrop
  return [x, y, width, height].every(Number.isFinite) &&
    x >= 0 && y >= 0 && x < 1 && y < 1 && width > 0 && height > 0 &&
    x + width <= 1 && y + height <= 1
}

export function isSolidColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

export function isStillAsset(type?: AssetType): boolean {
  return type === 'image' || type === 'color'
}

export function cropPixels(crop: ClipCrop, width: number, height: number) {
  const x = Math.floor(crop.x * width)
  const y = Math.floor(crop.y * height)
  return {
    x,
    y,
    width: Math.max(1, Math.floor((crop.x + crop.width) * width) - x),
    height: Math.max(1, Math.floor((crop.y + crop.height) * height) - y)
  }
}
