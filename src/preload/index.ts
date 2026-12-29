import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { multicamSyncApi } from './multicam-sync'
import { motionTrackingApi } from './motion-tracking'
import type { Asset, CanvasSpec, ProjectDocument, TextClip } from '@shared/types/document'
import type { SubtitleFormat } from '@shared/subtitles/files'
import type { PreviousReel } from '@shared/reel/convert'
import type { ReelNotice } from '@shared/reel/reel'
import type { ReferenceRequest, ReferenceResult } from '@shared/types/reference-preview'
import type { TimeRange } from '@shared/document/ops'

export type ExportResult =
  | { canceled: true }
  | { ok: true; path: string }
  | { ok: false; error: string }

export type SaveResult = { canceled: true } | { ok: true; path: string }

export interface ExportSettings {
  encoder?: 'auto' | 'software' | 'nvenc'
  resourceMode?: 'balanced' | 'performance'
  crf?: number
  encodePreset?: string
  scalePercent?: number
  fps?: number
  masterLimiter?: boolean | { ceilingDb?: number; attackMs?: number; releaseMs?: number }
  programLoudness?: boolean | {
    targetI?: number
    targetTp?: number
    targetLra?: number
    measured?: { input_i: number; input_lra: number; input_tp: number; input_thresh: number; target_offset: number }
  }
}

export interface ExportBatchItem {
  fileName: string
  sequenceId?: string
  range?: TimeRange
  settings?: ExportSettings
}

export interface ExportProgressUpdate {
  stage: 'preparing' | 'encoding' | 'finalizing' | 'completed'
  fraction: number
  encodeFraction?: number
  detail: string
}

