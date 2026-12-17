import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { SyncRequest, SyncResult } from '@shared/types/multicam-sync'
import { syncMulticam } from '../services/multicam-sync'

function editor({ sender, senderFrame }: IpcMainInvokeEvent) {
  if (!BrowserWindow.fromWebContents(sender) || senderFrame !== sender.mainFrame) {
    throw new Error('Abre el monitor en la ventana del editor.')
  }
  return sender
}

export function registerMulticamSyncIpc(): void {
  const jobs = new Map<number, { id: string; controller: AbortController }>()
  ipcMain.handle('multicam:sync', async (event, request: SyncRequest): Promise<SyncResult> => {
    const sender = editor(event)
    const owner = sender.id
    if (jobs.has(owner)) return { error: 'Espera a que termine el análisis anterior.' }
    const job = { id: request?.id, controller: new AbortController() }
    jobs.set(owner, job)
    const cancel = () => job.controller.abort()
    sender.once('destroyed', cancel)
    sender.once('render-process-gone', cancel)
    sender.once('did-start-loading', cancel)
    try {
      return await syncMulticam(request, job.controller.signal)
    } finally {
      jobs.delete(owner)
      sender.off('destroyed', cancel)
      sender.off('render-process-gone', cancel)
      sender.off('did-start-loading', cancel)
    }
  })
  ipcMain.handle('multicam:cancel', (event, id: string) => {
    const job = jobs.get(editor(event).id)
    if (job && job.id === id) job.controller.abort()
  })
}
