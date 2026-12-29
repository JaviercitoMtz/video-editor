import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { crc32 } from 'node:zlib'
import { addSubtitleTrack, createProject, projectSequenceView } from '@shared/document/ops'
import { fileSubtitleStyle } from '@shared/subtitles/files'
import * as runner from '../ffmpeg/runner'
import { isPathAllowed } from '../media-access'
import { mediaCacheKey } from '../services/media-cache'
import {
  isProjectDocument,
  loadAutosaveFiles,
  readProjectFile,
  registerIpc,
  writeAutosaveFiles,
  writeProjectFile
} from './index'

const ipc = vi.hoisted(() => ({
  handle: vi.fn(),
  createFromBuffer: vi.fn(),
  showSaveDialog: vi.fn(), showOpenDialog: vi.fn(),
  getPath: vi.fn()
}))
vi.mock('electron', () => ({
  nativeImage: { createFromBuffer: ipc.createFromBuffer },
  app: { on: vi.fn(), getPath: ipc.getPath },
  dialog: { showSaveDialog: ipc.showSaveDialog, showOpenDialog: ipc.showOpenDialog },
  ipcMain: { handle: ipc.handle, on: vi.fn() },
  BrowserWindow: { fromWebContents: () => ({}) }
}))

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => fs.rm(path, { recursive: true, force: true })))
})

async function temporaryDirectory(): Promise<string> {
  const path = await fs.mkdtemp(join(tmpdir(), 'video-editor-ipc-'))
  temporaryDirectories.push(path)
  return path
}

const handler = (name: string) => ipc.handle.mock.calls.find(([channel]) => channel === name)![1]
beforeAll(() => registerIpc())

