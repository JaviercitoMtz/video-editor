import { ipcRenderer } from 'electron'
import type { SyncRequest, SyncResult } from '@shared/types/multicam-sync'

export const multicamSyncApi = {
  syncMulticam: (request: SyncRequest): Promise<SyncResult> => ipcRenderer.invoke('multicam:sync', request),
  cancelMulticamSync: (id: string): Promise<void> => ipcRenderer.invoke('multicam:cancel', id)
}
