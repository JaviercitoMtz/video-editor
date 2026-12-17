import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { expect, it } from 'vitest'
import { createProject } from '@shared/document/ops'
import { projectDocumentIssue } from '@shared/document/validation'
import type { EffectClip, ProjectDocument } from '@shared/types/document'
import { runExport } from './runner'

function project(color: string, clips: EffectClip[]): ProjectDocument {
  const doc = createProject({ name: 'FX', width: 480, height: 270, fps: 30 })
  doc.assets = [{ id: 'base', name: 'Solid', type: 'color', color, duration: 0 }]
  doc.tracks = [
    { id: 'video', kind: 'video', clips: [{ id: 'solid', assetId: 'base', start: 0, inPoint: 0, outPoint: 2 }] },
    { id: 'fx', kind: 'effect', clips },
    { id: 'hidden', kind: 'effect', hidden: true, clips: [
      { id: 'skip', start: 0, end: 2, effect: { type: 'invert', intensity: 1 } }
    ] }
  ]
  return doc
}

async function pixels(doc: ProjectDocument) {
  expect(projectDocumentIssue(doc)).toBeUndefined()
  const dir = mkdtempSync(join(tmpdir(), 'timeline-effects-'))
  try {
    const path = join(dir, 'out.mp4')
    await runExport(doc, path, undefined, undefined, { encoder: 'software', crf: 0 })
    const rgb = execFileSync(ffmpeg!, ['-v', 'error', '-i', path, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      { maxBuffer: 24_000_000 })
    expect(rgb.length).toBe(60 * 480 * 270 * 3)
    return (frame: number, x = 240, y = 135) => {
      const offset = ((frame * 270 + y) * 480 + x) * 3
      return [...rgb.subarray(offset, offset + 3)]
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function closeRGB(actual: number[], expected: number[], tolerance = 5) {
  const error = Math.max(...actual.map((value, i) => Math.abs(value - expected[i])))
  expect(error, `RGB ${actual} vs ${expected}`).toBeLessThanOrEqual(tolerance)
}

it('exports the preview flash gain and decay on RGB 80, including frame 30 and the exclusive end', async () => {
  const rgb = await pixels(project('#505050', [
    { id: 'flash', start: 0.5, end: 1.5, effect: { type: 'flash', intensity: 0.8 } }
  ]))
  for (let frame = 0; frame < 60; frame++) {
    const gain = frame < 15 ? 1 : 1 + 0.8 * Math.max(0, 1 - (frame - 15) / 9)
    closeRGB(rgb(frame), Array(3).fill(80 * gain), 2)
  }
}, 30000)

it('exports native color filters with continuous keyframes and adjacent fractional-frame boundaries', async () => {
  const types = ['grayscale', 'sepia', 'invert'] as const
  const rgb = await pixels(project('#b45028', types.map((type, index) => ({
    id: type, start: (2 + 18 * index) / 30, end: (20 + 18 * index) / 30,
    effect: { type, intensityKeyframes: [{ t: 0, value: 0 }, { t: 0.4, value: 1 }] }
  }))))
  const base = [180, 80, 40]
  const targets = [[98, 98, 98], [140, 124, 97], [75, 175, 215]]
  for (let frame = 0; frame < 60; frame++) {
    const target = targets[Math.floor((frame - 2) / 18)] ?? base
    const amount = Math.min(1, ((frame - 2) % 18) / 12)
    closeRGB(rgb(frame), base.map((value, i) => value + (target[i] - value) * amount))
  }
}, 30000)

it('composes overlapping effects in start order and burns the title after them', async () => {
  const doc = project('#505050', [
    { id: 'negative', start: 0.5, end: 1, effect: { type: 'invert', intensity: 1 } },
    { id: 'sepia', start: 0, end: 1, effect: { type: 'sepia', intensity: 1 } }
  ])
  doc.tracks.push({ id: 'title', kind: 'text', clips: [
    { id: 'text', text: 'I', source: 'manual', start: 0, end: 2, style: {
      fontFamily: 'Montserrat', fontWeight: 900, fontSize: 120, color: '#ff0000',
      x: 0.5, y: 0.5, align: 'center', italic: false
    } }
  ] })
  const rgb = await pixels(doc)
  closeRGB(rgb(14, 10), [108, 96, 75])
  closeRGB(rgb(15, 10), [147, 159, 180])
  closeRGB(rgb(30, 10), [80, 80, 80])
  closeRGB(rgb(15), [255, 0, 0])
}, 30000)

it('stops motion on its exclusive last frame and skips a zero-intensity glitch', async () => {
  const rgb = await pixels(project('#ffffff', [
    { id: 'shake', start: 0.5, end: 1.5, effect: { type: 'shake', freq: 0, intensity: 1 } },
    { id: 'off', start: 0, end: 2, effect: { type: 'glitch', intensity: 0 } }
  ]))
  for (const frame of [14, 45, 46]) closeRGB(rgb(frame, 0, 0), [255, 255, 255])
  for (const frame of [15, 44]) closeRGB(rgb(frame, 0, 0), [0, 0, 0])
}, 30000)

it('keeps a seven-second fade-out at 210 frames with no extra frame after the fade', async () => {
  const doc = project('#ffffff', [
    { id: 'fade', start: 6, end: 7, effect: { type: 'program-fade', intensity: 1 } }
  ])
  doc.tracks.find(t => t.kind === 'video')!.clips[0].outPoint = 7
  const dir = mkdtempSync(join(tmpdir(), 'timeline-fade-'))
  try {
    const path = join(dir, 'out.mp4')
    await runExport(doc, path, undefined, undefined, { encoder: 'software', crf: 0 })
    const frames = execFileSync(ffmpeg!, [
      '-v', 'error', '-i', path, '-vf', 'scale=1:1', '-fps_mode', 'passthrough',
      '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'
    ])
    expect(frames.length).toBe(210)
    expect(frames[180]).toBeGreaterThan(250)
    expect(frames[195]).toBeCloseTo(128, -1)
    expect(frames[209]).toBeLessThan(12)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)

it('animates RGB separation and blur at a sharp edge, returning to neutral at zero', async () => {
  const intensityKeyframes = [{ t: 0, value: 0 }, { t: 0.5, value: 1 }, { t: 0.8, value: 0 }]
  const doc = project('#ffffff', [
    { id: 'split', start: 0, end: 1, effect: { type: 'glitch', intensityKeyframes } },
    { id: 'blur', start: 1, end: 2, effect: { type: 'blur', intensityKeyframes } }
  ])
  const video = doc.tracks.find(track => track.kind === 'video')!
  video.clips[0].transform = { x: 240, y: 0, scale: 1, rotation: 0 }
  const rgb = await pixels(doc)
  for (const frame of [0, 24, 30, 54]) {
    closeRGB(rgb(frame, 239), [0, 0, 0])
    closeRGB(rgb(frame, 240), [255, 255, 255])
  }
  closeRGB(rgb(15, 239), [255, 0, 0])
  expect(rgb(45, 239)[0]).toBeGreaterThan(90)
  expect(rgb(45, 240)[0]).toBeLessThan(165)
}, 30000)
