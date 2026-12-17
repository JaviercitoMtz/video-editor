import type { TimeRange } from '@shared/document/ops'
import { MAX_REFERENCE_SECONDS } from '@shared/types/reference-preview'

export const REFERENCE_PREVIEW_EVENT = 'editor:reference-preview'

export function openReferencePreview(): void {
  window.dispatchEvent(new Event(REFERENCE_PREVIEW_EVENT))
}

export function referenceInterval(duration: number, head: number, from: number | null, to: number | null):
  { range: TimeRange; label: string } {
  if (from !== null && to !== null && from >= 0 && from < duration && to > from) {
    const end = Math.min(duration, to, from + MAX_REFERENCE_SECONDS)
    return {
      range: { start: from, end },
      label: end < to ? 'Desde I · tramo recortado' : 'Marcas I y O'
    }
  }
  const start = Math.max(0, Math.min(head - 3, duration - 6))
  return { range: { start, end: Math.min(duration, start + 6) }, label: 'Alrededor del cabezal' }
}