const api = {
  ...multicamSyncApi,
  ...motionTrackingApi,
  cacheInfo: (): Promise<{ usedGiB: number; budgetGiB: number; freeGiB: number; path: string }> => ipcRenderer.invoke('system:cache'),
  clearAnalysisCache: (): Promise<{ usedGiB: number; budgetGiB: number; freeGiB: number; path: string }> => ipcRenderer.invoke('system:clearAnalysisCache'),
  hardwareProfile: (mode?: 'balanced' | 'performance'): Promise<import('@shared/types/resources').HardwareProfile> => ipcRenderer.invoke('system:hardware', mode),
  listRecovery: (): Promise<{ id: string; name: string; savedAt: number; recoveredFromBackup: boolean }[]> => ipcRenderer.invoke('project:listRecovery'),
  preserveProject: (doc: ProjectDocument, path: string | null, dirty: boolean): Promise<{ id: string }> =>
    ipcRenderer.invoke('project:preserve', doc, path, dirty),
  readRecovery: (id: string): Promise<{ doc: ProjectDocument; projectPath: string | null; dirty: boolean }> => ipcRenderer.invoke('project:readRecovery', id),
  confirmUnsaved: (): Promise<'save' | 'discard' | 'cancel'> => ipcRenderer.invoke('project:confirmUnsaved'),
  ping: (): Promise<string> => ipcRenderer.invoke('ping'),
  probe: (filePath: string): Promise<Asset> => ipcRenderer.invoke('media:probe', filePath),
  thumbnail: (filePath: string, atSec: number): Promise<string> =>
    ipcRenderer.invoke('media:thumbnail', filePath, atSec),
  waveform: (filePath: string): Promise<number[]> =>
    ipcRenderer.invoke('media:waveform', filePath),
  detectSilences: (filePath: string, options: { from: number; to: number; noiseDb: number; minDuration: number }): Promise<{ start: number; end: number }[]> => ipcRenderer.invoke('media:detectSilences', filePath, options),
  createProxy: (filePath: string): Promise<string> =>
    ipcRenderer.invoke('media:createProxy', filePath),
  mediaExists: (filePaths: string[]): Promise<boolean[]> =>
    ipcRenderer.invoke('media:exists', filePaths),
  pickMedia: (): Promise<Asset[]> => ipcRenderer.invoke('media:pick'),
  importDropped: async (files: File[]): Promise<{ assets: Asset[]; warning: string | null }> => {
    const paths = Array.from(files, file => webUtils.getPathForFile(file))
    return ipcRenderer.invoke('media:importDropped', paths)
  },
  pickLut: (): Promise<string | null> => ipcRenderer.invoke('media:pickLut'),
  previewCube: (path: string): Promise<string | null> => ipcRenderer.invoke('reference:cube', path),
  renderReference: (doc: ProjectDocument, request: ReferenceRequest): Promise<ReferenceResult> =>
    ipcRenderer.invoke('reference:run', doc, request),
  cancelReference: (id: string): Promise<void> => ipcRenderer.invoke('reference:cancel', id),
  onReferenceProgress: (cb: (id: string, fraction: number, detail?: string) => void): (() => void) => {
    const handler = (_: unknown, id: string, fraction: number, detail?: string): void => cb(id, fraction, detail)
    ipcRenderer.on('reference:progress', handler)
    return () => ipcRenderer.removeListener('reference:progress', handler)
  },
  exportVideo: async (doc: ProjectDocument, settings?: ExportSettings, onDestinationConfirmed?: () => void, range?: TimeRange): Promise<ExportResult> => {
    const channel = 'export:destination-confirmed'
    const confirm = (): void => onDestinationConfirmed?.()
    ipcRenderer.once(channel, confirm)
    try {
      return await ipcRenderer.invoke('export:run', doc, settings, range)
    } finally {
      ipcRenderer.removeListener(channel, confirm)
    }
  },
  exportBatch: (doc: ProjectDocument, items: ExportBatchItem[]): Promise<ExportResult> =>
    ipcRenderer.invoke('export:runBatch', doc, items),
  onPrepareExportSubtitles: (prepare: (clips: TextClip[], canvas: CanvasSpec) => Promise<string>): void => {
    ipcRenderer.on('export:prepare-subtitles', async (event, { clips, canvas }) => {
      const port = event.ports[0]
      if (!port) return
      try { port.postMessage({ ass: await prepare(clips, canvas) }) }
      catch (error) { port.postMessage({ error: error instanceof Error ? error.message : String(error) }) }
      finally { port.close() }
    })
  },
  cancelExport: (): Promise<void> => ipcRenderer.invoke('export:cancel'),
  onExportProgress: (cb: (fraction: number, update?: ExportProgressUpdate) => void): (() => void) => {
    const handler = (_: unknown, fraction: number, update?: ExportProgressUpdate): void => cb(fraction, update)
    ipcRenderer.on('export:progress', handler)
    return () => ipcRenderer.removeListener('export:progress', handler)
  },
  saveSubtitles: (format: SubtitleFormat, content: string): Promise<SaveResult> =>
    ipcRenderer.invoke('subtitles:save', format, content),
  savePng: (base64: string, defaultName?: string): Promise<SaveResult> =>
    ipcRenderer.invoke('image:savePng', base64, defaultName),
  saveProject: (doc: ProjectDocument): Promise<SaveResult> =>
    ipcRenderer.invoke('project:save', doc),
  saveProjectTo: (doc: ProjectDocument, path: string): Promise<{ ok: true; path: string }> =>
    ipcRenderer.invoke('project:saveTo', doc, path),
  openProject: (): Promise<{ doc: ProjectDocument; path: string } | null> =>
    ipcRenderer.invoke('project:open'),
  openReel: (previous?: PreviousReel): Promise<{ doc: ProjectDocument; notices: ReelNotice[] } | null> =>
    ipcRenderer.invoke('project:openReel', previous),
  autosave: (
    doc: ProjectDocument,
    projectPath: string | null,
    dirty: boolean
  ): Promise<{ savedAt: number }> => ipcRenderer.invoke('project:autosave', doc, projectPath, dirty),
  autosaveNow: (doc: ProjectDocument, projectPath: string | null, dirty: boolean): void =>
    ipcRenderer.send('project:autosave-now', doc, projectPath, dirty),
  loadAutosave: (): Promise<{
    doc: ProjectDocument
    projectPath: string | null
    savedAt: number
    dirty: boolean
    recoveredFromBackup: boolean
  } | null> => ipcRenderer.invoke('project:loadAutosave'),
  extractAudioPcm: (filePath: string, inPoint: number, outPoint: number): Promise<Uint8Array> =>
    ipcRenderer.invoke('transcribe:extractAudio', filePath, inPoint, outPoint),
  // Agent automation bridge: the main process's local HTTP API forwards
  // commands here; the renderer executes them against the store and replies.
  onAgentRequest: (
    cb: (req: { id: string; action: string; payload: unknown }) => void
  ): (() => void) => {
    const handler = (_: unknown, req: { id: string; action: string; payload: unknown }): void =>
      cb(req)
    ipcRenderer.on('agent:request', handler)
    return () => ipcRenderer.removeListener('agent:request', handler)
  },
  agentResponse: (res: { id: string; ok: boolean; result?: unknown; error?: string; code?: string; details?: unknown }): void =>
    ipcRenderer.send('agent:response', res),
  agentProgress: (progress: { id: string; message: string }): void =>
    ipcRenderer.send('agent:progress', progress),
  startAiEdit: (payload: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke('agent-ui:request', { action: 'start-content-workflow', payload }),
  getAiEditJob: (jobId: string): Promise<unknown> =>
    ipcRenderer.invoke('agent-ui:request', { action: 'get-job', jobId }),
  cancelAiEditJob: (jobId: string): Promise<unknown> =>
    ipcRenderer.invoke('agent-ui:request', { action: 'cancel-job', jobId }),
  applyAiEditVariant: (body: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke('agent-ui:request', { action: 'apply-variant', body })
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