describe('export IPC', () => {
  const event = { sender: { id: 12, send: vi.fn() } }
  const project = createProject({ name: 'Test', width: 640, height: 360 })
  const style = fileSubtitleStyle(project.canvas)
  const main = addSubtitleTrack(project, [{ start: 0, end: 4, text: 'Main' }], style, 0, null)
  const doc = {
    ...addSubtitleTrack(main, [{ start: 0, end: 2, text: 'Nested' }], style, 0, 'a'),
    sequences: [{ id: 'a', name: 'A' }]
  }
  afterEach(() => {
    vi.restoreAllMocks()
    event.sender.send.mockClear()
  })

  it('passes an optional range and retains the destination confirmation for single exports', async () => {
    const path = join(await temporaryDirectory(), 'clip.mp4')
    ipc.showSaveDialog.mockResolvedValue({ canceled: false, filePath: path })
    const run = vi.spyOn(runner, 'runExport').mockResolvedValue()
    const settings = { crf: 18 }
    const range = { start: 1, end: 2 }
    await expect(handler('export:run')(event, doc, settings, range)).resolves.toEqual({ ok: true, path })
    expect(run.mock.calls[0].slice(4)).toEqual([settings, range])
    expect(event.sender.send).toHaveBeenCalledWith('export:destination-confirmed')
    await handler('export:run')(event, doc, settings)
    expect(run.mock.calls[1].slice(4)).toEqual([settings, undefined])
    await expect(handler('export:run')(event, doc, settings, { start: 0, end: Infinity })).rejects.toThrow()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('renders sequentially with per-item settings, scoped clips, safe unique names and overall progress', async () => {
    const dir = await temporaryDirectory()
    ipc.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] })
    await fs.writeFile(join(dir, 'Tramo.mp4'), 'keep')
    let running = false
    const run = vi.spyOn(runner, 'runExport').mockImplementation(async (_, path, progress) => {
      expect(running).toBe(false)
      running = true
      await fs.writeFile(path, 'rendered')
      progress?.(1, { stage: 'completed', detail: 'Done', fraction: 1 })
      running = false
    })
    const range = { start: 0.25, end: 1.75 }
    const items = [
      { fileName: 'Tramo.mp4', range, settings: { crf: 18 } },
      { fileName: 'Tramo', sequenceId: 'a', settings: { scalePercent: 50 } },
      { fileName: '../bad:name' }
    ]
    expect(await handler('export:runBatch')(event, doc, items)).toEqual({ ok: true, path: dir })
    expect(ipc.showOpenDialog).toHaveBeenCalledWith({}, expect.objectContaining({ properties: ['openDirectory', 'createDirectory'] }))
    expect(run.mock.calls.map(c => c[1])).toEqual(['Tramo (2).mp4', 'Tramo (3).mp4', '-bad-name.mp4'].map(f => join(dir, f)))
    expect(await fs.readFile(join(dir, 'Tramo.mp4'), 'utf8')).toBe('keep')
    expect(run.mock.calls[0].slice(4)).toEqual([{ crf: 18 }, range])
    expect(run.mock.calls[1][0]).toEqual(projectSequenceView(doc, 'a'))
    expect(run.mock.calls[1][4]).toEqual({ scalePercent: 50 })
    expect(event.sender.send).toHaveBeenCalledWith('export:progress', 1 / 3,
      expect.objectContaining({ detail: '1/3 · Tramo (2).mp4 · Done', fraction: 1 / 3 }))
    expect(event.sender.send).toHaveBeenLastCalledWith('export:progress', 1, expect.anything())
  })

  it('keeps completed files, removes the canceled reservation and skips remaining items', async () => {
    const dir = await temporaryDirectory()
    ipc.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] })
    const run = vi.spyOn(runner, 'runExport')
      .mockImplementationOnce(async (_, path) => fs.writeFile(path, 'done'))
      .mockImplementationOnce(async (_, _path, _progress, signal) => {
        handler('export:cancel')(event)
        expect(signal?.aborted).toBe(true)
        throw new Error('Canceled')
      })
    const items = ['one', 'two', 'three'].map(fileName => ({ fileName }))
    expect(await handler('export:runBatch')(event, doc, items)).toEqual({ canceled: true })
    expect(run).toHaveBeenCalledTimes(2)
    expect(await fs.readdir(dir)).toEqual(['one.mp4'])
  })

  it('rejects invalid queue entries before starting and lets the user cancel the folder picker', async () => {
    const run = vi.spyOn(runner, 'runExport').mockResolvedValue()
    const batch = handler('export:runBatch')
    const item = { fileName: 'ok' }
    await expect(batch(event, doc, [item, { ...item, sequenceId: 'missing' }])).rejects.toThrow()
    await expect(batch(event, doc, [item, { ...item, range: { start: 2, end: 1 } }])).rejects.toThrow()
    ipc.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    expect(await batch(event, doc, [item])).toEqual({ canceled: true })
    expect(run).not.toHaveBeenCalled()
  })
})

