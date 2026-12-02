import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import ffmpegPath from 'ffmpeg-static'
import { runExport } from './runner'
import { createProject, addAsset, addClipToTrack, addTrack } from '@shared/document/ops'
import type { CensorshipRegion } from '@shared/types/document'

describe('censorship real export', () => {
  it.each(['blur', 'pixelate'] as const)('renders %s only inside its rectangle and [start,end) interval', async mode => {
    const dir = mkdtempSync(join(tmpdir(), `censorship-${mode}-`))
    try {
      const image = join(dir, 'checker.png')
      execFileSync(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', "nullsrc=s=320x240,geq=lum='if(mod(floor(X/4)+floor(Y/4),2),235,16)':cb=128:cr=128", '-frames:v', '1', '-threads', '1', image])
      let doc = createProject({ name: 'censorship test', width: 320, height: 240, fps: 12 })
      doc = addAsset(doc, { id: 'checker', type: 'image', path: image, duration: 0, width: 320, height: 240 })
      doc = addClipToTrack(doc, doc.tracks.find(t => t.kind === 'video')!.id, { id: 'video', assetId: 'checker', start: 0, inPoint: 0, outPoint: 2 })
      const base = join(dir, 'baseline.mp4')
      const masked = join(dir, 'masked.mp4')
      await runExport(doc, base, undefined, undefined, { encoder: 'software', crf: 0, fps: 12 })
      doc = addTrack(doc, 'effect')
      const region: CensorshipRegion = { mode, x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
      doc = addClipToTrack(doc, doc.tracks.find(t => t.kind === 'effect')!.id, { id: 'mask', start: 0.5, end: 1.5, effect: { type: 'blur', intensity: 0.9, region } })
      await runExport(doc, masked, undefined, undefined, { encoder: 'software', crf: 0, fps: 12 })
      const decode = (path: string) => execFileSync(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-i', path, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 20_000_000 })
      const baseline = decode(base)
      const output = decode(masked)
      expect(output.length).toBe(baseline.length)
      expect(output.length / (320 * 240 * 3)).toBe(24)
      const difference = (frame: number, left: number, top: number, width: number, height: number) => {
        let sum = 0
        for (let y = top; y < top + height; y++) for (let x = left; x < left + width; x++) {
          const offset = (frame * 320 * 240 + y * 320 + x) * 3
          for (let channel = 0; channel < 3; channel++) sum += Math.abs(baseline[offset + channel] - output[offset + channel])
        }
        return sum / (width * height * 3)
      }
      // Every frame, including exact half-second boundary frames. This also
      // catches a mask leaking one extra frame at its exclusive end.
      for (let frame = 0; frame < 24; frame++) {
        const inside = difference(frame, 88, 68, 144, 104)
        if (frame >= 6 && frame < 18) expect(inside).toBeGreaterThan(40)
        else expect(inside).toBeLessThan(0.1)
        expect(difference(frame, 4, 4, 60, 232)).toBeLessThan(0.1)
        expect(difference(frame, 256, 4, 60, 232)).toBeLessThan(0.1)
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 60000)
})
