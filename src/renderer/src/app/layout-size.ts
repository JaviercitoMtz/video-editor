export function readLayoutSize(
  storage: Pick<Storage, 'getItem'>,
  key: string,
  { min, max }: { min: number; max: number },
  legacyKey: string
): number | null {
  try {
    const value = Number(storage.getItem(key) ?? storage.getItem(legacyKey))
    return Number.isFinite(value) && value > 0 ? Math.min(max, Math.max(min, value)) : null
  } catch {
    return null
  }
}

// Leave room for the 48 px top bar, the divider and at least 158 px of
// tools. At 200% zoom the previous fixed 160 px timeline minimum could put
// the whole scroll port of Textos behind the divider. Keep the saved size
// independent of this temporary viewport constraint.
export function timelineLimits(height: number) {
  const viewport = Math.max(1, height)
  const max = Math.max(22, Math.min(65, Math.floor((viewport - 48 - 1 - 158) * 100 / viewport)))
  const min = Math.min(max, Math.max(22, Math.ceil(Math.min(160, viewport * 0.31) * 100 / viewport)))
  return { min, max }
}
