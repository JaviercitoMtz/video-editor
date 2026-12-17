import type { CensorshipRegion, ClipEffect, RegionBounds } from '../types/document'
import { orderedPath } from './motion-path'

export const DEFAULT_CENSORSHIP_REGION: CensorshipRegion = {
  mode: 'blur', x: 0.3, y: 0.3, width: 0.4, height: 0.4
}

export function validBounds(value: unknown): value is RegionBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as RegionBounds
  return [r.x, r.y, r.width, r.height].every(v => typeof v === 'number' && Number.isFinite(v)) &&
    r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 &&
    r.x + r.width <= 1.00000001 && r.y + r.height <= 1.00000001
}

export function isCensorshipRegion(value: unknown): value is CensorshipRegion {
  if (!validBounds(value)) return false
  const r = value as CensorshipRegion
  return (r.mode === 'blur' || r.mode === 'pixelate') &&
    (r.shape === undefined || r.shape === 'rectangle' || r.shape === 'ellipse') &&
    (r.keyframes === undefined || (orderedPath(r.keyframes) && r.keyframes.every(validBounds)))
}

// Align both engines to the chroma grid. Expand outward so rounding never
// exposes a sliver of the requested rectangle on a YUV420 export.
export function censorshipPixels(region: CensorshipRegion, width: number, height: number) {
  const x = Math.min(Math.max(0, width - 2), Math.floor(region.x * width / 2) * 2)
  const y = Math.min(Math.max(0, height - 2), Math.floor(region.y * height / 2) * 2)
  const right = Math.min(width, Math.ceil((region.x + region.width) * width / 2) * 2)
  const bottom = Math.min(height, Math.ceil((region.y + region.height) * height / 2) * 2)
  return { x, y, width: Math.max(2, right - x), height: Math.max(2, bottom - y) }
}

export function censorshipStrength(effect: ClipEffect, canvasHeight: number) {
  const strength = Math.max(0.05, Math.min(1, effect.intensity ?? 0.75))
  // Scale with the output size so changing export resolution keeps the mask.
  return {
    sigma: Math.max(1, canvasHeight * (0.005 + strength * 0.035)),
    block: Math.max(2, Math.round(canvasHeight * (0.008 + strength * 0.06)))
  }
}
