import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { isProjectDocument } from '@shared/document/validation'
import type { ProjectDocument } from '@shared/types/document'
import type { TrackingRequest, MotionResponse } from '@shared/document/motion-tracking'
import { analyzeMotion } from '../services/motion-tracking'

export function registerMotionTrackingIpc(pathsAllowed: (doc: ProjectDocument) => boolean): void {
  const pending = new Map<number, { id: string; controller: AbortController }>()
  app.on('before-quit', () => pending.forEach(job => job.controller.abort()))
  const isEditor = (e: IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender) && e.senderFrame === e.sender.mainFrame
  ipcMain.handle('motion:cancel', (event, id: string) => {
    const task = pending.get(event.sender.id)
    if (isEditor(event) && task && task.id === id) task.controller.abort()
  })
  ipcMain.handle('motion:run', async (
    event, id: string, doc: ProjectDocument, sequenceId: string | null, request: TrackingRequest, frameOnly: boolean
  ): Promise<MotionResponse> => {
    if (!isEditor(event) || typeof id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(id) ||
        typeof request?.clipId !== 'string' || typeof frameOnly !== 'boolean' ||
        !isProjectDocument(doc) || !pathsAllowed(doc) ||
        (sequenceId !== null && !doc.sequences?.some(s => s.id === sequenceId))) {
      return { error: 'Revisa el proyecto, la secuencia y los permisos de los medios.' }
    }
    const sender = event.sender
    const owner = sender.id
    // A second selection supersedes a pending first-frame preview.
    pending.get(owner)?.controller.abort()
    const controller = new AbortController()
    const cancel = () => controller.abort()
    pending.set(owner, { id, controller })
    sender.once('destroyed', cancel)
    sender.once('render-process-gone', cancel)
    sender.once('did-start-loading', cancel)
    try {
      const analysis = await analyzeMotion(doc, sequenceId, request, {
        frameOnly, samples: true, signal: controller.signal,
        onProgress: fraction => {
          if (!sender.isDestroyed() && !controller.signal.aborted) sender.send('motion:progress', id, fraction)
        }
      })
      return { analysis }
    } catch (error) {
      return controller.signal.aborted ? { canceled: true }
        : { error: error instanceof Error ? error.message : 'No se pudo analizar el movimiento.' }
    } finally {
      if (pending.get(owner)?.controller === controller) pending.delete(owner)
      sender.off('destroyed', cancel)
      sender.off('render-process-gone', cancel)
      sender.off('did-start-loading', cancel)
    }
  })
}
