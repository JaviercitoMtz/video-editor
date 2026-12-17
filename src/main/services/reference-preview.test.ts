import { existsSync, promises as fs } from 'fs'
import { dirname } from 'path'
import { expect, it, vi } from 'vitest'
import { createProject } from '@shared/document/ops'
import { referenceChoices } from '@shared/types/reference-preview'
import { runExport } from '../ffmpeg/runner'
import { referenceIssue, ReferencePreview } from './reference-preview'

vi.mock('../ffmpeg/runner', () => ({ runExport: vi.fn() }))

const doc = createProject({ name: 'Prueba', width: 1280, height: 720, fps: 30 })
doc.tracks = [{ kind: 'effect', id: 'fx', clips: [{ id: 'a', start: 0, end: 60, effect: { type: 'blur' } }] }]
const request = { id: 'preview-1', range: { start: 4, end: 6 }, choices: referenceChoices({ fps: 24, masterLimiter: false }) }

it('rejects ranges outside the montage, oversized or subframe previews', () => {
  for (const [start, end] of [[-1, 1], [0, Infinity], [NaN, 1], [4, 4.01], [0, 16], [55, 62], [4, 0]]) {
    expect(referenceIssue(doc, { ...request, range: { start, end } })).toBeTruthy()
  }
  expect(referenceIssue({ ...doc, canvas: { ...doc.canvas, width: 8192 } }, request)).toBeTruthy()
  expect(referenceIssue(doc, request)).toBeUndefined()
})

it('renders the full sequence at the requested range, unlinks its private file before returning bytes', async () => {
  const service = new ReferencePreview()
  let output = ''
  vi.mocked(runExport).mockImplementationOnce(async (source, path, _p, _s, settings, range) => {
    output = path
    expect(source).toBe(doc)
    expect(settings).toMatchObject({ fps: 24, masterLimiter: false, crf: 23, encodePreset: 'veryfast' })
    expect(range).toEqual(request.range)
    await fs.writeFile(path, 'ok')
  })
  expect(await service.run(1, doc, request, vi.fn())).toEqual({ bytes: new Uint8Array([111, 107]) })
  expect(existsSync(dirname(output))).toBe(false)
})

it('does not enqueue duplicates or let stale cancellation interrupt another render, and cleans up on failure', async () => {
  const service = new ReferencePreview()
  let output = ''
  let announce!: () => void
  const ready = new Promise<void>(resolve => { announce = resolve })
  vi.mocked(runExport).mockImplementationOnce(async (_, path, _p, signal) => {
    output = path
    await fs.writeFile(path, 'partial')
    announce()
    await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve()))
    throw new Error('aborted')
  })
  const result = service.run(1, doc, request, vi.fn())
  await ready
  await service.cancel(2, request.id)
  await service.cancel(1, 'older')
  expect(await service.run(1, doc, request, vi.fn())).toHaveProperty('error')
  await service.cancel(1, request.id)
  expect(await result).toEqual({ canceled: true })
  expect(existsSync(dirname(output))).toBe(false)
  vi.mocked(runExport).mockImplementationOnce(async (_, path) => {
    output = path
    await fs.writeFile(path, 'partial')
    throw new Error('private path')
  })
  const failed = await service.run(1, doc, request, vi.fn())
  expect(failed).toHaveProperty('error')
  expect(JSON.stringify(failed)).not.toContain('private path')
  expect(existsSync(dirname(output))).toBe(false)
})
