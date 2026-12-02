import { assertCacheRoom } from './cache-budget'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import { join } from 'path'

const inFlight = new Map<string, Promise<unknown>>()

export async function mediaCacheKey(sourcePath: string, variant: string): Promise<string> {
  const stat = await fs.stat(sourcePath)
  return createHash('sha256')
    .update(`${sourcePath}\0${stat.size}\0${stat.mtimeMs}\0${variant}`)
    .digest('hex')
}

export async function cachedMediaJson<T>(
  cacheRoot: string,
  namespace: string,
  sourcePath: string,
  variant: string,
  produce: () => Promise<T>
): Promise<T> {
  const key = await mediaCacheKey(sourcePath, variant)
  const dir = join(cacheRoot, namespace)
  const path = join(dir, `${key}.json`)
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as T
  } catch {
    // Missing, stale or corrupt cache entries are safe to rebuild.
  }

  const existingJob = inFlight.get(path) as Promise<T> | undefined
  if (existingJob) return existingJob
  const job = (async (): Promise<T> => {
    const value = await produce()
    // Cache failure must not prevent editing with freshly generated media.
    const tmp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
    try {
      const json = JSON.stringify(value)
      await assertCacheRoom(cacheRoot, Buffer.byteLength(json))
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(tmp, json, 'utf8')
      await fs.rename(tmp, path)
    } catch {
      // This cache is optional. A competing writer or an unavailable disk
      // cannot invalidate the result produced for this request.
    } finally {
      await fs.unlink(tmp).catch(() => undefined)
    }
    return value
  })()
  inFlight.set(path, job)
  try {
    return await job
  } finally {
    if (inFlight.get(path) === job) inFlight.delete(path)
  }
}
