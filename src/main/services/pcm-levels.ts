import { promises as fs } from 'node:fs'

// Use the actual decoded length for exact bucket boundaries, even for media
// with inaccurate container durations. Read at most one block into JS memory.
export async function pcmLevels(path: string, buckets: number, checkCanceled?: () => void) {
  const file = await fs.open(path, 'r')
  try {
    const sampleCount = Math.floor((await file.stat()).size / 2)
    const bucketCount = Math.min(buckets, Math.max(1, sampleCount))
    const peaks = new Float64Array(bucketCount)
    const squares = new Float64Array(bucketCount)
    const counts = new Float64Array(bucketCount)
    const buffer = Buffer.allocUnsafe(128 * 1024)
    let totalSquares = 0
    let peak = 0
    let index = 0
    while (index < sampleCount) {
      checkCanceled?.()
      const bytes = Math.min(buffer.length, (sampleCount - index) * 2)
      let filled = 0
      while (filled < bytes) {
        const { bytesRead } = await file.read(buffer, filled, bytes - filled, index * 2 + filled)
        if (!bytesRead) throw new Error('Unexpected end of decoded audio.')
        filled += bytesRead
      }
      for (let offset = 0; offset < bytes; offset += 2, index++) {
        const amplitude = Math.abs(buffer.readInt16LE(offset)) / 32768
        const bucket = Math.floor(index * bucketCount / sampleCount)
        peaks[bucket] = Math.max(peaks[bucket], amplitude)
        squares[bucket] += amplitude * amplitude
        counts[bucket]++
        totalSquares += amplitude * amplitude
        peak = Math.max(peak, amplitude)
      }
    }
    return { sampleCount, peaks, squares, counts, totalSquares, peak }
  } finally {
    await file.close()
  }
}
