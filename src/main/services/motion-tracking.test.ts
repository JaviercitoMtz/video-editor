import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ffmpeg from 'ffmpeg-static'
import { addAsset, addClipToTrack, createProject, updateClip } from '@shared/document/ops'
import type { TextClip } from '@shared/types/document'
import { trackingPatch, trackingTarget } from '@shared/document/motion-tracking'
import { planReframeVertical } from '@shared/agent/macros'
import { textLayerPose } from '@shared/subtitles/text-pose'
import { runExport } from '../ffmpeg/runner'
import { analyzeMotion } from './motion-tracking'
import { SubjectTracker } from './subject-tracker'

const width = 320, height = 180, fps = 24
const title: TextClip = {
  id: 'label', start: 0, end: 2, text: 'X', source: 'manual',
  style: { fontFamily: 'Montserrat', fontSize: 22, fontWeight: 700, bold: true, italic: false, color: '#ffffff', align: 'center', x: 0.5, y: 0.2 }
}
const bounds = { x: 24 / width, y: 76 / height, width: 44 / width, height: 38 / height }

function fixture(file: string, disappear = false) {
  execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=24:d=2',
    '-f', 'lavfi', '-i', 'color=0x555555:s=44x38:r=24:d=2,drawbox=x=6:y=6:w=14:h=20:c=white:t=fill,drawbox=x=24:y=8:w=16:h=12:c=yellow:t=3',
    '-filter_complex', "[0:v][1:v]overlay=x='24+96*t':y='76+24*t'" + (disappear ? ":enable='lt(t,1)'" : ''),
    '-c:v', 'libx264', '-crf', '10', file])
  let doc = createProject({ name: 'Tracking', width, height, fps })
  doc = addAsset(doc, { id: 'source', path: file, type: 'video', width, height, duration: 2 })
  doc = addClipToTrack(doc, doc.tracks[0].id, { id: 'v', assetId: 'source', start: 0, inPoint: 0, outPoint: 2 })
  return addClipToTrack(doc, doc.tracks[2].id, title)
}

