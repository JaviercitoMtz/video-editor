import { cacheInfo, clearAnalysisCache } from '../services/cache-budget'
import { hardwareProfile, analysisQueue } from '../services/resources'
import { createHash, randomBytes } from 'crypto'
import { crc32 } from 'node:zlib'

import { isProjectDocument, isRecord, normalizeLegacyProjectDocument, projectVersionError } from '@shared/document/validation'
import { normalizeProjectDocument, projectDuration, projectSequenceView, type TimeRange } from '@shared/document/ops'
import type { SubtitleFormat } from '@shared/subtitles/files'

export { isProjectDocument } from '@shared/document/validation'

import { ipcMain, dialog, BrowserWindow, app, nativeImage, type OpenDialogOptions } from 'electron'

import { promises as fs } from 'fs'

import { basename, dirname, extname, isAbsolute, join } from 'path'

import { probe, thumbnail, waveform, extractPcm16k, createProxy, detectSilences } from '../services/media'
import type { PreviousReel } from '@shared/reel/convert'
import { readReelFolder, restoreReelOverlayPaths } from '../services/reel-import'

import { cachedMediaJson } from '../services/media-cache'

import { runExport, validatedExportRange } from '../ffmpeg/runner'
import type { ExportBatchItem } from '../../preload'
import { ReferencePreview } from '../services/reference-preview'
import { registerMotionTrackingIpc } from './motion-tracking'
import { registerMulticamSyncIpc } from './multicam-sync'
import type { ReferenceRequest, ReferenceResult } from '@shared/types/reference-preview'

import type { ExportSettings } from '../ffmpeg/compile'

import { allowPath, isPathAllowed } from '../media-access'

import type { Asset, ProjectDocument } from '@shared/types/document'
import { migrateProjectTypography } from '@shared/subtitles/text-style'



const MEDIA_EXTENSIONS = [

  'mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v',

  'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac',

  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'

]



// Autosave envelope: the doc plus where it was last explicitly saved.

export interface AutosaveEnvelope {

  doc: ProjectDocument

  projectPath: string | null

  savedAt: number

  dirty: boolean

}



export interface LoadedAutosave extends AutosaveEnvelope {

  recoveredFromBackup: boolean

}



const autosaveFile = (): string => join(app.getPath('userData'), 'autosave.json')

const autosaveBackupFile = (): string => join(app.getPath('userData'), 'autosave.backup.json')

const mediaCacheRoot = (): string => join(app.getPath('userData'), 'media-cache')

const projectPaths = new Set<string>()



function allowAssetPaths(asset: Asset): void {

  if (asset.type === 'color') return

  allowPath(asset.path)

  if (asset.proxyPath) allowPath(asset.proxyPath)

}



export function allowDocumentPaths(doc: ProjectDocument): void {

  doc.assets.forEach(allowAssetPaths)

  for (const track of doc.tracks) {

    if (track.kind !== 'video') continue

    for (const clip of track.clips) {

      if (clip.adjust?.lutPath) allowPath(clip.adjust.lutPath)

    }

  }

}



function assertAllowedPath(filePath: unknown): asserts filePath is string {

  if (typeof filePath !== 'string' || !isPathAllowed(filePath)) {

    throw new Error('Media path is not part of the current project.')

  }

}



function documentPathsAreAllowed(doc: ProjectDocument): boolean {

  return doc.assets.every(

    (asset) => asset.type === 'color' || isPathAllowed(asset.path) && (!asset.proxyPath || isPathAllowed(asset.proxyPath))

  ) && doc.tracks.every(

    (track) =>

      track.kind !== 'video' ||

      track.clips.every((clip) => !clip.adjust?.lutPath || isPathAllowed(clip.adjust.lutPath))

  )

}



// Atomic write (tmp + rename) so a crash mid-write can't corrupt the only copy.

function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  return writeTextAtomic(path, JSON.stringify(value))
}

