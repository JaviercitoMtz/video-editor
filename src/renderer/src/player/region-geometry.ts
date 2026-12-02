// Pure geometry for editing a censorship rectangle on the viewer. Rectangles
// are normalized to the program canvas (0..1 from the top-left corner), the
// same space as `ClipEffect.region`. Every result keeps the model's rules: it
// stays inside the canvas and never gets a null width or height.

export interface NormRect {
  x: number
  y: number
  width: number
  height: number
}

export type RegionHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export const REGION_HANDLES: readonly RegionHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

/** Smallest side, as a fraction of the canvas (1 %, like the Properties fields). */
export const MIN_REGION_SIZE = 0.01

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
// Four decimals (0.01 %) keep the fields readable and drop float noise.
const tidy = (value: number): number => Math.round(value * 10000) / 10000

/** Fit a rectangle inside the canvas with at least `min` on each side. */
export function clampRect(rect: NormRect, min = MIN_REGION_SIZE): NormRect {
  const width = tidy(clamp(rect.width, min, 1))
  const height = tidy(clamp(rect.height, min, 1))
  return {
    x: tidy(clamp(rect.x, 0, 1 - width)),
    y: tidy(clamp(rect.y, 0, 1 - height)),
    width,
    height
  }
}

/** Translate without changing the size; stops at the canvas edges. */
export function moveRect(rect: NormRect, dx: number, dy: number): NormRect {
  return clampRect({ ...rect, x: rect.x + dx, y: rect.y + dy })
}

/**
 * Drag one handle by (dx, dy). The opposite edges stay put; an edge stops at
 * the canvas border and `min` before the opposite edge (no flipping).
 */
export function resizeRect(rect: NormRect, handle: RegionHandle, dx: number, dy: number, min = MIN_REGION_SIZE): NormRect {
  let left = rect.x
  let top = rect.y
  let right = rect.x + rect.width
  let bottom = rect.y + rect.height
  if (handle.includes('w')) left = clamp(left + dx, 0, right - min)
  if (handle.includes('e')) right = clamp(right + dx, left + min, 1)
  if (handle.includes('n')) top = clamp(top + dy, 0, bottom - min)
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + min, 1)
  return clampRect({ x: left, y: top, width: right - left, height: bottom - top }, min)
}

/** Rectangle traced from one point to another (any direction), inside the canvas. */
export function rectFromPoints(ax: number, ay: number, bx: number, by: number, min = MIN_REGION_SIZE): NormRect {
  const x0 = clamp(Math.min(ax, bx), 0, 1)
  const y0 = clamp(Math.min(ay, by), 0, 1)
  const x1 = clamp(Math.max(ax, bx), 0, 1)
  const y1 = clamp(Math.max(ay, by), 0, 1)
  return clampRect({ x: x0, y: y0, width: Math.max(min, x1 - x0), height: Math.max(min, y1 - y0) }, min)
}

/** Keyboard edit: arrows move, Alt+arrows resize from the right/bottom edge. */
export function nudgeRect(rect: NormRect, key: string, step: number, resize: boolean): NormRect | null {
  const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0
  const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0
  if (!dx && !dy) return null
  if (!resize) return moveRect(rect, dx, dy)
  return resizeRect(rect, dx ? 'e' : 's', dx, dy)
}

export interface ViewBox {
  width: number
  height: number
}

/** Viewer pixels (relative to the displayed canvas) → normalized 0..1. */
export function viewToNorm(px: number, py: number, view: ViewBox): { x: number; y: number } {
  return { x: view.width > 0 ? px / view.width : 0, y: view.height > 0 ? py / view.height : 0 }
}

/** Normalized rectangle → viewer pixels of the displayed canvas. */
export function normToView(rect: NormRect, view: ViewBox): { left: number; top: number; width: number; height: number } {
  return { left: rect.x * view.width, top: rect.y * view.height, width: rect.width * view.width, height: rect.height * view.height }
}

export function rectContains(rect: NormRect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
}

export function sameRect(a: NormRect, b: NormRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** «20 %», «12,5 %»: one decimal at most, Spanish decimal comma. */
export function percent(value: number): string {
  return `${String(Math.round(value * 1000) / 10).replace('.', ',')} %`
}

export function regionLabel(rect: NormRect): string {
  return `Zona de censura: izquierda ${percent(rect.x)}, arriba ${percent(rect.y)}, ancho ${percent(rect.width)}, alto ${percent(rect.height)}`
}

export const HANDLE_CURSOR: Record<RegionHandle, string> = {
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize'
}

/** Handle position as fractions of the rectangle (0 = left/top, 1 = right/bottom). */
export function handleAnchor(handle: RegionHandle): { fx: number; fy: number } {
  return {
    fx: handle.includes('w') ? 0 : handle.includes('e') ? 1 : 0.5,
    fy: handle.includes('n') ? 0 : handle.includes('s') ? 1 : 0.5
  }
}
