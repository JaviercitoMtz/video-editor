import type { CanvasSpec } from './types/document'

/** Keep the original canvas at 100%; the compiler scales to even dimensions otherwise. */
export function exportSize(canvas: Pick<CanvasSpec, 'width' | 'height'>, scalePercent = 100) {
  if (scalePercent === 100) return { width: canvas.width, height: canvas.height }
  const even = (dimension: number): number => Math.max(2, Math.round((dimension * scalePercent) / 100 / 2) * 2)
  return { width: even(canvas.width), height: even(canvas.height) }
}
