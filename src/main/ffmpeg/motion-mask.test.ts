import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import ffmpeg from 'ffmpeg-static'
import { addAsset, addClipToTrack, addTrack, createProject } from '@shared/document/ops'
import { regionAt } from '@shared/document/motion-path'
import type { CensorshipRegion } from '@shared/types/document'
import { runExport } from './runner'

describe('animated mask export', () => {
  it('keeps exact frame boundaries for overlapping masks, including a one-frame tail', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mask-overlap-'))
    try {
      const input = join(dir, 'grid.png')
      const out = join(dir, 'layered.mp4')
      const width = 320, height = 180, fps = 30
      execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i',
        "nullsrc=s=320x180,geq=lum='if(mod(floor(X/3)+floor(Y/3),2),235,16)':cb=128:cr=128",
        '-frames:v', '1', '-threads', '1', input])
      let doc = createProject({ name: 'Stacked', width, height, fps })
      doc = addAsset(doc, { id: 'grid', type: 'image', path: input, duration: 0, width, height })
      doc = addClipToTrack(doc, doc.tracks[0].id, { id: 'v', assetId: 'grid', start: 0, inPoint: 0, outPoint: 1 })
      doc = addTrack(doc, 'effect')
      const trackId = doc.tracks.find(t => t.kind === 'effect')!.id
      const times = [[0, 0.39], [0.27, 0.53], [29 / fps, 1]]
      times.forEach(([start, end], i) => {
        const box = { x: 0.04 + i * 0.32, y: 0.25, width: 0.26, height: 0.5 }
        const region: CensorshipRegion = {
          ...box, mode: i === 1 ? 'blur' : 'pixelate', shape: i === 1 ? 'rectangle' : 'ellipse',
          keyframes: i === 1 ? undefined : [{ t: 0, ...box }, { t: end - start, ...box, y: 0.33 }]
        }
        doc = addClipToTrack(doc, trackId, { id: 'mask' + i, start, end, effect: { type: 'blur', region } })
      })
      await runExport(doc, out, undefined, undefined, { encoder: 'software', crf: 0, fps })
      const pixels = execFileSync(ffmpeg!, ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], { maxBuffer: 2 << 20 })
      const stride = width * height
      expect(pixels.length).toBe(stride * fps)
      for (let n = 0; n < fps; n++) {
        times.forEach(([start, end], i) => {
          const x = Math.round((0.17 + 0.32 * i) * width)
          const p = width * 90 + x - 12
          const original = pixels.subarray(20 * stride + p, 20 * stride + p + 24)
          const patch = pixels.subarray(n * stride + p, n * stride + p + 24)
          const changed = patch.reduce((sum, value, x) => sum + Math.abs(value - original[x]), 0) / 24
          expect(changed > 32, `Mask ${i} frame ${n}`).toBe(n / fps >= start && n / fps < end)
        })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it.each(['blur', 'pixelate'] as const)('tracks the changing center, size and corners with %s', async mode => {
    const dir = mkdtempSync(join(tmpdir(), 'mask-motion-'))
    try {
      const input = join(dir, 'grid.png')
      const out = join(dir, 'grid.mp4')
      const width = 320, height = 240, fps = 12
      execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i',
        "nullsrc=s=320x240,geq=lum='if(mod(floor(X/3)+floor(Y/3),2),235,16)':cb=128:cr=128", '-frames:v', '1', '-threads', '1', input])
      let doc = createProject({ name: 'Motion', width, height, fps })
      doc = addAsset(doc, { id: 'grid', type: 'image', path: input, duration: 0, width, height })
      doc = addClipToTrack(doc, doc.tracks[0].id, { id: 'v', assetId: 'grid', start: 0, inPoint: 0, outPoint: 2 })
      doc = addTrack(doc, 'effect')
      // More points than an unbalanced expression parser tolerates.
      const keyframes = Array.from({ length: 181 }, (_, i) => ({
        t: i / 120, x: 0.05 + i / 180 * 0.5, y: 0.12 + i / 180 * 0.38,
        width: 0.26 + i / 180 * 0.1, height: 0.32 - i / 180 * 0.08
      }))
      const region: CensorshipRegion = { mode, ...keyframes[0], shape: mode === 'blur' ? 'ellipse' : 'rectangle', keyframes }
      doc = addClipToTrack(doc, doc.tracks.find(t => t.kind === 'effect')!.id,
        { id: 'fx', start: 0.25, end: 1.75, effect: { type: 'blur', region, intensity: 0.8 } })
      await runExport(doc, out, undefined, undefined, { encoder: 'software', crf: 0, fps })
      const pixels = execFileSync(ffmpeg!, ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], { maxBuffer: 4 << 20 })
      expect(pixels.length).toBe(width * height * 24)
      const difference = (n: number, x: number, y: number, side = 12) => {
        let sum = 0
        for (let i = Math.round(y - side / 2); i < Math.round(y + side / 2); i++) {
          for (let j = Math.round(x - side / 2); j < Math.round(x + side / 2); j++) {
            const p = i * width + j
            sum += Math.abs(pixels[p] - pixels[n * width * height + p])
          }
        }
        return sum / (side * side)
      }
      for (let frame = 0; frame < 24; frame++) {
        const pose = regionAt(region, frame / fps - 0.25)
        const cx = (pose.x + pose.width / 2) * width, cy = (pose.y + pose.height / 2) * height
        const visible = frame >= 3 && frame < 21
        const center = difference(frame, cx, cy)
        expect(center > 32, 'center frame ' + frame + ' delta ' + center).toBe(visible)
        const insideCorner = difference(frame, pose.x * width + 5, pose.y * height + 5, 6)
        expect(insideCorner > 12, 'corner frame ' + frame).toBe(visible && region.shape !== 'ellipse')
        expect(difference(frame, pose.x * width - 9, cy)).toBeLessThan(0.2)
        expect(difference(frame, (pose.x + pose.width) * width + 9, cy)).toBeLessThan(0.2)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60000)
})
