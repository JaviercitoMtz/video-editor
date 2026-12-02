import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { AgentArtifactStore } from './artifacts'

const roots: string[] = []

async function store(maxRetained = 200): Promise<AgentArtifactStore> {
  const root = await fs.mkdtemp(join(tmpdir(), 'video-editor-artifacts-'))
  roots.push(root)
  return new AgentArtifactStore(root, maxRetained)
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe('AgentArtifactStore', () => {
  it('persists JSON-safe results and lists metadata without loading data', async () => {
    const artifacts = await store()
    const meta = await artifacts.put('content analysis', { score: 0.82, ranges: [{ start: 1, end: 2 }] }, {
      label: 'Gameplay analysis', revision: 'rev_1', jobId: 'job_1'
    })

    expect(meta.type).toBe('content-analysis')
    expect(meta.bytes).toBeGreaterThan(0)
    expect(await artifacts.list()).toEqual([meta])
    expect(await artifacts.get(meta.id)).toEqual({
      meta,
      data: { score: 0.82, ranges: [{ start: 1, end: 2 }] }
    })
  })

  it('reads one artifact at a time when listing metadata', async () => {
    const artifacts = await store()
    const metas = await Promise.all([1, 2, 3].map(i => artifacts.put('plan', { i }, { label: String(i) })))
    let reading = 0
    let maximum = 0
    const original = fs.readFile.bind(fs)
    const read = vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
      maximum = Math.max(maximum, ++reading)
      try { return await original(...args) } finally { reading-- }
    })
    try {
      expect(await artifacts.list()).toHaveLength(metas.length)
      expect(maximum).toBe(1)
    } finally {
      read.mockRestore()
    }
  })

  it('rejects traversal ids, prunes old records and deletes safely', async () => {
    const artifacts = await store(2)
    const first = await artifacts.put('plan', { index: 1 })
    await new Promise((resolve) => setTimeout(resolve, 2))
    const second = await artifacts.put('plan', { index: 2 })
    await new Promise((resolve) => setTimeout(resolve, 2))
    const third = await artifacts.put('plan', { index: 3 })

    expect((await artifacts.list()).map((item) => item.id)).toEqual([third.id, second.id])
    expect(await artifacts.get(first.id)).toBeNull()
    await expect(artifacts.get('../secret')).rejects.toThrow('Invalid artifact id')
    expect(await artifacts.delete(second.id)).toBe(true)
    expect(await artifacts.delete(second.id)).toBe(false)
  })
})
