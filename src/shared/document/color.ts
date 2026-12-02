// FFmpeg eq applies a power curve to the stored luma. Keep the same range
// and exponent in the browser, which receives already-decoded RGB frames.
export function videoGamma(gamma: number | undefined): number {
  return Math.max(0.1, Math.min(3, gamma ?? 1))
}

export function gammaExponent(gamma: number): number {
  return 1 / gamma
}
