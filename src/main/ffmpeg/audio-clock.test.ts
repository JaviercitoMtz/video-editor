import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createProject } from '@shared/document/ops'
import { allowPath } from '../media-access'
import { detectSilences, extractPcm16k, waveform } from '../services/media'
import { analyzeMedia } from '../services/media-analysis'
import { syncMulticam } from '../services/multicam-sync'
import { ffmpegBin } from './bin-paths'
import { runExport } from './runner'

const dir = mkdtempSync(join(tmpdir(), 'source-audio-clock-'))
const audio = join(dir, 'reference.wav')
const delayed = join(dir, 'offset.mkv')
const gapped = join(dir, 'gap.mkv')
const ff = (...args: string[]) => execFileSync(ffmpegBin!, ['-v', 'error', ...args], { windowsHide: true })

beforeAll(() => {
  // Both containers start with video. The first audio packet is 400 ms late,
  // and the second file has another 400 ms with no packets at 1.04 s.
  ff('-f', 'lavfi', '-i', 'aevalsrc=sin(2*PI*410*t)*(0.26+0.15*sin(3*t*t)+0.06*cos(17*t)):s=16000:d=3', audio)
  for (const path of [delayed, gapped]) {
    const shift = path === delayed ? '0.4' : '0.4+gte(T,0.64)*0.4'
    ff('-f', 'lavfi', '-i', 'color=size=96x64:rate=25:duration=3.8', '-i', audio,
      '-af', `asetnsamples=n=1024:p=0,asetpts='PTS+(${shift})/TB'`, '-c:v', 'libx264', '-c:a', 'pcm_s16le', path)
  }
  for (const path of [audio, delayed, gapped]) allowPath(path)
}, 20_000)

afterAll(() => rmSync(dir, { recursive: true, force: true }))

function peak(pcm: Buffer, time: number): number {
  const offset = Math.round(time * 16_000) * 4
  let value = 0
  for (let i = offset; i < offset + 800 * 4; i += 4) value = Math.max(value, Math.abs(pcm.readFloatLE(i)))
  return value
}

describe('source audio timestamps', () => {
  it('includes a late first packet in camera sync, even after seeking into the initial silence', async () => {
    for (const inPoint of [0, 0.3]) {
      const result = await syncMulticam({ id: 'sync', sources: [
        { path: audio, inPoint: 0, outPoint: 3, speed: 1 },
        { path: delayed, inPoint, outPoint: 3.4, speed: 1 }
      ] }, new AbortController().signal)
      expect(result).toMatchObject({ matches: [{ lag: inPoint === 0 ? 0.4 : 0.1 }] })
    }
  })

  it('gives Whisper, waveforms and silence analysis the same time axis as the video', async () => {
    const pcm = await extractPcm16k(gapped, 0.2, 2)
    expect(peak(pcm, 0.05)).toBe(0)
    expect(peak(pcm, 0.5)).toBeGreaterThan(0.05)
    expect(peak(pcm, 1)).toBe(0)
    expect(peak(pcm, 1.5)).toBeGreaterThan(0.05)
    const peaks = await waveform(gapped, 38)
    expect(peaks[1]).toBe(0)
    expect(peaks[6]).toBeGreaterThan(0.05)
    expect(peaks[12]).toBe(0)
    const silences = await detectSilences(gapped, { from: 0.2, to: 2, minDuration: 0.15 })
    const analysis = await analyzeMedia({ path: gapped, features: ['audio'], range: { start: 0.2, end: 2 },
      audio: { minSilenceDuration: 0.15, buckets: 18 }, cache: { enabled: false } })
    expect(analysis.audio?.buckets[10].peak).toBe(0)
    for (const ranges of [silences, analysis.audio!.silences]) {
      expect(ranges).toHaveLength(2)
      expect(ranges[0].start).toBeCloseTo(0.2, 2)
      expect(ranges[0].end).toBeCloseTo(0.4, 2)
      expect(ranges[1].start).toBeCloseTo(1.04, 2)
      expect(ranges[1].end).toBeCloseTo(1.44, 2)
    }
  }, 20_000)

  it('keeps packet gaps in the exported audio before splitting and trimming a repeated source', async () => {
    const doc = createProject({ name: 'Sync', width: 96, height: 64, fps: 25 })
    doc.assets = [{ id: 'a', type: 'video', path: gapped, duration: 3.8, hasAudio: true }]
    doc.tracks = [{ id: 'v', kind: 'video', clips: [
      { id: 'first', assetId: 'a', start: 0, inPoint: 0, outPoint: 2 },
      { id: 'second', assetId: 'a', start: 2, inPoint: 1.2, outPoint: 2 }
    ] }]
    const path = join(dir, 'render.mp4')
    await runExport(doc, path, undefined, undefined, { encoder: 'software', masterLimiter: false })
    const pcm = ff('-i', path, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1')
    for (const time of [0.1, 1.2, 2.1]) expect(peak(pcm, time)).toBeLessThan(0.001)
    for (const time of [0.5, 1.6, 2.4]) expect(peak(pcm, time)).toBeGreaterThan(0.04)
  }, 20_000)
})
