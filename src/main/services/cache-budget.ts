import { promises as fs } from 'fs'
import { join } from 'path'

const GiB = 2 ** 30
const jsonNamespaces = ['thumbnails', 'waveforms', 'analysis-v1']
export async function cacheInfo(root: string): Promise<{ usedGiB: number; budgetGiB: number; freeGiB: number; path: string }> {
  await fs.mkdir(root, { recursive: true })
  const disk = await fs.statfs(root)
  const free = disk.bavail * disk.bsize
  let used = 0
  for (const namespace of ['proxies', ...jsonNamespaces]) {
    const dir = join(root, namespace)
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.(json|mp4)$/.test(entry.name)) continue
      used += (await fs.stat(join(dir, entry.name)).catch(() => ({ size: 0 }))).size
    }
  }
  // Keep 20 GiB for Windows, exports and project recovery, and at most 20 GiB cache.
  const budget = Math.max(0, Math.min(20 * GiB, (free + used) * 0.2, free + used - 20 * GiB))
  return { path: root, usedGiB: used / GiB, budgetGiB: budget / GiB, freeGiB: free / GiB }
}
export async function assertCacheRoom(root: string, estimateBytes = 1024 * 1024): Promise<void> {
  const info = await cacheInfo(root)
  if (info.usedGiB + estimateBytes / GiB > info.budgetGiB) throw new Error('La caché alcanzó su presupuesto de disco. Libera espacio o usa los originales.')
}
export async function clearAnalysisCache(root: string): Promise<void> {
  // Only regenerable application-owned JSON; never media, projects, or directory recursion.
  for (const namespace of jsonNamespaces) {
    const dir = join(root, namespace)
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name)) await fs.unlink(join(dir, entry.name)).catch(() => undefined)
    }
  }
}
