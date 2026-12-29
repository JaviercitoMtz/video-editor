import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { ffmpegBin } from '../ffmpeg/bin-paths'
import { spawn } from 'child_process'
import { verifyRenderedMedia } from './render-verification'

const files: string[] = []

function run(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!ffmpegBin) return reject(new Error('ffmpeg missing'))
    const child = spawn(ffmpegBin, args, { windowsHide: true })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`)))
  })
}

afterEach(async () => Promise.all(files.splice(0).map((file) => fs.rm(file, { force: true }))))

describe('verifyRenderedMedia', () => {
  it('decodes a valid short render and reports black frames', async () => {
    const file = join(tmpdir(), `render-verify-${Date.now()}.mp4`)
    files.push(file)
    await run([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=160x90:d=0.5:r=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
      '-shortest', '-pix_fmt', 'yuv420p', file
    ])
    const report = await verifyRenderedMedia(file, { blackMinDuration: 0.1 })
    expect(report.valid).toBe(true)
    expect(report.streams).toEqual({ video: 1, audio: 1 })
    expect(Number.isFinite(report.integratedLufs)).toBe(true)
    expect(report.integratedLufs).toBeLessThan(-18)
    expect(report.truePeakDbtp).toBeGreaterThan(-21)
    expect(report.truePeakDbtp).toBeLessThan(-14)
    expect(report.loudnessRangeLu).toBe(0)
    expect(report.peakAudioDb).toBeGreaterThan(-21)
    expect(report.blackRanges.length).toBeGreaterThan(0)
    expect(report.issues.some((issue) => issue.code === 'render.black_range')).toBe(true)
  }, 15_000)
})
