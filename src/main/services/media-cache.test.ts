import { cacheInfo, clearAnalysisCache } from './cache-budget'
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { cachedMediaJson, mediaCacheKey } from './media-cache'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function fixture(): Promise<{ root: string; source: string }> {
  const root = await fs.mkdtemp(join(tmpdir(), 'video-editor-cache-'))
  roots.push(root)
  const source = join(root, 'source.bin')
  await fs.writeFile(source, 'first')
  return { root, source }
}

describe('persistent media cache', () => {
  it('counts analysis artifacts against their root budget and only clears owned JSON files', async () => {
    const { root, source } = await fixture()
    const dir = join(root, 'analysis-v1')
    await fs.mkdir(dir)
    await fs.writeFile(join(dir, 'f'.repeat(64) + '.json'), '12345')
    await fs.writeFile(join(dir, 'personal.json'), 'keep')
    expect((await cacheInfo(root)).usedGiB * 2 ** 30).toBe(5)
    await clearAnalysisCache(root)
    expect((await cacheInfo(root)).usedGiB).toBe(0)
    expect(await fs.readdir(dir)).toEqual(['personal.json'])
    expect(await fs.readFile(source, 'utf8')).toBe('first')
  })

  it('retries a thumbnail after a failed generation', async () => {
    const { root, source } = await fixture()
    await expect(cachedMediaJson(root, 'thumbs', source, 'v1', async () => { throw Error('decode') })).rejects.toThrow('decode')
    expect(await cachedMediaJson(root, 'thumbs', source, 'v1', async () => 'recovered')).toBe('recovered')
  })

  it('returns the generated result when the cache directory cannot be written', async () => {
    const { root, source } = await fixture()
    await fs.writeFile(join(root, 'thumbnails'), 'directory blocked')
    await expect(cachedMediaJson(root, 'thumbnails', source, 'v1', async () => 'thumbnail'))
      .resolves.toBe('thumbnail')
  })

  it('reuses a generated value on the next request', async () => {
    const { root, source } = await fixture()
    let calls = 0
    const produce = async () => ({ value: ++calls })
    expect(await cachedMediaJson(root, 'thumbs', source, 'v1', produce)).toEqual({ value: 1 })
    expect(await cachedMediaJson(root, 'thumbs', source, 'v1', produce)).toEqual({ value: 1 })
    expect(calls).toBe(1)
  })

  it('changes the key when source metadata changes', async () => {
    const { source } = await fixture()
    const first = await mediaCacheKey(source, 'v1')
    await fs.appendFile(source, '-changed')
    const second = await mediaCacheKey(source, 'v1')
    expect(second).not.toBe(first)
  })

  it('deduplicates concurrent generation for the same cache entry', async () => {
    const { root, source } = await fixture()
    let calls = 0
    const produce = async () => {
      calls++
      await new Promise((resolve) => setTimeout(resolve, 10))
      return { value: 42 }
    }
    const [left, right] = await Promise.all([
      cachedMediaJson(root, 'thumbs', source, 'concurrent', produce),
      cachedMediaJson(root, 'thumbs', source, 'concurrent', produce)
    ])
    expect(left).toEqual({ value: 42 })
    expect(right).toEqual(left)
    expect(calls).toBe(1)
  })
})