async function writeTextAtomic(path: string, content: string): Promise<void> {

  const tmp = `${path}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`

  try {

    await fs.mkdir(dirname(path), { recursive: true })

    const handle = await fs.open(tmp, 'w')

    try {

      await handle.writeFile(content, 'utf8')

      await handle.sync()

    } finally {

      await handle.close()

    }

    await fs.rename(tmp, path)

  } catch (error) {

    await fs.rm(tmp, { force: true }).catch(() => undefined)

    throw error

  }

}



async function readValidProject(path: string): Promise<ProjectDocument | null> {

  try {

    const parsed = normalizeLegacyProjectDocument(JSON.parse(await fs.readFile(path, 'utf8')))

    return isProjectDocument(parsed) ? parsed : null

  } catch {

    return null

  }

}



async function backupExistingProject(path: string): Promise<void> {

  const existing = await readValidProject(path)

  if (existing) await writeJsonAtomic(`${path}.bak`, existing)

}



function isAutosaveEnvelope(value: unknown): value is AutosaveEnvelope {

  if (typeof value !== 'object' || value === null) return false

  const env = value as Partial<AutosaveEnvelope>

  return isProjectDocument(env.doc) && Number.isFinite(env.savedAt) &&

    (env.projectPath === null || (typeof env.projectPath === 'string' && isAbsolute(env.projectPath)))

}



async function readAutosaveEnvelope(path: string): Promise<AutosaveEnvelope | null> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await fs.readFile(path, 'utf8')) as unknown
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const versionError = projectVersionError(parsed.doc)
  if (versionError) throw new Error(versionError)
  parsed.doc = normalizeLegacyProjectDocument(parsed.doc)
  if (!isAutosaveEnvelope(parsed)) return null
  await restoreReelOverlayPaths(parsed.doc)
  // Old snapshots lack a dirty flag. Treat them as unsaved.
  return { ...parsed, dirty: typeof parsed.dirty === 'boolean' ? parsed.dirty : true }
}



export async function writeAutosaveFiles(

  primaryPath: string,

  backupPath: string,

  env: AutosaveEnvelope

): Promise<void> {

  const previous = await readAutosaveEnvelope(primaryPath)

  if (previous && JSON.stringify(previous.doc) !== JSON.stringify(env.doc)) await writeJsonAtomic(backupPath, previous)

  await writeJsonAtomic(primaryPath, env)

}



export async function loadAutosaveFiles(

  primaryPath: string,

  backupPath: string

): Promise<LoadedAutosave | null> {

  const primary = await readAutosaveEnvelope(primaryPath)

  if (primary) return { ...primary, recoveredFromBackup: false }

  const backup = await readAutosaveEnvelope(backupPath)

  if (backup) return { ...backup, dirty: true, recoveredFromBackup: true }

  const exists = await Promise.all([primaryPath, backupPath].map(path => fs.stat(path).then(() => true, () => false)))

  if (exists.some(Boolean)) throw new Error('Las copias de recuperación están dañadas. Abre un proyecto guardado; se conservan los archivos originales.')

  return null

}



const projectWriteQueues = new Map<string, Promise<void>>()



export async function writeProjectFile(path: string, doc: ProjectDocument): Promise<void> {

  if (

    typeof path !== 'string' ||

    !isAbsolute(path) ||

    !isProjectDocument(doc) ||

    !documentPathsAreAllowed(doc)

  ) {

    throw new Error('Cannot save an invalid project or unapproved media paths.')

  }

  const previous = projectWriteQueues.get(path) ?? Promise.resolve()

  const write = previous.catch(() => undefined).then(async () => {

    await backupExistingProject(path)

    await writeJsonAtomic(path, migrateProjectTypography(doc))

    projectPaths.add(path)

  })

  projectWriteQueues.set(path, write)

  try { await write } finally { if (projectWriteQueues.get(path) === write) projectWriteQueues.delete(path) }

}



let autosaveWriteQueue: Promise<void> = Promise.resolve()



const referencePreview = new ReferencePreview()