describe('PNG cover IPC', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const save = (data: string) => handler('image:savePng')({ sender: {} }, data)

  it('rejects truncated, oversized and malformed PNGs before decoding or prompting', async () => {
    ipc.showSaveDialog.mockClear()
    ipc.createFromBuffer.mockClear()
    const bytes = Buffer.from(png, 'base64')
    const resized = (width: number, height: number) => {
      const invalid = Buffer.from(bytes)
      invalid.writeUInt32BE(width, 16)
      invalid.writeUInt32BE(height, 20)
      invalid.writeUInt32BE(crc32(invalid.subarray(12, 29)), 29)
      return invalid.toString('base64')
    }
    const iend = bytes.subarray(-12)
    const badIdatCrc = Buffer.from(bytes)
    badIdatCrc[bytes.length - 13] ^= 0xff
    for (const data of [
      bytes.subarray(0, 8).toString('base64'), 'A'.repeat(45 * 1024 * 1024),
      resized(0, 1), resized(1, 0), resized(16385, 1), resized(1, 16385),
      Buffer.concat([bytes, iend]).toString('base64'),
      Buffer.concat([bytes, Buffer.from('extra-data!'), iend]).toString('base64'),
      badIdatCrc.toString('base64'),
      ...[[4, 0], [11, 12], [12, 0], [29, 0]].map(([offset, value]) => {
        const invalid = Buffer.from(bytes)
        invalid[offset] = value
        return invalid.toString('base64')
      })
    ]) await expect(save(data)).rejects.toThrow(/Invalid PNG/)
    expect(ipc.createFromBuffer).not.toHaveBeenCalled()
    expect(ipc.showSaveDialog).not.toHaveBeenCalled()
  })

  it('requires a decoded image with positive dimensions before showing the dialog', async () => {
    ipc.showSaveDialog.mockClear()
    ipc.createFromBuffer.mockReturnValueOnce({ isEmpty: () => true })
    await expect(save(png)).rejects.toThrow(/Invalid PNG/)
    ipc.createFromBuffer.mockReturnValueOnce({ isEmpty: () => false, getSize: () => ({ width: 0, height: 1 }) })
    await expect(save(png)).rejects.toThrow(/Invalid PNG/)
    expect(ipc.showSaveDialog).not.toHaveBeenCalled()
  })

  it('saves a valid PNG unchanged', async () => {
    const path = join(await temporaryDirectory(), 'cover.png')
    ipc.createFromBuffer.mockReturnValueOnce({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) })
    ipc.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path })
    await expect(save(png)).resolves.toEqual({ ok: true, path })
    expect(await fs.readFile(path, 'base64')).toBe(png)
  })
})

describe('media IPC', () => {
  const frame = {}
  const event = { sender: { mainFrame: frame }, senderFrame: frame }

  it('imports supported drops in order and grants access only after successful probing', async () => {
    const dir = await temporaryDirectory()
    const source = join(__dirname, '../../../tests/fixtures/sample.mp4')
    const first = join(dir, 'first.MP4')
    const last = join(dir, 'last.mp4')
    const unsupported = join(dir, 'other.txt')
    const corrupt = join(dir, 'broken.mp4')
    const folder = join(dir, 'directory.mp4')
    for (const path of [first, last, unsupported]) await fs.copyFile(source, path)
    await fs.writeFile(corrupt, 'broken')
    await fs.mkdir(folder)
    const drop = handler('media:importDropped')
    await expect(drop({ ...event, senderFrame: {} }, [first])).rejects.toThrow()
    await expect(drop(event, first)).rejects.toThrow(/lista de archivos/)
    const rejected = [unsupported, corrupt, folder, 'relative.mp4', '']
    const result = await drop(event, [first, ...rejected, last])
    expect(result.assets).toMatchObject([{ path: first, type: 'video' }, { path: last, type: 'video' }])
    expect(result.warning).toContain('5')
    expect([first, last].every(isPathAllowed)).toBe(true)
    expect(rejected.some(isPathAllowed)).toBe(false)
  }, 20000)

  it('ignores the old fixed-size waveform cache', async () => {
    const dir = await temporaryDirectory()
    ipc.getPath.mockReturnValue(dir)
    const path = join(dir, 'sample.mp4')
    await fs.copyFile(join(__dirname, '../../../tests/fixtures/sample.mp4'), path)
    const result = await handler('media:importDropped')(event, [path])
    expect(result.warning).toBeNull()
    const cache = join(dir, 'media-cache', 'waveforms')
    await fs.mkdir(cache, { recursive: true })
    const key = await mediaCacheKey(path, 'waveform-v2:400')
    await fs.writeFile(join(cache, `${key}.json`), JSON.stringify(Array(400).fill(0)))
    const peaks = await handler('media:waveform')(event, path)
    expect(Math.max(...peaks)).toBeGreaterThan(0)
  }, 20000)
})

