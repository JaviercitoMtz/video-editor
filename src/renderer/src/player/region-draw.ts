import { create } from 'zustand'

// Viewer "draw a zone" mode, shared by the viewer overlay and Properties ▸ Zona.
// UI state only: nothing here touches the document or history.
interface RegionDrawState {
  /** Censorship clip whose rectangle the next viewer drag replaces. */
  clipId: string | null
  start: (clipId: string) => void
  stop: () => void
}

export const useRegionDraw = create<RegionDrawState>((set) => ({
  clipId: null,
  start: (clipId) => set({ clipId }),
  stop: () => set({ clipId: null })
}))
