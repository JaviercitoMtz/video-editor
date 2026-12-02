import type { ClipOrigin } from '../types/document'

/** Accepting or editing a generated clip protects it from regeneration. */
export function ownerKept(clip: { origin?: ClipOrigin }): boolean {
  return Boolean(clip.origin?.touchedByUser || clip.origin?.accepted)
}
