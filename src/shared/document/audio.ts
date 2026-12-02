import type { AudioProcessing, ScalarKeyframe } from '../types/document'

export function sampleScalarKeyframes(
  keyframes: ScalarKeyframe[] | undefined,
  time: number,
  fallback: number
): number {
  if (!keyframes?.length) return fallback
  const points = [...keyframes].sort((left, right) => left.t - right.t)
  if (time <= points[0].t) return points[0].value
  if (time >= points[points.length - 1].t) return points[points.length - 1].value
  const rightIndex = points.findIndex((point) => point.t >= time)
  const left = points[rightIndex - 1]
  const right = points[rightIndex]
  const progress = (time - left.t) / Math.max(1e-9, right.t - left.t)
  return left.value + (right.value - left.value) * progress
}

export function upsertScalarKeyframe(
  keyframes: ScalarKeyframe[] | undefined,
  keyframe: ScalarKeyframe
): ScalarKeyframe[] {
  const time = Math.max(0, Number(keyframe.t.toFixed(3)))
  const next = (keyframes ?? []).filter((point) => Math.abs(point.t - time) > 1e-3)
  next.push({ t: time, value: keyframe.value })
  return next.sort((left, right) => left.t - right.t)
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20)
}

export function hasAudioProcessing(processing?: AudioProcessing): boolean {
  if (!processing) return false
  const eq = processing.equalizer
  const compressor = processing.compressor
  return Boolean(
    Math.abs(processing.pan ?? 0) > 1e-4 ||
      Math.abs(processing.noiseReduction ?? 0) > 1e-4 ||
      processing.normalize ||
      (eq && (eq.low !== 0 || eq.mid !== 0 || eq.high !== 0)) ||
      compressor?.enabled
  )
}
