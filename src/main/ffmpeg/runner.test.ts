import { afterAll, beforeAll, describe, it, expect } from 'vitest'
import { copyFileSync, mkdirSync, symlinkSync, existsSync, writeFileSync, readFileSync, readdirSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { runExport } from './runner'
import { probe } from '../services/media'
import { verifyRenderedMedia } from '../services/render-verification'
import { createProject, addAsset, addClipToTrack, addTrack, updateClip } from '@shared/document/ops'

const fixture = resolve(__dirname, '../../../tests/fixtures/sample.mp4')
const imageFixture = resolve(__dirname, '../../../tests/fixtures/sample.png')

describe('export runner (integration)', () => {
  let suiteDir: string
  beforeAll(() => { suiteDir = mkdtempSync(join(tmpdir(), 'export-runner-suite-')) })
  afterAll(() => { if (suiteDir) rmSync(suiteDir, { recursive: true, force: true }) })

  it('preserves original and proxy bytes through direct and aliased export destinations', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'media-collision-'))
    try {
      const mediaDir = join(dir, 'media')
      mkdirSync(mediaDir)
      symlinkSync(mediaDir, join(dir, 'alias'), 'junction')
      const source = join(mediaDir, 'source.mp4')
      const proxy = join(mediaDir, 'proxy.mp4')
      copyFileSync(fixture, source)
      copyFileSync(fixture, proxy)
      const asset = { ...await probe(source), proxyPath: proxy }
      const doc = addAsset(createProject({ name: 'protect', width: 160, height: 120 }), asset)
      const cut = addClipToTrack(doc, doc.tracks[0].id, { id: 'cut', assetId: asset.id, start: 0, inPoint: 0, outPoint: 0.5 })
      const before = readFileSync(fixture)
      for (const destination of [source, proxy, join(dir, 'alias', 'source.mp4')]) {
        await expect(runExport(cut, destination)).rejects.toThrow(/overwrite a source media file/)
        expect(readFileSync(destination).equals(before)).toBe(true)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports the encoder diagnostic when a present source is unreadable by FFmpeg', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'invalid-media-'))
    try {
      const path = join(dir, 'corrupt.mp4')
      writeFileSync(path, 'invalid video')
      const asset = { ...await probe(fixture), path }
      const doc = addAsset(createProject({ name: 'bad input', width: 160, height: 120 }), asset)
      const cut = addClipToTrack(doc, doc.tracks[0].id, { id: 'cut', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1 })
      await expect(runExport(cut, join(dir, 'out.mp4'), undefined, undefined, { encoder: 'software' }))
        .rejects.toThrow(/ffmpeg exited with code[\s\S]*Invalid data/i)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('reports a missing source instead of an ffmpeg failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'missing-export-'))
    try {
      const path = join(dir, 'missing source.mp4')
      const asset = { ...await probe(fixture), path }
      const doc = addAsset(createProject({ name: 'missing', width: 160, height: 120, fps: 30 }), asset)
      const video = doc.tracks.find(t => t.kind === 'video')!
      await expect(runExport(addClipToTrack(doc, video.id, {
        id: 'missing', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1
      }), join(dir, 'out.mp4'))).rejects.toThrow(`Media file not found: ${path}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([180, 1000])('exports %i cuts with audio, an overlay and subtitles', async (count) => {
    const dir = mkdtempSync(join(tmpdir(), 'many-cuts-export-'))
    try {
      const video = await probe(fixture)
      const image = await probe(imageFixture)
      expect(video.hasAudio).toBe(true)
      const doc = createProject({ name: 'cuts', width: 160, height: 120, fps: 30 })
      doc.assets = [video, image]
      doc.tracks = [
        { id: 'base', kind: 'video', clips: Array.from({ length: count }, (_, index) => ({
          id: `cut-${index}`, assetId: video.id, start: index / 10, inPoint: 0, outPoint: 0.1
        })) },
        { id: 'overlay', kind: 'video', clips: [{ id: 'image', assetId: image.id, start: 0.2, inPoint: 0, outPoint: 1, opacity: 0.7 }] },
        { id: 'titles', kind: 'text', clips: [{
          id: 'subtitle', start: 0.2, end: 1.2, text: 'Muchos cortes', source: 'manual',
          style: { fontFamily: 'Arial', fontSize: 18, color: '#FFFFFF', bold: false, italic: false, x: 0.5, y: 0.85, align: 'center' }
        }] }
      ]
      const out = join(dir, 'cuts.mp4')
      await runExport(doc, out, undefined, undefined, { encoder: 'software', encodePreset: 'ultrafast' })
      const result = await probe(out)
      expect(result.hasAudio).toBe(true)
      expect(Math.abs(result.duration - count / 10)).toBeLessThanOrEqual(1 / 30 + 0.001)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120000)

  it('rejects unsafe export settings before starting ffmpeg', async () => {
    const doc = createProject({ name: 'invalid-settings', width: 320, height: 240, fps: 30 })
    await expect(
      runExport(doc, join(suiteDir, `invalid_${Date.now()}.mp4`), undefined, undefined, {
        encodePreset: 'medium,anull'
      })
    ).rejects.toThrow('Invalid export encoder preset')
    await expect(
      runExport(doc, join(suiteDir, `invalid_limiter_${Date.now()}.mp4`), undefined, undefined, {
        masterLimiter: { ceilingDb: 1 }
      })
    ).rejects.toThrow('Invalid export master limiter ceiling')
    for (const programLoudness of [{ targetI: -31 }, { targetTp: 1 }, { targetLra: NaN }, 'yes' as unknown as boolean]) {
      await expect(runExport(doc, join(suiteDir, 'invalid.mp4'), undefined, undefined, { programLoudness }))
        .rejects.toThrow('Invalid export')
    }
  })

  it('levels a quiet, varying mix to -14 LUFS after measuring the whole program', async () => {
    const asset = await probe(fixture)
    const doc = createProject({ name: 'levels', width: 160, height: 120, fps: 30 })
    doc.assets = [asset]
    doc.tracks = [
      { id: 'video', kind: 'video', clips: [0.04, 0.12, 0.06, 0.08].map((volume, i) => ({
        id: 'clip' + i, assetId: asset.id, start: i, inPoint: 0, outPoint: 1, volume
      })) },
      { id: 'mix', kind: 'audio', clips: [
        { id: 'overlay', assetId: asset.id, start: 2, inPoint: 0, outPoint: 1, muted: false, volume: 0.04, fadeIn: 0.5 }
      ] }
    ]
    const out = join(suiteDir, 'levels.mp4')
    const details: string[] = []
    await runExport(doc, out, (_, update) => {
      if (update?.stage === 'preparing') details.push(update.detail)
    }, undefined, { encoder: 'software', masterLimiter: true, programLoudness: { targetI: -14 } })
    expect(details).toContain('Midiendo sonoridad del programa…')
    const report = await verifyRenderedMedia(out)
    expect(report.valid).toBe(true)
    expect(Math.abs(report.integratedLufs! + 14)).toBeLessThan(0.6)
    expect(report.truePeakDbtp).toBeLessThan(0)
    expect(report.duration).toBeCloseTo(4, 1)
  }, 30_000)

  it('exports digital silence without passing nonfinite measurements to FFmpeg', async () => {
    const asset = await probe(fixture)
    const doc = createProject({ name: 'silence', width: 160, height: 120 })
    doc.assets = [asset]
    doc.tracks = [{ id: 'silent', kind: 'audio', clips: [
      { id: 'zero', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1, muted: false, volume: 0 }
    ] }]
    const out = join(suiteDir, 'silence.mp4')
    await runExport(doc, out, undefined, undefined, { encoder: 'software', programLoudness: true })
    const report = await verifyRenderedMedia(out)
    expect(report.valid).toBe(true)
    expect(report.streams.audio).toBe(1)
    expect(report.integratedLufs).toBeUndefined()
    expect(report.truePeakDbtp).toBeUndefined()
  }, 30_000)

  it('preserves a three-second MP4 when the requested range is outside the montage', async () => {
    const doc = createProject({ name: 'range', width: 160, height: 120, fps: 30 })
    doc.assets = [{ id: 'solid', type: 'color', color: '#4488cc', duration: 0 }]
    doc.tracks = [{ kind: 'video', id: 'v', clips: [
      { id: 'clip', assetId: 'solid', start: 0, inPoint: 0, outPoint: 3 }
    ] }]
    const out = join(suiteDir, 'range.mp4')
    const settings = { encoder: 'software' } as const
    await runExport(doc, out, undefined, undefined, settings)
    expect(await probe(out)).toMatchObject({ type: 'video', duration: 3 })
    const original = readFileSync(out)
    for (const start of [4, 3]) {
      const stages: string[] = []
      await expect(runExport(doc, out, (_, update) => stages.push(update!.stage), undefined, settings, { start, end: 5 }))
        .rejects.toMatchObject({ issue: { field: 'export.range' } })
      expect(stages).toEqual([])
      const preserved = readFileSync(out)
      expect(preserved).toHaveLength(original.length)
      expect(preserved.equals(original)).toBe(true)
    }
    // A positive overlap can still have no video frame. FFmpeg exits 0.
    await expect(runExport(doc, out, undefined, undefined, settings, { start: 2.99999, end: 3 }))
      .rejects.toThrow(/no video/i)
    expect(readFileSync(out).equals(original)).toBe(true)
    expect(readdirSync(suiteDir).filter(file => file.endsWith('.partial.mp4'))).toEqual([])
    await runExport(doc, out, undefined, undefined, settings, { start: 2, end: 5 })
    expect((await probe(out)).duration).toBeCloseTo(1, 1)
  }, 30_000)

  it('preserves an existing output when cancelled during real encoding', async () => {
    const asset = await probe(imageFixture)
    let doc = createProject({ name: 'cancel', width: 1280, height: 720, fps: 30 })
    doc = addAsset(doc, asset)
    doc = addClipToTrack(doc, doc.tracks.find(t => t.kind === 'video')!.id, { id: 'still', assetId: asset.id, start: 0, inPoint: 0, outPoint: 30 })
    const out = join(suiteDir, `cancel_preserves_${Date.now()}.mp4`)
    const original = Buffer.from('previous completed export')
    writeFileSync(out, original)
    const controller = new AbortController()
    let encoded = false
    await expect(runExport(doc, out, (_fraction, update) => {
      if (update?.stage === 'encoding') { encoded = true; controller.abort() }
    }, controller.signal, { encoder: 'software' })).rejects.toThrow('Export canceled')
    expect(encoded).toBe(true)
    expect(readFileSync(out)).toEqual(original)
    rmSync(out)
  }, 60000)

  it('renders a trimmed clip to a real mp4', async () => {
    const asset = await probe(fixture)
    let doc = createProject({ name: 't', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c1', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1
    })

    const out = join(suiteDir, `vexport_test_${Date.now()}.mp4`)
    let lastProgress = 0
    const stages: string[] = []
    const fractions: number[] = []
    await runExport(doc, out, (p, update) => {
      lastProgress = p
      fractions.push(p)
      if (update) stages.push(update.stage)
    })

    expect(existsSync(out)).toBe(true)
    const result = await probe(out)
    expect(result.duration).toBeGreaterThan(0.5)
    expect(lastProgress).toBe(1)
    expect(stages[0]).toBe('preparing')
    expect(stages).toContain('encoding')
    expect(stages.slice(-2)).toEqual(['finalizing', 'completed'])
    expect(fractions.every((value, index) => index === 0 || value >= fractions[index - 1])).toBe(true)
  }, 60000)

  it('renders a still image clip into a real mp4 of the clip duration', async () => {
    const asset = await probe(imageFixture)
    expect(asset.type).toBe('image')
    let doc = createProject({ name: 'img', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c1', assetId: asset.id, start: 0, inPoint: 0, outPoint: 2
    })

    const out = join(suiteDir, `vexport_img_${Date.now()}.mp4`)
    await runExport(doc, out)

    expect(existsSync(out)).toBe(true)
    const result = await probe(out)
    // The single still must be stretched to the full 2s clip, not one frame.
    expect(result.duration).toBeGreaterThan(1.5)
  }, 60000)

  it('renders successfully with the opt-in master limiter', async () => {
    const asset = await probe(fixture)
    let doc = createProject({ name: 'limited', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((track) => track.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'limited-clip', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1, volume: 2
    })

    const out = join(suiteDir, `vexport_limited_${Date.now()}.mp4`)
    await runExport(doc, out, undefined, undefined, {
      masterLimiter: { ceilingDb: -1, releaseMs: 80 }
    })

    expect(existsSync(out)).toBe(true)
    expect((await probe(out)).duration).toBeGreaterThan(0.7)
  }, 60000)

  it('renders gapped clips with black filler at the preview duration', async () => {
    const asset = await probe(fixture)
    let doc = createProject({ name: 'gap', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1 })
    doc = addClipToTrack(doc, vt.id, { id: 'c2', assetId: asset.id, start: 2, inPoint: 0, outPoint: 1 })

    const out = join(suiteDir, `vexport_gap_${Date.now()}.mp4`)
    await runExport(doc, out)

    expect(existsSync(out)).toBe(true)
    // 1s clip + 1s gap + 1s clip = 3s program
    expect((await probe(out)).duration).toBeGreaterThan(2.7)
  }, 60000)

  it('renders a second video track as a timed overlay (image PiP)', async () => {
    const video = await probe(fixture)
    const image = await probe(imageFixture)
    let doc = createProject({ name: 'ov', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, video)
    doc = addAsset(doc, image)
    doc = addTrack(doc, 'video')
    const [v1, v2] = doc.tracks.filter((t) => t.kind === 'video')
    doc = addClipToTrack(doc, v1.id, { id: 'c1', assetId: video.id, start: 0, inPoint: 0, outPoint: 2 })
    // Scaled, offset and rotated — exercises the full transform chain in ffmpeg.
    doc = addClipToTrack(doc, v2.id, {
      id: 'o1',
      assetId: image.id,
      start: 0.5,
      inPoint: 0,
      outPoint: 1,
      transform: { x: 40, y: -20, scale: 0.4, rotation: 15 }
    })

    const out = join(suiteDir, `vexport_ov_${Date.now()}.mp4`)
    await runExport(doc, out)

    expect(existsSync(out)).toBe(true)
    expect((await probe(out)).duration).toBeGreaterThan(1.5)
  }, 60000)

  it('renders keyframed motion (position+scale+rotation+opacity) for real', async () => {
    const video = await probe(fixture)
    const image = await probe(imageFixture)
    let doc = createProject({ name: 'kf', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, video)
    doc = addAsset(doc, image)
    doc = addTrack(doc, 'video')
    const [v1, v2] = doc.tracks.filter((t) => t.kind === 'video')
    // Keyframed BASE clip (segment-local time) …
    doc = addClipToTrack(doc, v1.id, {
      id: 'c1',
      assetId: video.id,
      start: 0,
      inPoint: 0,
      outPoint: 2,
      keyframes: [
        { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
        { t: 2, x: 40, y: -20, scale: 0.5, rotation: 45, opacity: 0.3 }
      ]
    })
    // … and a keyframed OVERLAY clip (absolute time).
    doc = addClipToTrack(doc, v2.id, {
      id: 'o1',
      assetId: image.id,
      start: 0.5,
      inPoint: 0,
      outPoint: 1,
      keyframes: [
        { t: 0, x: -60, y: 0, scale: 0.3, rotation: 0, opacity: 0 },
        { t: 1, x: 60, y: 0, scale: 0.6, rotation: 180, opacity: 1 }
      ]
    })

    const out = join(suiteDir, `vexport_kf_${Date.now()}.mp4`)
    await runExport(doc, out)

    expect(existsSync(out)).toBe(true)
    expect((await probe(out)).duration).toBeGreaterThan(1.5)
  }, 60000)

  it('renders procedural effects (shake base + zoom-in overlay) for real', async () => {
    const video = await probe(fixture)
    const image = await probe(imageFixture)
    let doc = createProject({ name: 'fx', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, video)
    doc = addAsset(doc, image)
    doc = addTrack(doc, 'video')
    const [v1, v2] = doc.tracks.filter((t) => t.kind === 'video')
    // Shake on the base clip: sin/cos in the overlay position expressions.
    doc = addClipToTrack(doc, v1.id, {
      id: 'c1', assetId: video.id, start: 0, inPoint: 0, outPoint: 2,
      effect: { type: 'shake' }
    })
    // Zoom-in on an overlay: pow/clip in a per-frame scale expression,
    // composed with a static transform.
    doc = addClipToTrack(doc, v2.id, {
      id: 'o1', assetId: image.id, start: 0.5, inPoint: 0, outPoint: 1,
      transform: { x: 40, y: 0, scale: 0.4, rotation: 0 },
      effect: { type: 'zoom-in' }
    })

    const out = join(suiteDir, `vexport_fx_${Date.now()}.mp4`)
    await runExport(doc, out)

    expect(existsSync(out)).toBe(true)
    expect((await probe(out)).duration).toBeGreaterThan(1.5)
  }, 60000)

  it('renders timeline effects (glitch/blur/flash/shake windows) for real', async () => {
    const asset = await probe(fixture)
    let doc = createProject({ name: 'tfx', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: asset.id, start: 0, inPoint: 0, outPoint: 2 })
    doc = addTrack(doc, 'effect')
    const fx = doc.tracks.find((t) => t.kind === 'effect')!
    // Overlapping windows of every pixel effect + a motion program wrapper.
    doc = addClipToTrack(doc, fx.id, { id: 'f1', start: 0, end: 0.5, effect: { type: 'flash' } })
    doc = addClipToTrack(doc, fx.id, { id: 'f2', start: 0.3, end: 1, effect: { type: 'glitch' } })
    doc = addClipToTrack(doc, fx.id, { id: 'f3', start: 0.8, end: 1.5, effect: { type: 'blur' } })
    doc = addClipToTrack(doc, fx.id, { id: 'f4', start: 1, end: 2, effect: { type: 'shake' } })

    const out = join(suiteDir, `vexport_tfx_${Date.now()}.mp4`)
    await runExport(doc, out)

    expect(existsSync(out)).toBe(true)
    expect((await probe(out)).duration).toBeGreaterThan(1.5)
  }, 60000)

  it('renders professional color, stabilization and audio processing for real', async () => {
    const asset = await probe(fixture)
    let doc = createProject({ name: 'grade-audio', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((track) => track.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'v1', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1 })
    const lut = join(suiteDir, `identity_${Date.now()}.cube`)
    writeFileSync(lut, 'TITLE "Identity"\nLUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n')
    doc = updateClip(doc, 'v1', {
      adjust: { exposure: 0.2, temperature: 0.1, vibrance: 0.1, curves: { shadows: 0.05, midtones: 0, highlights: 0.05 }, lutPath: lut },
      stabilization: { enabled: true, strength: 0.2, smoothing: 0.5 },
      volumeKeyframes: [{ t: 0, value: 0.4 }, { t: 1, value: 0.8 }],
      audio: { pan: 0.1, noiseReduction: 0.15, equalizer: { low: 1, mid: 0, high: 1 }, compressor: { enabled: true, thresholdDb: -18, ratio: 3, attackMs: 20, releaseMs: 200, makeupDb: 1 } }
    })
    const out = join(suiteDir, `vexport_grade_audio_${Date.now()}.mp4`)
    try {
      await runExport(doc, out)
      expect(existsSync(out)).toBe(true)
      expect((await probe(out)).duration).toBeGreaterThan(0.7)
    } finally {
      rmSync(lut, { force: true })
    }
  }, 60000)

  it('renders a cross-dissolve between adjacent clips', async () => {
    const asset = await probe(fixture)
    let doc = createProject({ name: 'xf', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1 })
    doc = addClipToTrack(doc, vt.id, {
      id: 'c2',
      assetId: asset.id,
      start: 1,
      inPoint: 1, // 1s of handle before the in point
      outPoint: 2,
      transitionIn: { type: 'dissolve', duration: 0.5 }
    })

    const out = join(suiteDir, `vexport_xf_${Date.now()}.mp4`)
    await runExport(doc, out)

    expect(existsSync(out)).toBe(true)
    expect((await probe(out)).duration).toBeGreaterThan(1.7) // dissolve must not shorten the program
  }, 60000)

  it('burns styled + animated subtitles without libass rejecting the ASS', async () => {
    const asset = await probe(fixture)
    let doc = createProject({ name: 'subs', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'v1', assetId: asset.id, start: 0, inPoint: 0, outPoint: 2 })
    const tt = doc.tracks.find((t) => t.kind === 'text')!
    // Bebas Neue exercises the bundled-font path (libass loading it from the
    // staged fontsdir); it gracefully falls back if prepare-fonts hasn't run.
    const baseStyle = {
      fontFamily: 'Bebas Neue', fontSize: 40, color: '#FFFFFF',
      bold: true, italic: false, x: 0.5, y: 0.8, align: 'center' as const
    }
    // One outlined + animated line, one opaque-box line — exercises both
    // BorderStyle paths and the \move/\fad/\t override generation.
    doc = addClipToTrack(doc, tt.id, {
      id: 't1', start: 0, end: 1.5, text: 'Outlined {pop}', source: 'manual',
      animIn: 'pop', animOut: 'fade', animInDuration: 0.3, animOutDuration: 0.3,
      style: { ...baseStyle, outlineColor: '#000000', outlineWidth: 4, shadowColor: '#000000', shadowBlur: 3 }
    })
    doc = addClipToTrack(doc, tt.id, {
      id: 't2', start: 0.5, end: 2, text: 'Box line', source: 'manual',
      animIn: 'slide-up', animInDuration: 0.4,
      style: { ...baseStyle, y: 0.5, background: '#FFEC3D', color: '#000000' }
    })

    const out = join(suiteDir, `vexport_subs_${Date.now()}.mp4`)
    await runExport(doc, out)

    expect(existsSync(out)).toBe(true)
    expect((await probe(out)).duration).toBeGreaterThan(1.5)
  }, 60000)

  it('rejects with a cancel error when the abort signal is already aborted', async () => {
    const asset = await probe(fixture)
    let doc = createProject({ name: 'c', width: 320, height: 240, fps: 30 })
    doc = addAsset(doc, asset)
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'v1', assetId: asset.id, start: 0, inPoint: 0, outPoint: 1 })

    const ac = new AbortController()
    ac.abort()
    const out = join(suiteDir, `vexport_cancel_${Date.now()}.mp4`)
    await expect(runExport(doc, out, undefined, ac.signal)).rejects.toThrow(/cancel/i)
  })
})
