import type { TimeRange } from '../document/ops'
import type { EXPORT_QUALITY } from '../export-quality'

export const MAX_REFERENCE_SECONDS = 15
export interface ReferenceChoices {
  quality: keyof typeof EXPORT_QUALITY
  scalePercent: 100 | 75 | 50
  fps: 0 | 24 | 30 | 60
  encoder: 'auto' | 'software' | 'nvenc'
  resourceMode: 'balanced' | 'performance'
  masterLimiter: boolean
}

// Mirror the persisted choices in ExportButton. Never pass arbitrary settings
// (or a renderer-provided output filename) through to the export runner.
export function referenceChoices(value: unknown): ReferenceChoices {
  const src = (value ?? {}) as Partial<ReferenceChoices>
  return {
    quality: src.quality === 'low' || src.quality === 'high' ? src.quality : 'medium',
    scalePercent: src.scalePercent === 75 || src.scalePercent === 50 ? src.scalePercent : 100,
    fps: src.fps === 24 || src.fps === 30 || src.fps === 60 ? src.fps : 0,
    encoder: src.encoder === 'software' || src.encoder === 'nvenc' ? src.encoder : 'auto',
    resourceMode: src.resourceMode === 'performance' ? 'performance' : 'balanced',
    masterLimiter: src.masterLimiter !== false
  }
}

export interface ReferenceRequest {
  id: string
  range: TimeRange
  choices: ReferenceChoices
  programLoudness?: { targetI: -14 | -16 }
}

// ExportButton stores the switch and target separately, even when disabled.
export function referenceProgramLoudness(value: unknown): ReferenceRequest['programLoudness'] {
  const saved = value as { programLoudness?: unknown; targetI?: unknown } | null
  if (saved?.programLoudness !== true) return
  return { targetI: saved.targetI === -16 ? -16 : -14 }
}

export type ReferenceResult =
  | { bytes: Uint8Array<ArrayBuffer> }
  | { error: string }
  | { canceled: true }
