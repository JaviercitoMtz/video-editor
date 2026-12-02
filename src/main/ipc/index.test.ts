import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createProject } from '@shared/document/ops'
import {
  isProjectDocument,
  loadAutosaveFiles,
  readProjectFile,
  writeAutosaveFiles,
  writeProjectFile
} from './index'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => fs.rm(path, { recursive: true, force: true })))
})

async function temporaryDirectory(): Promise<string> {
  const path = await fs.mkdtemp(join(tmpdir(), 'video-editor-ipc-'))
  temporaryDirectories.push(path)
  return path
}

describe('project document IPC validation', () => {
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