describe('local subject tracking', () => {
  it('tracks the original take on the only video layer, independent of framing and timeline offset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 've-reframe-'))
    try {
      const doc = structuredClone(fixture(join(dir, 'source.mp4')))
      const video = doc.tracks.find(t => t.kind === 'video')!
      doc.canvas = { width: 108, height: 192, fps }
      doc.tracks = [{ ...video, clips: [{
        ...video.clips[0], start: 10, inPoint: 0.5, crop: { x: 0.7, y: 0, width: 0.3, height: 1 },
        transform: { x: -80, y: 70, scale: 2, rotation: 25 }
      }] }]
      expect(trackingTarget(doc, 'v', null)).toHaveProperty('error')
      const request = { mode: 'reframe' as const, clipId: 'v', bounds: { ...bounds, x: 72 / width, y: 88 / height } }
      const result = await analyzeMotion(doc, null, request, { signal: new AbortController().signal, samples: true })
      expect(result.samples?.[0]).toMatchObject({ width, height, t: 0 })
      expect(result.lostAt).toBeUndefined()
      expect(result.points).toHaveLength(19)
      for (const p of result.points) expect(Math.abs(p.x * width - (72 + 96 * p.t))).toBeLessThan(3)
      const [command] = planReframeVertical(doc, { ...doc.canvas, subjectPoints: { v: result.points } }).commands
      if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
      const clip = command.doc.tracks.find(t => t.kind === 'video')!.clips[0]
      expect(clip.crop).toBeUndefined()
      expect(clip.keyframes?.at(-1)?.x).toBeLessThan(0)
      expect(clip.keyframes?.[0].x).toBeGreaterThan(0)
      await expect(analyzeMotion(doc, null, { ...request, mode: undefined }, { signal: new AbortController().signal }))
        .rejects.toThrow(/gráfico/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 30000)

  it('exports the two source crops without a black seam or an extra row of the other panel', async () => {
    const dir = mkdtempSync(join(tmpdir(), 've-panels-'))
    try {
      const file = join(dir, 'split.mp4')
      execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i',
        'color=white:s=320x180:r=24:d=1,drawbox=x=160:y=0:w=160:h=180:c=0x555555:t=fill', file])
      let doc = createProject({ name: 'Panels', width, height, fps })
      doc = addAsset(doc, { id: 'source', path: file, type: 'video', width, height, duration: 1 })
      doc = addClipToTrack(doc, doc.tracks[0].id, { id: 'v', assetId: 'source', start: 0, inPoint: 0, outPoint: 1 })
      for (const [layout, splitRatio, seam] of [
        ['camera-top-game-bottom', undefined, 70],
        ['game-top-camera-bottom', undefined, 122],
        ['camera-top-game-bottom', 0.66, 126]
      ] as const) {
        const [command] = planReframeVertical(doc, {
          layout, splitRatio, width: 108, height: 192, cameraCrop: { x: 0, y: 0, width: 0.5, height: 1 },
          gameCrop: { x: 0.5, y: 0, width: 0.5, height: 1 }
        }).commands
        if (command.op !== 'replaceDoc') throw new Error('Expected replaceDoc')
        const out = join(dir, layout + seam + '.mp4')
        await runExport(command.doc, out, undefined, undefined, { encoder: 'software', crf: 0, fps })
        const pixels = execFileSync(ffmpeg!, ['-v', 'error', '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'])
        expect(pixels).toHaveLength(108 * 192)
        const cameraTop = layout === 'camera-top-game-bottom'
        for (let y = 0; y < 192; y++) {
          const row = pixels.subarray(y * 108, (y + 1) * 108)
          const expected = (cameraTop ? y < seam : y >= seam) ? 255 : 85
          expect(row.every(v => Math.abs(v - expected) < 5), layout + ' row ' + y).toBe(true)
        }
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 30000)

  it('rejects uniform subjects and undersized boxes', () => {
    const frame = { pixels: new Uint8Array(width * height * 3), width, height, t: 0 }
    expect(() => new SubjectTracker(frame, bounds)).toThrow(/contraste/)
    expect(() => new SubjectTracker(frame, { ...bounds, width: 0.01 })).toThrow(/8 píxeles/)
  })

  it('detects the subject in an MP4 and keeps the moving title centered in the exported video', async () => {
    const dir = mkdtempSync(join(tmpdir(), 've-moving-title-'))
    try {
      const doc = fixture(join(dir, 'target.mp4'))
      const result = await analyzeMotion(doc, null, { clipId: 'label', bounds }, { signal: new AbortController().signal, samples: true })
      expect(result.lostAt).toBeUndefined()
      expect(result.samples?.length).toBeGreaterThan(5)
      expect(result.points.length).toBe(25)
      for (const point of result.points) {
        expect(Math.abs((point.x + point.width / 2) * width - 46 - 96 * point.t)).toBeLessThan(3)
        expect(Math.abs((point.y + point.height / 2) * height - 95 - 24 * point.t)).toBeLessThan(3)
      }
      const patch = trackingPatch({ kind: 'text', clip: title }, doc.canvas, result.points, 'above')
      const tracked = updateClip(doc, title.id, patch)
      const out = join(dir, 'tracked.mp4')
      await runExport(tracked, out, undefined, undefined, { encoder: 'software', crf: 0, fps })
      const pixels = execFileSync(ffmpeg!, ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], { maxBuffer: 4 << 20 })
      expect(pixels.length).toBe(width * height * fps * 2)
      for (let i = 0; i < 2 * fps; i++) {
        const pose = textLayerPose({ ...title, ...patch } as TextClip, i / fps, doc.canvas)
        const xs: number[] = [], ys: number[] = []
        for (let y = 0; y < Math.floor(76 + i - 3); y++) {
          for (let x = 0; x < width; x++) {
            if (pixels[(i * height + y) * width + x] > 150) {
              xs.push(x)
              ys.push(y)
            }
          }
        }
        expect(xs.length, 'visible glyph frame ' + i).toBeGreaterThan(15)
        expect(Math.abs((Math.max(...xs) + Math.min(...xs)) / 2 - pose.px), 'x frame ' + i).toBeLessThan(3)
        expect(Math.abs((Math.max(...ys) + Math.min(...ys)) / 2 - pose.py), 'y frame ' + i).toBeLessThan(4)
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 60000)

  it('stops at the first missing frame, supports a later starting point, and cancels with no partial path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 've-lost-target-'))
    try {
      const doc = fixture(join(dir, 'target.mp4'), true)
      const request = { clipId: title.id, at: 0.5, bounds: { ...bounds, x: 72 / width, y: 88 / height } }
      const result = await analyzeMotion(doc, null, request, { signal: new AbortController().signal })
      expect(result.samples).toBeUndefined()
      expect(result.points[0].t).toBe(0.5)
      expect(result.points.at(-1)?.t).toBeLessThan(1)
      expect(result.lostAt).toBe(1)
      const controller = new AbortController()
      await expect(analyzeMotion(doc, null, request, { signal: controller.signal, onProgress: () => controller.abort() }))
        .rejects.toThrow(/abort/i)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 30000)
})
