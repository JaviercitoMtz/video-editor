import { spawn } from 'child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { join, resolve as resolvePath } from 'path'
import { tmpdir } from 'os'
import { ffmpegBin } from '../ffmpeg/bin-paths'
import {
  analyzeMedia,
  MediaAnalysisCanceledError,
  type MediaAnalysisProgress,
  type MediaAnalysisRequest
} from './media-analysis'

let root: string
let fixture: string
const imageFixture = resolvePath(__dirname, '../../../tests/fixtures/sample.png')

function runFfmpeg(args: string[]): Promise<void> {
  const binary = ffmpegBin
  if (!binary) throw new Error('ffmpeg binary not found')
  return new Promise((resolve, reject) => {
    const process = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    const stderr: Buffer[] = []
    process.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    process.on('error', reject)
    process.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(Buffer.concat(stderr).toString('utf8')))
    })
  })
}

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'video-editor-analysis-test-'))
  fixture = join(root, 'cuts.mp4')
  await runFfmpeg([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=160x120:d=1:r=10',
    '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:d=1:r=10',
    '-f', 'lavfi', '-i', 'color=c=green:s=160x120:d=1:r=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-filter_complex',
    "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]volume=enable='between(t,1,2)':volume=0[a]",
    '-map', '[v]', '-map', '[a]', '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', fixture
  ])
}, 30_000)

afterAll(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true })
})

describe('media agent analysis', () => {
  it('returns JSON-safe metadata, capabilities, scenes, audio and visual samples', async () => {
    const progress: MediaAnalysisProgress[] = []
    const result = await analyzeMedia(
      {
        path: fixture,
        features: ['scenes', 'audio', 'thumbnails', 'contactSheet', 'ocr'],
        scene: { threshold: 0.1, minGap: 0.1 },
        audio: { buckets: 12, minSilenceDuration: 0.3 },
        thumbnails: { count: 3, width: 96 },
        contactSheet: { count: 4, columns: 2, cellWidth: 80 },
        cache: { enabled: false }
      },
      { onProgress: (event) => progress.push(event) }
    )

    expect(result.schemaVersion).toBe(1)
    expect(result.metadata.duration).toBeGreaterThan(2.8)
    expect(result.metadata.streams.some((stream) => stream.type === 'video')).toBe(true)
    expect(result.metadata.streams.some((stream) => stream.type === 'audio')).toBe(true)
    expect(result.capabilities.ocr).toEqual({ supported: false, reason: 'engine_not_configured' })
    expect(result.ocr).toEqual({ supported: false, reason: 'engine_not_configured', items: [] })
    expect(result.scenes?.length).toBeGreaterThanOrEqual(2)
    expect(result.scenes?.some((scene) => Math.abs(scene.time - 1) < 0.2)).toBe(true)
    expect(result.scenes?.some((scene) => Math.abs(scene.time - 2) < 0.2)).toBe(true)
    expect(result.audio?.buckets).toHaveLength(12)
    expect(result.audio?.peak).toBeGreaterThan(0)
    expect(result.audio?.silences.some((silence) => silence.start < 1.2 && silence.end > 1.8)).toBe(true)
    expect(result.thumbnails).toHaveLength(3)
    expect(result.thumbnails?.every((image) => image.dataUrl.startsWith('data:image/png;base64,'))).toBe(true)
    expect(result.thumbnails?.every((image) => image.width === 96 && image.height > 0)).toBe(true)
    expect(result.contactSheet?.columns).toBe(2)
    expect(result.contactSheet?.rows).toBe(2)
    expect(result.contactSheet?.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(progress.at(-1)?.fraction).toBe(1)
    expect(() => JSON.stringify(result)).not.toThrow()
  }, 30_000)

  it('keeps analysis timestamps in source time for a selected range', async () => {
    const result = await analyzeMedia({
      path: fixture,
      range: { start: 0.75, end: 2.25 },
      features: ['audio', 'thumbnails'],
      audio: { buckets: 3, minSilenceDuration: 0.2 },
      thumbnails: { count: 2, width: 64 },
      cache: { enabled: false }
    })
    expect(result.range).toEqual({ start: 0.75, end: 2.25 })
    expect(result.audio?.buckets[0].start).toBeCloseTo(0.75, 2)
    expect(result.audio?.buckets.at(-1)?.end).toBeCloseTo(2.25, 2)
    expect(result.audio?.silences[0].start).toBeGreaterThanOrEqual(0.9)
    expect(result.audio?.silences[0].end).toBeLessThanOrEqual(2.1)
    expect(result.thumbnails?.every((image) => image.time > 0.75 && image.time < 2.25)).toBe(true)
  }, 30_000)

  it('keys persistent cache entries by normalized options and source mtime', async () => {
    const cacheRoot = join(root, 'cache')
    const request: MediaAnalysisRequest = { path: fixture, features: ['metadata'], cache: { root: cacheRoot } }
    const first = await analyzeMedia(request)
    const second = await analyzeMedia(request)
    expect(second).toEqual(first)
    const cacheDir = join(cacheRoot, 'analysis-v1')
    expect((await fs.readdir(cacheDir)).filter((name) => name.endsWith('.json'))).toHaveLength(1)

    const stat = await fs.stat(fixture)
    await fs.utimes(fixture, stat.atime, new Date(stat.mtimeMs + 10_000))
    await analyzeMedia(request)
    expect((await fs.readdir(cacheDir)).filter((name) => name.endsWith('.json'))).toHaveLength(2)

    await analyzeMedia({ ...request, scene: { threshold: 0.55 } })
    expect((await fs.readdir(cacheDir)).filter((name) => name.endsWith('.json'))).toHaveLength(3)
  }, 30_000)

  it('rejects immediately with a typed error when canceled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(analyzeMedia({ path: fixture }, { signal: controller.signal }))
      .rejects.toBeInstanceOf(MediaAnalysisCanceledError)
  })

  it('handles a zero-duration image without pretending a contact sheet is available', async () => {
    const result = await analyzeMedia({
      path: imageFixture,
      features: ['metadata', 'thumbnails', 'contactSheet'],
      thumbnails: { count: 4, width: 80 },
      cache: { enabled: false }
    })
    expect(result.range).toEqual({ start: 0, end: 0 })
    expect(result.capabilities.thumbnails.supported).toBe(true)
    expect(result.capabilities.contactSheet).toEqual({ supported: false, reason: 'zero_duration' })
    expect(result.thumbnails).toHaveLength(1)
    expect(result.contactSheet).toBeUndefined()
  }, 20_000)
})
