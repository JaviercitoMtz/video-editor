import { ipcRenderer } from 'electron'
import type { ProjectDocument } from '@shared/types/document'
import type { TrackingRequest, MotionResponse } from '@shared/document/motion-tracking'

export const motionTrackingApi = {
  trackMotion: (id: string, doc: ProjectDocument, sequenceId: string | null, request: TrackingRequest, frameOnly = false): Promise<MotionResponse> =>
    ipcRenderer.invoke('motion:run', id, doc, sequenceId, request, frameOnly),
  cancelMotion: (id: string): Promise<void> => ipcRenderer.invoke('motion:cancel', id),
  onMotionProgress: (cb: (id: string, fraction: number) => void): (() => void) => {
    const handler = (_: unknown, id: string, fraction: number) => cb(id, fraction)
    ipcRenderer.on('motion:progress', handler)
    return () => ipcRenderer.off('motion:progress', handler)
  }
}
