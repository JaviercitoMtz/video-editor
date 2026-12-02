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