describe('project document IPC validation', () => {
  it.each([undefined, 1, 2, 3])('opens and recovers schema %s with a legacy outgoing dissolve', async schemaVersion => {
    const dir = await temporaryDirectory()
    ipc.getPath.mockReturnValue(dir)
    const path = join(dir, 'legacy.json')
    const id = 'open-' + 'a'.repeat(24)
    const primary = join(dir, 'project-recovery', id + '.json')
    const backup = join(dir, 'project-recovery', id + '.backup.json')
    const clean = createProject({ name: 'Legacy', width: 640, height: 360 })
    const doc = { ...clean, schemaVersion,
      assets: [{ id: 'a', type: 'color' as const, color: '#ffffff', duration: 0 }],
      tracks: [{ id: 'v', kind: 'video' as const, clips: [{
        id: 'c', assetId: 'a', start: 0, inPoint: 0, outPoint: 2,
        transitionIn: { type: 'dissolve' as const, duration: 0.2 },
        transitionOut: { type: 'dissolve' as const, duration: 0.4 }
      }] }]
    }
    const check = (value: unknown) => {
      expect(isProjectDocument(value)).toBe(true)
      expect(value).toHaveProperty('tracks.0.clips.0.transitionIn', doc.tracks[0].clips[0].transitionIn)
      expect(value).not.toHaveProperty('tracks.0.clips.0.transitionOut')
    }
    await fs.writeFile(path, JSON.stringify(doc))
    check(await readProjectFile(path))
    await expect(writeProjectFile(path, doc)).rejects.toThrow(/invalid project/)
    await writeProjectFile(path, clean)
    check(JSON.parse(await fs.readFile(path + '.bak', 'utf8')))

    await fs.mkdir(join(dir, 'project-recovery'))
    await fs.writeFile(primary, JSON.stringify({ doc, projectPath: null, savedAt: 1, dirty: false }))
    check((await loadAutosaveFiles(primary, backup))?.doc)
    await fs.rename(primary, backup)
    const recovered = await handler('project:readRecovery')({}, id)
    expect(recovered.recoveredFromBackup).toBe(true)
    check(recovered.doc)
  })

  it('distinguishes missing recovery from corrupt recovery and persists an empty document', async () => {
    const directory = await temporaryDirectory()
    const primary = join(directory, 'autosave.json')
    const backup = join(directory, 'autosave.backup.json')
    expect(await loadAutosaveFiles(primary, backup)).toBeNull()
    await fs.writeFile(primary, '{broken')
    await expect(loadAutosaveFiles(primary, backup)).rejects.toThrow(/dañadas/)
    const doc = createProject({ name: 'Intentionally empty', width: 1920, height: 1080, fps: 30 })
    await writeAutosaveFiles(primary, backup, { doc, dirty: true, projectPath: null, savedAt: 5 })
    expect((await loadAutosaveFiles(primary, backup))?.doc.name).toBe('Intentionally empty')
  })
  it.each([{ markers: {} }, { markers: [null] }, { sequences: [{ name: 3 }] }])(
    'recovers the backup when editorial collections are malformed: %j', async (fields) => {
      const dir = await temporaryDirectory()
      const doc = createProject({ name: 'valid', width: 640, height: 360 })
      const env = { doc, dirty: true, savedAt: 1, projectPath: null }
      const broken = { ...doc, ...fields }
      await fs.writeFile(join(dir, 'bad.json'), JSON.stringify(broken))
      await expect(readProjectFile(join(dir, 'bad.json'))).rejects.toThrow()
      await fs.writeFile(join(dir, 'primary'), JSON.stringify({ ...env, doc: broken }))
      await fs.writeFile(join(dir, 'backup'), JSON.stringify(env))
      expect(await loadAutosaveFiles(join(dir, 'primary'), join(dir, 'backup'))).toMatchObject({
        recoveredFromBackup: true, doc
      })
    }
  )

  it('accepts a normal project and rejects malformed clip timing', () => {
    const doc = createProject({ name: 'safe', width: 1920, height: 1080, fps: 30 })
    expect(isProjectDocument(doc)).toBe(true)
    const invalid = structuredClone(doc) as unknown as Record<string, unknown>
    invalid.tracks = [{ id: 'v', kind: 'video', clips: [{ id: 'bad', start: 0, assetId: 'a', inPoint: 3, outPoint: 1 }] }]
    expect(isProjectDocument(invalid)).toBe(false)
  })

  it('rejects non-finite canvas data and relative asset paths', () => {
    const doc = createProject({ name: 'safe', width: 1920, height: 1080, fps: 30 })
    expect(isProjectDocument({ ...doc, canvas: { ...doc.canvas, fps: Number.NaN } })).toBe(false)
    expect(isProjectDocument({
      ...doc,
      assets: [{ id: 'a', type: 'video', path: 'relative.mp4', duration: 1 }]
    })).toBe(false)
  })

  it('rejects filter-bound numeric fields supplied as strings', () => {
    const doc = createProject({ name: 'safe', width: 1920, height: 1080, fps: 30 })
    const invalid = structuredClone(doc) as unknown as Record<string, unknown>
    invalid.tracks = [{
      id: 'v',
      kind: 'video',
      clips: [{
        id: 'clip', assetId: 'asset', start: 0, inPoint: 0, outPoint: 1,
        audio: { compressor: { enabled: true, ratio: '4,anull' } }
      }]
    }]
    invalid.assets = [{ id: 'asset', type: 'video', path: 'C:/safe.mp4', duration: 1 }]
    expect(isProjectDocument(invalid)).toBe(false)
  })

  it('keeps the previous valid manual project as a .bak file', async () => {
    const directory = await temporaryDirectory()
    const path = join(directory, 'project.json')
    const first = createProject({ name: 'first', width: 1920, height: 1080, fps: 30 })
    const second = createProject({ name: 'second', width: 1920, height: 1080, fps: 30 })

    await writeProjectFile(path, first)
    await writeProjectFile(path, second)

    expect(JSON.parse(await fs.readFile(path, 'utf8')).name).toBe('second')
    expect(JSON.parse(await fs.readFile(`${path}.bak`, 'utf8')).name).toBe('first')
  })

  it('migrates unversioned projects and gives a clear error for newer formats', async () => {
    const path = join(await temporaryDirectory(), 'project.json')
    const doc = createProject({ name: 'Project', width: 1920, height: 1080, fps: 30 })
    const legacy = { ...doc, schemaVersion: undefined }
    await fs.writeFile(path, JSON.stringify(legacy))
    expect((await readProjectFile(path)).schemaVersion).toBe(3)
    await fs.writeFile(path, JSON.stringify({ ...doc, schemaVersion: 4 }))
    await expect(readProjectFile(path)).rejects.toThrow(/version 4.*supported/i)
  })

  it('rejects saving a clip that references an absent asset', async () => {
    const path = join(await temporaryDirectory(), 'project.json')
    const doc = createProject({ name: 'Project', width: 1920, height: 1080, fps: 30 })
    const video = { id: 'video', kind: 'video' as const, clips: [
      { id: 'orphan', assetId: 'gone', start: 0, inPoint: 0, outPoint: 1 }
    ] }
    await expect(writeProjectFile(path, { ...doc, tracks: [video] })).rejects.toThrow(/invalid/)
  })

  it('recovers the previous autosave when the primary snapshot is corrupt', async () => {
    const directory = await temporaryDirectory()
    const primary = join(directory, 'autosave.json')
    const backup = join(directory, 'autosave.backup.json')
    const first = createProject({ name: 'first', width: 1920, height: 1080, fps: 30 })
    const second = createProject({ name: 'second', width: 1920, height: 1080, fps: 30 })

    await writeAutosaveFiles(primary, backup, {
      doc: first, projectPath: null, savedAt: 1, dirty: true
    })
    await writeAutosaveFiles(primary, backup, {
      doc: second, projectPath: null, savedAt: 2, dirty: true
    })
    await fs.writeFile(primary, '{broken', 'utf8')

    const recovered = await loadAutosaveFiles(primary, backup)
    expect(recovered?.doc.name).toBe('first')
    expect(recovered?.recoveredFromBackup).toBe(true)
    expect(recovered?.dirty).toBe(true)
  })
})
