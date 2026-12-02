import { create } from 'zustand'

/**
 * Review mode: interface state of the Revisión panel. It is on while the
 * panel is mounted and visible. It never enters the document or the undo
 * history; the timeline reads it to dim, outline and highlight clips, and the
 * global shortcuts call the panel's handlers through it.
 */
export interface ReviewHandlers {
  /** A: accept the current piece and go to the next pending one. */
  acceptAndNext: (clipId: string) => void
  /** Alt+↓ / Alt+↑. */
  step: (direction: 1 | -1) => void
  /** Mayús+Espacio. */
  toggleLoop: () => void
  /** Supr: remove the current piece. Returns false when there is none. */
  removeCurrent: (clipId: string) => boolean
  /** Intro: focus Properties. */
  focusProperties: (clipId: string) => void
}

interface ReviewModeState {
  active: boolean
  /** Clip id of the piece under review. */
  currentId: string | null
  /** Repetir pieza: the viewer loops the current piece. */
  loop: boolean
  handlers: ReviewHandlers | null
  setActive: (active: boolean) => void
  setCurrent: (clipId: string | null) => void
  setLoop: (loop: boolean) => void
  setHandlers: (handlers: ReviewHandlers | null) => void
}

export const useReviewMode = create<ReviewModeState>((set) => ({
  active: false,
  currentId: null,
  loop: false,
  handlers: null,
  setActive: (active) => set(active ? { active } : { active, loop: false }),
  setCurrent: (currentId) => set({ currentId }),
  setLoop: (loop) => set({ loop }),
  setHandlers: (handlers) => set({ handlers })
}))
