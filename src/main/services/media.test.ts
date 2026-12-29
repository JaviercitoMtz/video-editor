import { pcmLevels } from './pcm-levels'
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import { ffmpegBin } from '../ffmpeg/bin-paths'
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
    expect(asset.colorTransfer).toBeUndefined()
    expect(asset.colorPrimaries).toBeUndefined()
    expect(asset.colorSpace).toBeUndefined()
  }, 20000)

  for (const colorTransfer of ['smpte2084', 'arib-std-b67']) {
    it(`reads ${colorTransfer} and BT.2020 tags from a 10-bit MP4`, async ({ onTestFinished }) => {
      const dir = await fs.mkdtemp(join(tmpdir(), 'probe-hdr-'))
      onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))
      const path = join(dir, 'hdr.mp4')
      execFileSync(ffmpegBin!, [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x64,format=yuv420p10le',
        '-frames:v', '1', '-c:v', 'libx264', '-color_trc', colorTransfer,
        '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc', path
      ], { windowsHide: true })
      expect(await probe(path)).toMatchObject({
        type: 'video', colorTransfer, colorPrimaries: 'bt2020', colorSpace: 'bt2020nc'
      })
    }, 20000)
  }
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
  it('uses ten peaks per decoded second for longer audio and honors explicit counts', async ({ onTestFinished }) => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'waveform-test-'))
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'tone.wav')
    await new Promise<void>((resolve, reject) => {
      ffmpeg()
        .input('sine=frequency=440:duration=60:sample_rate=8000')
        .inputFormat('lavfi')
        .audioFilters("volume=enable='between(t,29,31)':volume=0")
        .save(path)
        .on('end', () => resolve())
        .on('error', reject)
    })
    const peaks = await waveform(path)
    expect(peaks).toHaveLength(600)
    expect(peaks[280]).toBeGreaterThan(0)
    expect(peaks[300]).toBe(0)
    expect(peaks[320]).toBeGreaterThan(0)
    expect(await waveform(path, 38)).toHaveLength(38)
  }, 20000)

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