export async function flushAutosaves(): Promise<void> {
  await Promise.all([autosaveWriteQueue, referencePreview.cancel()])
}



function enqueueAutosave(env: AutosaveEnvelope): Promise<{ savedAt: number }> {

  const write = autosaveWriteQueue.then(() =>

    (async () => {

      await writeAutosaveFiles(autosaveFile(), autosaveBackupFile(), env)

      const key = createHash('sha256').update(env.doc.id).digest('hex').slice(0, 24)

      const dir = join(app.getPath('userData'), 'project-recovery')

      await writeAutosaveFiles(join(dir, key + '.json'), join(dir, key + '.backup.json'), env)

    })()

  )

  autosaveWriteQueue = write.catch(() => undefined)

  return write.then(() => ({ savedAt: env.savedAt }))

}



function createAutosaveEnvelope(

  doc: ProjectDocument,

  projectPath: string | null,

  dirty: boolean

): AutosaveEnvelope {

  if (!isProjectDocument(doc) || !documentPathsAreAllowed(doc)) {

    throw new Error('Cannot autosave an invalid project or unapproved media paths.')

  }

  const approvedProjectPath =

    typeof projectPath === 'string' && projectPaths.has(projectPath) ? projectPath : null

  return {
    doc: migrateProjectTypography(doc),
    projectPath: approvedProjectPath,
    savedAt: Date.now(),
    dirty: dirty !== false
  }

}



// In-flight exports keyed by the requesting webContents, so a cancel from the

// same window can abort the right ffmpeg process.

const exportControllers = new Map<number, AbortController>()

// Reserve exclusively before handing off to the queued renderer, including
// when another window is exporting to the same directory.
async function reserveExportPath(folder: string, name: string, signal: AbortSignal): Promise<string> {
  const cleaned = name.replace(/\.mp4$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
  const stem = Array.from(cleaned).slice(0, 48).join('').replace(/^[. ]+|[. ]+$/g, '')
  const base = !stem || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i.test(stem) ? 'Video' : stem
  for (let n = 1; ; n++) {
    signal.throwIfAborted()
    const path = join(folder, base + (n === 1 ? '' : ` (${n})`) + '.mp4')
    try {
      const file = await fs.open(path, 'wx')
      await file.close()
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}



const MAX_PNG_BYTES = 32 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex')

function decodeCoverPng(base64: unknown): Buffer {
  if (typeof base64 !== 'string' || !base64.length || base64.length > 4 * Math.ceil(MAX_PNG_BYTES / 3) ||
      base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]|=(?!=?$)/.test(base64)) {
    throw new Error('Invalid PNG image payload.')
  }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > MAX_PNG_BYTES || bytes.length < 33 + 12 + PNG_END.length ||
      !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error('Invalid PNG image bytes.')
  }
  // Walk every chunk to verify CRCs and reject trailing bytes or duplicate IEND.
  let offset = 8
  let sawIend = false
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const typeStart = offset + 4
    const dataEnd = offset + 8 + length
    const crcEnd = dataEnd + 4
    if (length > 0x7fffffff || crcEnd > bytes.length) throw new Error('Invalid PNG image bytes.')
    const type = bytes.toString('latin1', typeStart, typeStart + 4)
    if (!/^[A-Za-z]{4}$/.test(type)) throw new Error('Invalid PNG image bytes.')
    if (crc32(bytes.subarray(typeStart, dataEnd)) !== bytes.readUInt32BE(dataEnd)) {
      throw new Error('Invalid PNG image bytes.')
    }
    offset = crcEnd
    if (type === 'IEND') {
      if (length !== 0 || offset !== bytes.length) throw new Error('Invalid PNG image bytes.')
      sawIend = true
      break
    }
  }
  if (!sawIend) throw new Error('Invalid PNG image bytes.')
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (!width || !height || width > 16384 || height > 16384) throw new Error('Invalid PNG image dimensions.')
  if (nativeImage) {
    const image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty()) throw new Error('Invalid PNG image data.')
    const size = image.getSize()
    if (!(size.width > 0 && size.height > 0)) throw new Error('Invalid PNG image dimensions.')
  }
  return bytes
}

