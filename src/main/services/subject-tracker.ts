import type { RegionBounds } from '@shared/types/document'
import type { TrackingSample } from '@shared/document/motion-tracking'

// A sparse patch plus a narrow ring of context. The ring lets a plain object
// stand out against the background without requiring detail on the object.
const SIDE = 15
const COUNT = SIDE * SIDE
const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v))
interface Match extends RegionBounds { score: number; rank: number }

/** A different box can fix this. Decode errors and timeouts have other remedies. */
export class SubjectSelectionError extends Error {}

function patch(frame: TrackingSample, rect: RegionBounds, values: Float32Array): number {
  const { pixels, width, height } = frame
  let sum = 0
  let square = 0
  for (let y = 0; y < SIDE; y++) {
    const iy = clamp(Math.floor(rect.y + (y - 0.5) / (SIDE - 2) * rect.height), height - 1)
    for (let x = 0; x < SIDE; x++) {
      const ix = clamp(Math.floor(rect.x + (x - 0.5) / (SIDE - 2) * rect.width), width - 1)
      const i = (iy * width + ix) * 3
      const luma = pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114
      values[y * SIDE + x] = luma
      sum += luma
      square += luma * luma
    }
  }
  const mean = sum / COUNT
  const contrast = Math.sqrt(Math.max(0, square / COUNT - mean * mean))
  if (contrast < 5) return 0
  for (let i = 0; i < COUNT; i++) values[i] = (values[i] - mean) / contrast
  return contrast
}

/** Normalized cross-correlation with a fixed reference and a slowly adapting
 * template. Keep only the best sample; never train on a failed match. */
export class SubjectTracker {
  private readonly reference = new Float32Array(COUNT)
  private readonly recent: Float32Array
  private readonly candidate = new Float32Array(COUNT)
  private readonly initial: RegionBounds
  private current: RegionBounds
  private vx = 0
  private vy = 0
  constructor(frame: TrackingSample, bounds: RegionBounds) {
    this.initial = {
      x: bounds.x * frame.width, y: bounds.y * frame.height,
      width: bounds.width * frame.width, height: bounds.height * frame.height
    }
    const { width, height } = this.initial
    if (Math.min(width, height) < 8) throw new SubjectSelectionError('Amplía la zona para que el sujeto ocupe al menos 8 píxeles en la muestra.')
    if (!patch(frame, this.initial, this.reference)) {
      throw new SubjectSelectionError('La zona tiene poco contraste. Incluye un borde o algún detalle reconocible del sujeto.')
    }
    this.current = this.initial
    this.recent = this.reference.slice()
  }

  next(frame: TrackingSample): { bounds: RegionBounds; confidence: number } | undefined {
    const prev = this.current
    const short = Math.min(prev.width, prev.height)
    const cx = prev.x + prev.width / 2, cy = prev.y + prev.height / 2
    const predictedX = cx + this.vx, predictedY = cy + this.vy
    const step = Math.max(1, Math.min(4, Math.floor(short / 10)))
    const radius = Math.ceil(Math.min(36, Math.max(13, short * 0.6)) / step) * step
    let best: Match | undefined
    const candidates: Match[] = []
    const test = (x: number, y: number, scale: number, coarse = false) => {
      const width = prev.width * scale, height = prev.height * scale
      if (width < this.initial.width * 0.5 || width > this.initial.width * 2 ||
          width > frame.width || height > frame.height || Math.min(width, height) < 8) return
      const rect = {
        x: clamp(x - width / 2, frame.width - width),
        y: clamp(y - height / 2, frame.height - height), width, height
      }
      if (!patch(frame, rect, this.candidate)) return
      let reference = 0, recent = 0
      for (let i = 0; i < COUNT; i++) {
        reference += this.candidate[i] * this.reference[i]
        recent += this.candidate[i] * this.recent[i]
      }
      const score = (reference * 0.36 + recent * 0.64) / COUNT
      const distance = Math.hypot(x - predictedX, y - predictedY)
      const rank = score - 0.035 * distance / radius - Math.abs(1 - scale) * 0.4
      const result = { ...rect, score, rank }
      if (coarse) candidates.push(result)
      if (!best || rank > best.rank) best = result
    }

    for (let dy = -radius; dy <= radius; dy += step) {
      for (let dx = -radius; dx <= radius; dx += step) test(predictedX + dx, predictedY + dy, 1, true)
    }
    if (!best) return
    const coarseX = best.x + best.width / 2, coarseY = best.y + best.height / 2
    for (const scale of [1, 0.96, 1.04]) {
      for (let dy = -step; dy <= step; dy++) {
        for (let dx = -step; dx <= step; dx++) test(coarseX + dx, coarseY + dy, scale)
      }
    }
    if (best.score < 0.56) return
    const match = best
    const rival = candidates.some(other =>
      Math.hypot(other.x - match.x, other.y - match.y) > Math.max(7, short * 0.6) &&
      other.rank > match.rank - 0.018)
    if (rival) return
    patch(frame, best, this.candidate)
    if (best.score > 0.68) {
      let energy = 0
      for (let i = 0; i < COUNT; i++) {
        this.recent[i] = 0.85 * this.recent[i] + 0.15 * this.candidate[i]
        energy += this.recent[i] ** 2
      }
      const norm = Math.sqrt(energy / COUNT)
      for (let i = 0; i < COUNT; i++) this.recent[i] /= norm
    }
    this.vx = this.vx * 0.3 + (best.x + best.width / 2 - cx) * 0.7
    this.vy = this.vy * 0.3 + (best.y + best.height / 2 - cy) * 0.7
    this.current = best
    return {
      confidence: clamp(best.score, 1),
      bounds: {
        x: best.x / frame.width, y: best.y / frame.height,
        width: best.width / frame.width, height: best.height / frame.height
      }
    }
  }
}
