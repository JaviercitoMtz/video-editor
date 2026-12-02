// Short screen reader notices of the editor. One polite live region
// (`Announcer`) speaks them; anything can call `announce`.

type Listener = (text: string) => void
const listeners = new Set<Listener>()

/** Says `text` through the global polite live region. Repeating a text says it again. */
export function announce(text: string): void {
  const clean = text.trim()
  if (!clean) return
  for (const listener of listeners) listener(clean)
}

/** Used by `Announcer`; returns the unsubscribe function. */
export function onAnnounce(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const TOOL_NAMES = {
  select: 'Seleccionar',
  blade: 'Cuchilla',
  roll: 'Rodar corte',
  slip: 'Deslizar contenido',
  slide: 'Desplazar clip'
} as const

interface HistoryState {
  past: readonly unknown[]
  future: readonly unknown[]
  doc: { tracks: unknown }
}

/**
 * Whether a store change was an undo or a redo. An undo is the only change
 * that moves one entry from `past` to `future`; a redo moves the first entry
 * of `future` back, and the restored document shares its tracks with that
 * entry (or the entry itself goes to `past` when it was not a document). A
 * new edit also empties `future`, but its document is a new one.
 */
export function historyChange(prev: HistoryState, next: HistoryState): 'undo' | 'redo' | null {
  if (next.past.length === prev.past.length - 1 && next.future.length === prev.future.length + 1) return 'undo'
  if (prev.future.length === 0 || next.future.length !== prev.future.length - 1) return null
  if (next.past.length !== prev.past.length + 1 && next.past.length !== prev.past.length) return null
  const entry = prev.future[0]
  const last = next.past[next.past.length - 1]
  if (last === entry) return 'redo'
  const tracks = entry && typeof entry === 'object' && 'tracks' in entry ? (entry as { tracks: unknown }).tracks : undefined
  return tracks !== undefined && next.doc.tracks === tracks && prev.doc.tracks !== tracks ? 'redo' : null
}

/** «1 clip» / «3 clips». */
export function clipCount(count: number): string {
  return count === 1 ? '1 clip' : `${count} clips`
}
