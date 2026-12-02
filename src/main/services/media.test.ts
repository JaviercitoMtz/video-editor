import { pcmLevels } from './pcm-levels'
import { describe, it, expect } from 'vitest'
import { existsSync, promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ffmpeg from 'fluent-ffmpeg'
import { probe, waveform, detectSilences } from './media'

const fixture = resolve(__dirname, '../../../tests/fixtures/sample.mp4')

describe('media probe', () => {
  it('reads duration, dimensions and audio presence from a real file', async () => {
    expect(existsSync(fixture)).toBe(true)
    const asset = await probe(fixture)
    expect(asset.type).toBe('video')
    expect(asset.duration).toBeGreaterThan(1.5)
    expect(asset.width).toBeGreaterThan(0)
    expect(asset.height).toBeGreaterThan(0)
    expect(asset.hasAudio).toBe(true)
  }, 20000)
})

describe('detectSilences', () => {
  it('finds the silent gap in a tone-silence-tone file', async ({ onTestFinished }) => {
    // 3s sine with the middle second muted → one ~1s silence around [1, 2].
    const dir = await fs.mkdtemp(join(tmpdir(), 'silence-test-'))
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))
    const out = join(dir, 'silence.wav')
    await new Promise<void>((res, rej) => {
      ffmpeg()
        .input('sine=frequency=440:duration=3')
        .inputFormat('lavfi')
        .audioFilters("volume=enable='between(t,1,2)':volume=0")
        .save(out)
        .on('end', () => res())
        .on('error', rej)
    })
    const ranges = await detectSilences(out, { minDuration: 0.3 })
    expect(ranges).toHaveLength(1)
    expect(ranges[0].start).toBeGreaterThan(0.8)
    expect(ranges[0].start).toBeLessThan(1.2)
    expect(ranges[0].end).toBeGreaterThan(1.8)
    expect(ranges[0].end).toBeLessThan(2.2)
  }, 30000)
})

describe('waveform', () => {
  it('preserves peaks and RMS across PCM read boundaries and observes cancellation', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'pcm-test-'))
    try {
      const path = join(dir, 'audio.raw')
      const samples = 131072
      const bytes = Buffer.alloc(samples * 2)
      bytes.writeInt16LE(16384, 65535 * 2)
      bytes.writeInt16LE(-32768, 65536 * 2)
      await fs.writeFile(path, bytes)
      const { peaks, squares, counts } = await pcmLevels(path, 2)
      expect([...peaks]).toEqual([0.5, 1])
      expect([...squares]).toEqual([0.25, 1])
      expect([...counts]).toEqual([65536, 65536])
      let calls = 0
      await expect(pcmLevels(path, 2, () => {
        if (++calls === 2) throw new Error('cancelled')
      })).rejects.toThrow('cancelled')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('returns normalized peaks with signal in them', async () => {
    const peaks = await waveform(fixture)
    expect(peaks).toHaveLength(400)
    expect(Math.max(...peaks)).toBeGreaterThan(0)
    expect(Math.max(...peaks)).toBeLessThanOrEqual(1)
    expect(Math.min(...peaks)).toBeGreaterThanOrEqual(0)
  }, 20000)
})