export function registerIpc(): void {
  registerMotionTrackingIpc(documentPathsAreAllowed)
  registerMulticamSyncIpc()
  const assertEditor = (event: Electron.IpcMainInvokeEvent): void => {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('La prueba requiere la ventana del editor.')
    }
  }
  ipcMain.handle('reference:run', async (event, doc: ProjectDocument, request: ReferenceRequest): Promise<ReferenceResult> => {
    assertEditor(event)
    if (!isProjectDocument(doc) || !documentPathsAreAllowed(doc)) {
      return { error: 'El proyecto o las rutas de medios no son válidos para esta prueba.' }
    }
    const sender = event.sender
    const owner = sender.id
    const cancel = (): void => { void referencePreview.cancel(owner, request?.id) }
    sender.once('destroyed', cancel)
    sender.once('render-process-gone', cancel)
    sender.once('did-start-loading', cancel)
    try {
      return await referencePreview.run(owner, doc, request, (fraction, update) => {
        if (!sender.isDestroyed()) sender.send('reference:progress', request.id, fraction, update?.detail)
      })
    } finally {
      sender.off('destroyed', cancel)
      sender.off('render-process-gone', cancel)
      sender.off('did-start-loading', cancel)
    }
  })
  ipcMain.handle('reference:cancel', (event, id: string) => {
    assertEditor(event)
    return referencePreview.cancel(event.sender.id, id)
  })
  ipcMain.handle('reference:cube', async (event, path: string) => {
    assertEditor(event)
    assertAllowedPath(path)
    if (extname(path).toLowerCase() !== '.cube') return null
    const file = await fs.open(path, 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile() || !stat.size || stat.size > 8 * 1024 * 1024) return null
      const data = Buffer.alloc(stat.size)
      const { bytesRead } = await file.read(data, 0, stat.size, 0)
      return bytesRead === stat.size && /(?:^|\n)\s*LUT_3D_SIZE\s+\d+/i.test(data.toString('utf8', 0, 65536))
        ? data.toString('utf8') : null
    } finally { await file.close() }
  })
  app.on('before-quit', () => { void referencePreview.cancel() })

  ipcMain.handle('subtitles:save', async (event, format: SubtitleFormat, content: string) => {
    if ((format !== 'srt' && format !== 'vtt') || typeof content !== 'string' || !content.trim()) {
      throw new Error('Expected a non-empty SRT or WebVTT file.')
    }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Exportar subtítulos',
      defaultPath: `subtitulos.${format}`,
      filters: [{ name: format === 'srt' ? 'SubRip' : 'WebVTT', extensions: [format] }]
    }
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { canceled: true }
    if (extname(result.filePath).toLowerCase() !== `.${format}`) throw new Error('Unexpected subtitle file extension.')
    await writeTextAtomic(result.filePath, content)
    return { ok: true, path: result.filePath }
  })
  app.on('before-quit', () => { for (const controller of exportControllers.values()) controller.abort() })

  const recoveryRoot = (): string => join(app.getPath('userData'), 'project-recovery')
  ipcMain.handle('project:preserve', async (_event, doc: ProjectDocument, path: string | null, dirty: boolean) => {
    const env = createAutosaveEnvelope(doc, path, dirty)
    const id = 'open-' + randomBytes(12).toString('hex')
    await writeJsonAtomic(join(recoveryRoot(), id + '.json'), env)
    return { id }
  })
  ipcMain.handle('project:listRecovery', async () => {
    const names = await fs.readdir(recoveryRoot()).catch(() => [])
    const keys = [...new Set(names.map(n => n.match(/^((?:open-)?[a-f0-9]{24})(?:\.backup)?\.json$/)?.[1]).filter((k): k is string => !!k))]
    const items = []
    for (const id of keys) {
      const env = await loadAutosaveFiles(join(recoveryRoot(), id + '.json'), join(recoveryRoot(), id + '.backup.json')).catch(() => null)
      if (!env) continue
      const name = id.startsWith('open-') ? `Antes de abrir · ${env.doc.name}` : env.doc.name
      items.push({ id, name, savedAt: env.savedAt, recoveredFromBackup: env.recoveredFromBackup })
    }
    return items.sort((a, b) => b.savedAt - a.savedAt)
  })
  ipcMain.handle('project:readRecovery', async (_e, id: string) => {
    if (!/^(?:open-)?[a-f0-9]{24}$/.test(id)) throw new Error('Invalid recovery id')
    const env = await loadAutosaveFiles(join(recoveryRoot(), id + '.json'), join(recoveryRoot(), id + '.backup.json'))
    if (!env) throw new Error('No se encontró una copia recuperable.')
    allowDocumentPaths(env.doc)
    if (env.projectPath) projectPaths.add(env.projectPath)
    return env
  })
  ipcMain.handle('project:confirmUnsaved', async (event) => {

    const options = { type: 'question' as const, buttons: ['Guardar', 'Descartar', 'Cancelar'], defaultId: 0, cancelId: 2, message: 'Hay cambios sin guardar', detail: '¿Qué quieres hacer antes de abrir otro proyecto?' }

    const win = BrowserWindow.fromWebContents(event.sender)

    const result = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)

    return (['save', 'discard', 'cancel'] as const)[result.response] ?? 'cancel'

  })

  ipcMain.handle('media:probe', (_e, filePath: string) => {

    assertAllowedPath(filePath)

    return probe(filePath)

  })



  ipcMain.handle('media:thumbnail', async (_e, filePath: string, atSec: number) => {

    assertAllowedPath(filePath)

    const normalizedAt = Math.max(0, Math.round(atSec * 10) / 10)

    return cachedMediaJson(

      mediaCacheRoot(),

      'thumbnails',

      filePath,

      `thumbnail-v1:${normalizedAt}`,

      () => thumbnail(filePath, normalizedAt)

    )

  })



  ipcMain.handle('media:waveform', async (_e, filePath: string) => {

    assertAllowedPath(filePath)

    return cachedMediaJson(mediaCacheRoot(), 'waveforms', filePath, 'waveform-v3:10hz:400-32000', () =>

      waveform(filePath)

    )

  })



  ipcMain.handle('system:cache', () => cacheInfo(mediaCacheRoot()))
  ipcMain.handle('system:clearAnalysisCache', async () => { await clearAnalysisCache(mediaCacheRoot()); return cacheInfo(mediaCacheRoot()) })
  ipcMain.handle('system:hardware', (_e, mode) => hardwareProfile(mode === 'performance' ? 'performance' : 'balanced'))
  ipcMain.handle('media:detectSilences', async (_e, filePath: string, options: { from: number; to: number; noiseDb: number; minDuration: number }) => {
    assertAllowedPath(filePath)
    if (!options || ![options.from, options.to, options.noiseDb, options.minDuration].every(Number.isFinite) || options.from < 0 || options.to <= options.from || options.noiseDb < -100 || options.noiseDb > 0 || options.minDuration < 0.05) throw new Error('Invalid silence range')
    return analysisQueue.run(() => detectSilences(filePath, options))
  })
  ipcMain.handle('media:createProxy', async (_e, filePath: string) => {

    assertAllowedPath(filePath)

    const proxyPath = await createProxy(filePath)

    allowPath(proxyPath)

    return proxyPath

  })



  ipcMain.handle('media:exists', async (_e, filePaths: string[]): Promise<boolean[]> => {

    if (!Array.isArray(filePaths) || filePaths.length > 100_000) throw new Error('Invalid media path list.')

    return Promise.all(

      filePaths.map(async (filePath) => {

        if (!isPathAllowed(filePath)) return false

        try {

          await fs.access(filePath)

          return true

        } catch {

          return false

        }

      })

    )

  })



  ipcMain.handle('media:importDropped', async (event, paths: unknown) => {
    assertEditor(event)
    if (!Array.isArray(paths)) throw new Error('Se esperaba una lista de archivos.')
    const assets: Asset[] = []
    // Probe in drop order without starting a process per file simultaneously.
    for (const path of paths) {
      if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') ||
          !MEDIA_EXTENSIONS.includes(extname(path).slice(1).toLowerCase())) continue
      try {
        if (!(await fs.stat(path)).isFile()) continue
        const asset = await probe(path)
        if (asset.type === 'audio' && !asset.hasAudio) continue
        if (asset.type === 'image' && (!asset.width || !asset.height)) continue
        allowPath(path)
        assets.push(asset)
      } catch {
        // One missing or damaged file must not discard the rest of the selection.
      }
    }
    const skipped = paths.length - assets.length
    const warning = skipped
      ? `Archivos omitidos: ${skipped}. Comprueba que sean videos, audios o imágenes compatibles y accesibles.`
      : null
    return { assets, warning }
  })

  ipcMain.handle('media:pick', async (): Promise<Asset[]> => {

    const win = BrowserWindow.getFocusedWindow()

    const result = win

      ? await dialog.showOpenDialog(win, {

          title: 'Importar medios',

          properties: ['openFile', 'multiSelections'],

          filters: [{ name: 'Medios', extensions: MEDIA_EXTENSIONS }]

        })

      : await dialog.showOpenDialog({

          title: 'Importar medios',

          properties: ['openFile', 'multiSelections'],

          filters: [{ name: 'Medios', extensions: MEDIA_EXTENSIONS }]

        })

    if (result.canceled) return []

    result.filePaths.forEach(allowPath)

    return Promise.all(result.filePaths.map((p) => probe(p)))

  })



  ipcMain.handle('media:pickLut', async (): Promise<string | null> => {

    const win = BrowserWindow.getFocusedWindow()

    const options: OpenDialogOptions = {

      title: 'Elegir una LUT',

      properties: ['openFile'],

      filters: [{ name: 'LUT de color 3D', extensions: ['cube'] }]

    }

    const result = win

      ? await dialog.showOpenDialog(win, options)

      : await dialog.showOpenDialog(options)

    if (result.canceled || !result.filePaths[0]) return null

    allowPath(result.filePaths[0])

    return result.filePaths[0]

  })



  ipcMain.handle('export:run', async (event, doc: ProjectDocument, settings?: ExportSettings, range?: TimeRange) => {

    if (!isProjectDocument(doc) || !documentPathsAreAllowed(doc)) {

      throw new Error('Cannot export an invalid project or unapproved media paths.')

    }

    validatedExportRange(range)
    const win = BrowserWindow.fromWebContents(event.sender)

    const saveOpts = {

      title: 'Exportar video',

      defaultPath: `${doc.name || 'video'}.mp4`,

      filters: [{ name: 'Video MP4', extensions: ['mp4'] }]

    }

    const result = win

      ? await dialog.showSaveDialog(win, saveOpts)

      : await dialog.showSaveDialog(saveOpts)

    if (result.canceled || !result.filePath) return { canceled: true as const }

    if (exportControllers.has(event.sender.id)) throw new Error('Ya hay una exportación en curso.')
    event.sender.send('export:destination-confirmed')
    const controller = new AbortController()

    exportControllers.set(event.sender.id, controller)

    try {

      await runExport(

        doc,

        result.filePath,

        (p, update) => event.sender.send('export:progress', p, update),

        controller.signal,

        settings,
        range

      )

      return { ok: true as const, path: result.filePath }

    } catch (e) {

      if (controller.signal.aborted) return { canceled: true as const }

      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }

    } finally {

      exportControllers.delete(event.sender.id)

    }

  })



  ipcMain.handle('export:runBatch', async (event, doc: ProjectDocument, items: ExportBatchItem[]) => {
    if (!isProjectDocument(doc) || !documentPathsAreAllowed(doc)) {
      throw new Error('Cannot export an invalid project or unapproved media paths.')
    }
    if (!Array.isArray(items) || !items.length) throw new Error('La cola de exportación está vacía.')
    for (const item of items) {
      if (!item || typeof item.fileName !== 'string') throw new Error('Nombre de archivo no válido.')
      if (item.sequenceId !== undefined && !doc.sequences?.some(s => s.id === item.sequenceId)) {
        throw new Error('Una secuencia de la cola ya no existe.')
      }
      const duration = projectDuration(projectSequenceView(doc, item.sequenceId))
      const range = validatedExportRange(item.range)
      if (!duration || (range && range.end > duration + 1e-6)) {
        throw new Error('Un tramo de la cola queda fuera de la línea de tiempo.')
      }
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = {
      title: 'Elegir carpeta de exportación', properties: ['openDirectory', 'createDirectory']
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const folder = result.filePaths[0]
    if (result.canceled || !folder) return { canceled: true }
    if (exportControllers.has(event.sender.id)) throw new Error('Ya hay una exportación en curso.')
    const controller = new AbortController()
    const { signal } = controller
    exportControllers.set(event.sender.id, controller)
    let label = ''
    try {
      for (const [index, item] of items.entries()) {
        signal.throwIfAborted()
        const target = projectSequenceView(doc, item.sequenceId)
        const path = await reserveExportPath(folder, item.fileName, signal)
        label = `${index + 1}/${items.length} · ${basename(path)}`
        try {
          signal.throwIfAborted()
          await runExport(target, path, (p, update) => {
            const fraction = (index + p) / items.length
            event.sender.send('export:progress', fraction, {
              stage: 'preparing', ...update, fraction, detail: label + (update ? ' · ' + update.detail : '')
            })
          }, signal, item.settings, item.range)
        } catch (error) {
          // runExport publishes by rename. Only a failed reservation is empty.
          if ((await fs.stat(path).catch(() => null))?.size === 0) await fs.unlink(path)
          throw error
        }
      }
      return { ok: true, path: folder }
    } catch (error) {
      if (signal.aborted) return { canceled: true }
      return { ok: false, error: [label, error instanceof Error ? error.message : String(error)].filter(Boolean).join(' · ') }
    } finally {
      exportControllers.delete(event.sender.id)
    }
  })

  ipcMain.handle('export:cancel', (event) => {

    exportControllers.get(event.sender.id)?.abort()

  })



  ipcMain.handle(

    'transcribe:extractAudio',

      (_e, filePath: string, inPoint: number, outPoint: number) => {

      assertAllowedPath(filePath)

      if (!Number.isFinite(inPoint) || !Number.isFinite(outPoint) || inPoint < 0 || outPoint <= inPoint) {

        throw new Error('Invalid transcription range.')

      }

      return extractPcm16k(filePath, inPoint, outPoint)

    }

  )



  ipcMain.handle('image:savePng', async (event, base64: string, defaultName?: string) => {
    const bytes = decodeCoverPng(base64)
    const safeName = (typeof defaultName === 'string' && defaultName.trim() ? defaultName.trim() : 'portada')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .replace(/\.png$/i, '')
    const win = BrowserWindow.fromWebContents(event.sender)
    const opts = {
      title: 'Guardar portada PNG',
      defaultPath: `${safeName || 'portada'}.png`,
      filters: [{ name: 'Imagen PNG', extensions: ['png'] }]
    }
    const result = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (result.canceled || !result.filePath) return { canceled: true as const }
    const tmp = `${result.filePath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
    try {
      await fs.mkdir(dirname(result.filePath), { recursive: true })
      await fs.writeFile(tmp, bytes)
      await fs.rename(tmp, result.filePath)
    } catch (error) {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      throw error
    }
    return { ok: true as const, path: result.filePath }
  })

  ipcMain.handle('project:save', async (event, doc: ProjectDocument) => {

    if (!isProjectDocument(doc) || !documentPathsAreAllowed(doc)) {

      throw new Error('Cannot save an invalid project or unapproved media paths.')

    }

    const win = BrowserWindow.fromWebContents(event.sender)

    const opts = {

      title: 'Guardar proyecto',

      defaultPath: `${doc.name || 'proyecto'}.json`,

      filters: [{ name: 'Proyecto del editor de video', extensions: ['json'] }]

    }

    const result = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)

    if (result.canceled || !result.filePath) return { canceled: true as const }

    await writeProjectFile(result.filePath, doc)

    return { ok: true as const, path: result.filePath }

  })



  ipcMain.handle(

    'project:open',

    async (event): Promise<{ doc: ProjectDocument; path: string } | null> => {

      const win = BrowserWindow.fromWebContents(event.sender)

      const opts = {

        title: 'Abrir proyecto',

        properties: ['openFile' as const],

        filters: [{ name: 'Proyecto del editor de video', extensions: ['json'] }]

      }

      const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)

      if (result.canceled || !result.filePaths[0]) return null

      const doc = await readProjectFile(result.filePaths[0])

      projectPaths.add(result.filePaths[0])

      return { doc, path: result.filePaths[0] }

    }

  )

  ipcMain.handle('project:openReel', async (event, previous?: PreviousReel) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = { title: 'Abrir reel MTZ', properties: ['openDirectory'] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const converted = await readReelFolder(result.filePaths[0], previous)
    allowDocumentPaths(converted.doc)
    return converted
  })



  // Save without a dialog, to the project's remembered path.

  ipcMain.handle('project:saveTo', async (_e, doc: ProjectDocument, path: string) => {

    if (!isProjectDocument(doc) || !documentPathsAreAllowed(doc) || !isAbsolute(path) || !projectPaths.has(path)) {

      throw new Error('Project save path is not approved.')

    }

    await writeProjectFile(path, doc)

    return { ok: true as const, path }

  })



  // Autosave: debounced snapshots from the renderer land in userData; on

  // launch (or a dev page reload) the renderer restores the last one, so

  // closing the app never silently loses the timeline.

  ipcMain.handle('project:autosave', (_e, doc: ProjectDocument, projectPath: string | null, dirty: boolean) => {

    return enqueueAutosave(createAutosaveEnvelope(doc, projectPath, dirty))

  })



  // One-way close/pagehide safety path. The structured clone reaches the main

  // process before the renderer disappears, and the queued write survives it.

  ipcMain.on('project:autosave-now', (_e, doc: ProjectDocument, projectPath: string | null, dirty: boolean) => {

    try {

      void enqueueAutosave(createAutosaveEnvelope(doc, projectPath, dirty)).catch((error) => {

        console.error('Final autosave failed:', error)

      })

    } catch (error) {

      console.error('Final autosave rejected:', error)

    }

  })



  ipcMain.handle('project:loadAutosave', async (): Promise<LoadedAutosave | null> => {

    const env = await loadAutosaveFiles(autosaveFile(), autosaveBackupFile())

    if (!env) return null

    allowDocumentPaths(env.doc)

    if (env.projectPath) projectPaths.add(env.projectPath)

    return env

  })

}



// Read + validate a project file and allow its assets for preview streaming.

export async function readProjectFile(
  path: string,
  explainInvalid?: (parsed: unknown) => Error | undefined
): Promise<ProjectDocument> {

  const raw = await fs.readFile(path, 'utf8')

  let parsed: unknown

  try {

    parsed = normalizeLegacyProjectDocument(JSON.parse(raw))

  } catch {

    throw new Error('This file is not valid JSON.')

  }

  const versionError = projectVersionError(parsed)
  if (versionError) throw explainInvalid?.(parsed) ?? new Error(versionError)
  if (!isProjectDocument(parsed)) {

    throw explainInvalid?.(parsed) ?? new Error('This file is not a Video Editor project.')

  }

  await restoreReelOverlayPaths(parsed)
  allowDocumentPaths(parsed)

  projectPaths.add(path)

  return normalizeProjectDocument(parsed)

}
