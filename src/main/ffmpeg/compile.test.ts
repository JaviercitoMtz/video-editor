import { describe, it, expect } from 'vitest'
import { compileExport } from './compile'
import { SOURCE_AUDIO_CLOCK } from './audio-clock'
import {
  createProject,
  addAsset,
  addClipToTrack,
  addTrack,
  updateTrackState,
  updateClip
} from '@shared/document/ops'
import type { ProjectDocument, VideoClip } from '@shared/types/document'

function getFilterComplex(args: string[]): string {
  return args[args.indexOf('-filter_complex') + 1]
}

function docWithVideo(n = 1): ProjectDocument {
  let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
  doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
  const vt = doc.tracks.find((t) => t.kind === 'video')!
  for (let i = 0; i < n; i++) {
    doc = addClipToTrack(doc, vt.id, { id: `c${i}`, assetId: 'a1', start: i * 2, inPoint: 0, outPoint: 2 })
  }
  return doc
}

describe('export compiler', () => {
  it('rejects a zero-scale transform with the clip id', () => {
    const doc = updateClip(docWithVideo(), 'c0', { transform: { x: 0, y: 0, scale: 0, rotation: 0 } })
    expect(() => compileExport(doc, { outPath: 'o.mp4' })).toThrow('Invalid transform scale for clip c0')
  })

  it('throws when there are no video clips', () => {
    const doc = createProject({ name: 't', width: 100, height: 100, fps: 30 })
    expect(() => compileExport(doc, { outPath: 'o.mp4' })).toThrow()
  })

  it('seeks long sources directly and rebases video/audio trims without mutating the document', () => {
    let doc = docWithVideo(1)
    doc = updateClip(doc, 'c0', { inPoint: 578.25, outPoint: 579.25 })
    const original = JSON.stringify(doc)
    const args = compileExport(doc, { outPath: 'out.mp4' })
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 2)).toEqual(['-ss', '578'])
    const filters = getFilterComplex(args)
    expect(filters).toContain('trim=start=0.25:end=1.25')
    expect(filters).toContain('atrim=start=0.25:end=1.25')
    expect(JSON.stringify(doc)).toBe(original)
  })

  it('deduplicates a repeated source while preserving independent video/audio mappings', () => {
    const args = compileExport(docWithVideo(2), { outPath: 'out.mp4' })
    const fc = getFilterComplex(args)
    expect(args.filter((a) => a === '-i')).toHaveLength(1)
    expect(fc).toContain('[0:v]split=2[src0v0][src0v1]')
    expect(fc).toContain(`[0:a]${SOURCE_AUDIO_CLOCK},asplit=2[src0a0][src0a1]`)
    expect(fc).toContain('[src0v0]trim=start=0:end=2')
    expect(fc).toContain('[src0v1]trim=start=0:end=2')
    expect(fc).toContain('[src0a0]atrim=start=0:end=2')
    expect(fc).toContain('[src0a1]atrim=start=0:end=2')
    expect(fc).toContain('concat=n=2:v=1:a=0')
    expect(fc).toContain('concat=n=2:v=0:a=1')
    expect((fc.match(/\]trim=start=/g) ?? []).length).toBe(2)
    expect(args).toContain('libx264')
    expect(args[args.length - 1]).toBe('out.mp4')
  })

  it('honors hidden visual tracks and muted video-track audio', () => {
    let doc = docWithVideo(1)
    const base = doc.tracks.find((track) => track.kind === 'video')!
    doc = updateTrackState(doc, base.id, { muted: true })
    let fc = getFilterComplex(compileExport(doc, { outPath: 'out.mp4' }))
    expect(fc).not.toContain('[0:a]')

    doc = addTrack(doc, 'video')
    const overlay = doc.tracks.filter((track) => track.kind === 'video')[1]
    doc = addClipToTrack(doc, overlay.id, {
      id: 'overlay', assetId: 'a1', start: 0, inPoint: 0, outPoint: 2
    })
    doc = updateTrackState(doc, overlay.id, { hidden: true })
    const args = compileExport(doc, { outPath: 'out.mp4' })
    fc = getFilterComplex(args)
    expect(args.filter((arg) => arg === '-i')).toHaveLength(1)
    expect(fc).not.toContain('overlay=x=')
  })

  it('uses concat=n=1 for a single clip', () => {
    const fc = getFilterComplex(compileExport(docWithVideo(1), { outPath: 'o.mp4' }))
    expect(fc).toContain('concat=n=1:v=1:a=0')
  })

  it('burns subtitles when an ass file is provided', () => {
    const fc = getFilterComplex(compileExport(docWithVideo(1), { outPath: 'o.mp4', assFileName: 'subs.ass' }))
    expect(fc).toContain('ass=subs.ass')
    expect(fc).not.toContain('fontsdir')
  })

  it('points libass at a fonts dir when one is provided', () => {
    const fc = getFilterComplex(
      compileExport(docWithVideo(1), { outPath: 'o.mp4', assFileName: 'subs.ass', fontsDir: 'fonts' })
    )
    expect(fc).toContain('ass=subs.ass:fontsdir=fonts')
  })

  it('fills gaps between video clips with black + silence', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c0', assetId: 'a1', start: 0, inPoint: 0, outPoint: 2 })
    doc = addClipToTrack(doc, vt.id, { id: 'c1', assetId: 'a1', start: 5, inPoint: 0, outPoint: 2 })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('color=c=black:s=1080x1920:r=30,trim=end_frame=90') // 3s gap [2,5)
    expect(fc).toContain('concat=n=3:v=1:a=0') // clip, filler, clip
  })

  it('fills a leading gap when the first clip starts late', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c0', assetId: 'a1', start: 1.5, inPoint: 0, outPoint: 2 })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('color=c=black:s=1080x1920:r=30,trim=end_frame=45')
    expect(fc).toContain('concat=n=2:v=1:a=0')
  })

  it('extends with black past the last clip when text outlives the video', () => {
    let doc = docWithVideo(1) // video ends at 2
    const tt = doc.tracks.find((t) => t.kind === 'text')!
    doc = addClipToTrack(doc, tt.id, {
      id: 't0',
      start: 0,
      end: 6,
      text: 'outro',
      style: {
        fontFamily: 'Arial',
        fontSize: 48,
        color: '#ffffff',
        bold: false,
        italic: false,
        x: 0.5,
        y: 0.5,
        align: 'center'
      },
      source: 'manual'
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('color=c=black:s=1080x1920:r=30,trim=end_frame=120') // 6 - 2
    expect(fc).toContain('concat=n=2:v=1:a=0')
  })

  it('does not insert filler for contiguous clips', () => {
    const fc = getFilterComplex(compileExport(docWithVideo(2), { outPath: 'o.mp4' }))
    expect(fc).not.toContain('color=c=black')
  })

  it('applies the video clip volume to its own audio', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video'
          ? { ...t, clips: t.clips.map((c) => ({ ...c, volume: 0.5 })) }
          : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('volume=0.5')
  })

  it('replaces a muted video clip audio with silence', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video' ? { ...t, clips: t.clips.map((c) => ({ ...c, muted: true })) } : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('anullsrc')
    expect(fc).not.toContain('[0:a]')
  })

  it('applies fade in/out filters when a transition is set', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c0',
      assetId: 'a1',
      start: 0,
      inPoint: 0,
      outPoint: 5,
      transitionIn: { type: 'fade', duration: 1 },
      transitionOut: { type: 'fade', duration: 0.5 }
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('fade=t=in:st=0:d=1')
    expect(fc).toContain('fade=t=out:st=4.5:d=0.5')
  })

  it('loops still images for their clip duration so the trim has frames', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'img', type: 'image', path: 'C:/pic.png', duration: 0 })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c0', assetId: 'img', start: 0, inPoint: 0, outPoint: 4 })
    const args = compileExport(doc, { outPath: 'o.mp4' })
    expect(getFilterComplex(args)).toContain('trim=end_frame=1,loop=loop=-1:size=1:start=0,settb=1/30,setpts=N,trim=duration=4')
    // Image has no audio stream → silent track is synthesized for concat.
    expect(getFilterComplex(args)).toContain('anullsrc')
  })

  it('skips video clips whose asset is missing instead of emitting dangling labels', () => {
    let doc = docWithVideo(1) // one valid clip on asset a1
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'ghost', assetId: 'does-not-exist', start: 5, inPoint: 0, outPoint: 2 })
    const args = compileExport(doc, { outPath: 'o.mp4' })
    expect(args.filter((a) => a === '-i')).toHaveLength(1)
    const fc = getFilterComplex(args)
    // The ghost clip contributes no input, but its time slot still exists on
    // the timeline (the preview shows it empty) — black filler covers it.
    expect(fc).not.toContain('does-not-exist')
    expect(fc).toContain('concat=n=2:v=1:a=0')
  })

  it('overlays clips from a second video track with a time window', () => {
    let doc = docWithVideo(1) // main clip [0,2)
    doc = addTrack(doc, 'video')
    const v2 = doc.tracks.filter((t) => t.kind === 'video')[1]
    doc = addClipToTrack(doc, v2.id, {
      id: 'ov1',
      assetId: 'a1',
      start: 0.5,
      inPoint: 0,
      outPoint: 1 // 1s clip → window [0.5, 1.5)
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain("overlay=(W-w)/2:(H-h)/2:enable='gte(t,0.5)*lt(t,1.5)'")
    expect(fc).toContain('setpts=PTS-STARTPTS+0.5/TB')
  })

  it('mixes overlay-track clip audio into the final mix', () => {
    let doc = docWithVideo(1)
    doc = addTrack(doc, 'video')
    const v2 = doc.tracks.filter((t) => t.kind === 'video')[1]
    doc = addClipToTrack(doc, v2.id, {
      id: 'ov1',
      assetId: 'a1',
      start: 1,
      inPoint: 0,
      outPoint: 2
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('adelay=1000|1000')
    expect(fc).toContain('amix=inputs=2')
  })

  it('subtitles burn on top of overlays', () => {
    let doc = docWithVideo(1)
    doc = addTrack(doc, 'video')
    const v2 = doc.tracks.filter((t) => t.kind === 'video')[1]
    doc = addClipToTrack(doc, v2.id, { id: 'ov1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 1 })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4', assFileName: 'subs.ass' }))
    // The ass filter input must be the overlay output, not the bare concat.
    expect(fc).toMatch(/\[vo0\]ass=subs\.ass/)
  })

  it('applies scale and offset to a transformed overlay clip', () => {
    let doc = docWithVideo(1)
    doc = addTrack(doc, 'video')
    const v2 = doc.tracks.filter((t) => t.kind === 'video')[1]
    doc = addClipToTrack(doc, v2.id, {
      id: 'ov1',
      assetId: 'a1',
      start: 0,
      inPoint: 0,
      outPoint: 1,
      transform: { x: 50, y: -30, scale: 0.5, rotation: 0 }
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    // 1080x1920 canvas * 0.5
    expect(fc).toContain('scale=540:960:force_original_aspect_ratio=decrease')
    expect(fc).toContain('overlay=(W-w)/2+50:(H-h)/2-30')
  })

  it('rotates a transformed overlay clip with transparent corners', () => {
    let doc = docWithVideo(1)
    doc = addTrack(doc, 'video')
    const v2 = doc.tracks.filter((t) => t.kind === 'video')[1]
    doc = addClipToTrack(doc, v2.id, {
      id: 'ov1',
      assetId: 'a1',
      start: 0,
      inPoint: 0,
      outPoint: 1,
      transform: { x: 0, y: 0, scale: 1, rotation: 90 }
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('rotate=')
    expect(fc).toContain('c=black@0')
  })

  it('composites a transformed base-track clip over black instead of padding', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c0',
      assetId: 'a1',
      start: 0,
      inPoint: 0,
      outPoint: 2,
      transform: { x: 0, y: 200, scale: 0.8, rotation: 0 }
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('scale=864:1536:force_original_aspect_ratio=decrease')
    expect(fc).toContain('overlay=(W-w)/2+0:(H-h)/2+200')
    expect(fc).not.toContain('pad=1080:1920')
  })

  it('an identity transform keeps the plain scale+pad chain', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c0',
      assetId: 'a1',
      start: 0,
      inPoint: 0,
      outPoint: 2,
      transform: { x: 0, y: 0, scale: 1, rotation: 0 }
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('pad=1080:1920')
    expect(fc).not.toContain('overlay=')
  })

  it('compiles keyframed position into animated overlay expressions', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video'
          ? {
              ...t,
              clips: t.clips.map((c) => ({
                ...c,
                keyframes: [
                  { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
                  { t: 2, x: 100, y: -50, scale: 1, rotation: 0, opacity: 1 }
                ]
              }))
            }
          : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain("x='(W-w)/2+if(lt(t,0),0,if(lt(t,2),(0+100*(t-0)/2),100))'")
    expect(fc).toContain('color=c=black') // keyframed base clip composites over black
  })

  it('compiles keyframed scale into a per-frame scale expression', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video'
          ? {
              ...t,
              clips: t.clips.map((c) => ({
                ...c,
                keyframes: [
                  { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
                  { t: 2, x: 0, y: 0, scale: 2, rotation: 0, opacity: 1 }
                ]
              }))
            }
          : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('eval=frame')
    expect(fc).toContain("w='max(2,trunc(iw*")
  })

  it('compiles keyframed opacity via geq on the alpha plane', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video'
          ? {
              ...t,
              clips: t.clips.map((c) => ({
                ...c,
                keyframes: [
                  { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
                  { t: 2, x: 0, y: 0, scale: 1, rotation: 0, opacity: 0 }
                ]
              }))
            }
          : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain("a='alpha(X,Y)*")
    expect(fc).toContain('lt(T,')
  })

  it('compiles a shake effect into sine position expressions', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video'
          ? { ...t, clips: t.clips.map((c) => ({ ...c, effect: { type: 'shake' as const } })) }
          : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('sin(')
    expect(fc).toContain('color=c=black') // effect clip uses the animated overlay chain
    expect(fc).not.toContain('eval=frame') // shake does not animate scale
  })

  it('compiles a zoom-in effect into a per-frame scale expression', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video'
          ? { ...t, clips: t.clips.map((c) => ({ ...c, effect: { type: 'zoom-in' as const } })) }
          : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('eval=frame')
    expect(fc).toContain('pow(1-clip(')
  })

  it('composes an effect with a static transform', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video'
          ? {
              ...t,
              clips: t.clips.map((c) => ({
                ...c,
                transform: { x: 50, y: 0, scale: 1.5, rotation: 0 },
                effect: { type: 'wiggle' as const }
              }))
            }
          : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain("x='(W-w)/2+50'") // static x offset carried into the animated chain
    expect(fc).toContain('rotate=a=') // wiggle rotation
  })

  it('applies timeline pixel effects to the program gated by enable windows', () => {
    let doc = docWithVideo(1)
    doc = addTrack(doc, 'effect')
    const fx = doc.tracks.find((t) => t.kind === 'effect')!
    doc = addClipToTrack(doc, fx.id, { id: 'f1', start: 0.5, end: 1.5, effect: { type: 'blur' } })
    doc = addClipToTrack(doc, fx.id, { id: 'f2', start: 0, end: 0.5, effect: { type: 'flash' } })
    doc = addClipToTrack(doc, fx.id, { id: 'f3', start: 1, end: 2, effect: { type: 'glitch' } })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain("gblur=sigma=6:enable='gte(round(t*30),15)*lt(round(t*30),45)'")
    expect(fc).toContain("colorchannelmixer@fx0=enable='gte(round(t*30),0)*lt(round(t*30),15)'")
    expect(fc).toContain('rgbashift=rh=-19:gh=19:bh=19') // 0.02 * 1920 * 0.5
  })

  it('applies a timeline motion effect as a guarded animated program wrapper', () => {
    let doc = docWithVideo(1)
    doc = addTrack(doc, 'effect')
    const fx = doc.tracks.find((t) => t.kind === 'effect')!
    doc = addClipToTrack(doc, fx.id, { id: 'f1', start: 0.5, end: 1.5, effect: { type: 'shake' } })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('gte(round(t*30),15)*lt(round(t*30),45)')
    expect(fc).toContain('sin(')
    expect(fc).toContain('[fxb0][fxf0]overlay=') // program re-composited over black
  })

  it('encodes with the requested crf and preset', () => {
    const args = compileExport(docWithVideo(1), { outPath: 'o.mp4', crf: 18, encodePreset: 'medium' })
    expect(args[args.indexOf('-crf') + 1]).toBe('18')
    expect(args[args.indexOf('-preset') + 1]).toBe('medium')
  })

  it('defaults to crf 23 veryfast', () => {
    const args = compileExport(docWithVideo(1), { outPath: 'o.mp4' })
    expect(args[args.indexOf('-crf') + 1]).toBe('23')
    expect(args[args.indexOf('-preset') + 1]).toBe('veryfast')
  })

  it('adds a safe master limiter only when explicitly requested', () => {
    const without = compileExport(docWithVideo(1), { outPath: 'o.mp4' })
    expect(getFilterComplex(without)).not.toContain('alimiter=')
    expect(without[without.lastIndexOf('-map') + 1]).toBe('[ac]')

    const enabled = compileExport(docWithVideo(1), { outPath: 'o.mp4', masterLimiter: true })
    expect(getFilterComplex(enabled)).toContain(
      '[ac]alimiter=limit=0.891251:attack=5:release=50:level=0:latency=1[afinal]'
    )
    expect(enabled[enabled.lastIndexOf('-map') + 1]).toBe('[afinal]')
  })

  it('compiles custom master limiter settings after the complete audio mix', () => {
    const args = compileExport(docWithVideo(1), {
      outPath: 'o.mp4',
      masterLimiter: { ceilingDb: -3, attackMs: 10, releaseMs: 120 }
    })
    expect(getFilterComplex(args)).toContain(
      '[ac]alimiter=limit=0.707946:attack=10:release=120:level=0:latency=1[afinal]'
    )
  })

  it('appends a final downscale for scalePercent', () => {
    const args = compileExport(docWithVideo(1), { outPath: 'o.mp4', scalePercent: 50 })
    const fc = getFilterComplex(args)
    expect(fc).toContain('scale=540:960[vfinal]')
    expect(args[args.indexOf('-map') + 1]).toBe('[vfinal]')
  })

  it('overrides the output frame rate', () => {
    const args = compileExport(docWithVideo(1), { outPath: 'o.mp4', fps: 60 })
    expect(args[args.indexOf('-r') + 1]).toBe('60')
  })

  it('a dissolve-in renders the clip pre-roll as an overlay fading in before the cut', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c0', assetId: 'a1', start: 0, inPoint: 0, outPoint: 4 })
    doc = addClipToTrack(doc, vt.id, {
      id: 'c1',
      assetId: 'a1',
      start: 4,
      inPoint: 5, // 5s of handle material available before the in point
      outPoint: 9,
      transitionIn: { type: 'dissolve', duration: 1 }
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    // Pre-roll source window: [4, 5) of the asset, shown at timeline [3, 4).
    expect(fc).toContain('trim=start=4:end=5')
    expect(fc).toContain("enable='gte(t,3)*lt(t,4)'")
    expect(fc).toContain('fade=t=in:st=3:d=1:alpha=1')
    // The dissolve must NOT also fade the main chain to black (afade on the
    // pre-roll audio is fine — match the video fade specifically).
    expect(fc).not.toMatch(/[^a]fade=t=in:st=0/)
  })

  it('a dissolve with no handle material freezes the first frame during pre-roll', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, { id: 'c0', assetId: 'a1', start: 0, inPoint: 0, outPoint: 4 })
    doc = addClipToTrack(doc, vt.id, {
      id: 'c1',
      assetId: 'a1',
      start: 4,
      inPoint: 0, // nothing before the in point
      outPoint: 4,
      transitionIn: { type: 'dissolve', duration: 1 }
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('tpad=start_mode=clone:start_duration=1')
    expect(fc).toContain('fade=t=in:st=3:d=1:alpha=1')
  })

  it('fade transitions still fade the main chain', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c0',
      assetId: 'a1',
      start: 0,
      inPoint: 0,
      outPoint: 4,
      transitionIn: { type: 'fade', duration: 0.5 }
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('fade=t=in:st=0:d=0.5')
  })

  it('uses unity gain when an imported audio clip omits its optional volume', () => {
    let doc = addAsset(docWithVideo(), { id: 'mus', type: 'audio', path: 'C:/m.mp3', duration: 3 })
    doc = addClipToTrack(doc, doc.tracks[1].id, { id: 'mus1', assetId: 'mus', start: 0, inPoint: 0, outPoint: 2 })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).not.toMatch(/NaN|undefined/)
    const explicit = updateClip(doc, 'mus1', { volume: 1 })
    expect(fc).toEqual(getFilterComplex(compileExport(explicit, { outPath: 'o.mp4' })))
  })

  it('applies afade to audio-track clips with fades', () => {
    let doc = docWithVideo(1)
    doc = addAsset(doc, { id: 'mus', type: 'audio', path: 'C:/m.mp3', duration: 30, hasAudio: true })
    const at = doc.tracks.find((t) => t.kind === 'audio')!
    doc = addClipToTrack(doc, at.id, {
      id: 'm1', assetId: 'mus', start: 0, inPoint: 0, outPoint: 10,
      volume: 1, muted: false, fadeIn: 1, fadeOut: 2
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('afade=t=in:st=0:d=1')
    expect(fc).toContain('afade=t=out:st=8:d=2')
  })

  it('applies opacity to an overlay clip via colorchannelmixer', () => {
    let doc = docWithVideo(1)
    doc = addTrack(doc, 'video')
    const v2 = doc.tracks.filter((t) => t.kind === 'video')[1]
    doc = addClipToTrack(doc, v2.id, {
      id: 'ov1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 1, opacity: 0.5
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('colorchannelmixer=aa=0.5')
  })

  it('a translucent base clip composites over black', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 10, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c0', assetId: 'a1', start: 0, inPoint: 0, outPoint: 2, opacity: 0.7
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('colorchannelmixer=aa=0.7')
    expect(fc).toContain('overlay=')
    expect(fc).not.toContain('pad=1080:1920')
  })

  it('applies color adjustments via eq', () => {
    let doc = docWithVideo(1)
    doc = {
      ...doc,
      tracks: doc.tracks.map((t) =>
        t.kind === 'video'
          ? {
              ...t,
              clips: t.clips.map((c) => ({
                ...c,
                adjust: { brightness: 0.2, contrast: -0.1, saturation: 1.5 }
              }))
            }
          : t
      )
    }
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('eq=brightness=0.2:contrast=0.9:saturation=1.5')
  })

  it('identity adjustments emit no eq filter', () => {
    const fc = getFilterComplex(compileExport(docWithVideo(1), { outPath: 'o.mp4' }))
    expect(fc).not.toContain('eq=')
  })

  it('compiles advanced color, LUT and stabilization filters', () => {
    let doc = docWithVideo(1)
    doc = updateClip(doc, 'c0', { adjust: {
      exposure: 1,
      temperature: 0.2,
      tint: -0.1,
      vibrance: 0.3,
      gamma: 1.1,
      curves: { shadows: 0.1, midtones: -0.1, highlights: 0.2 },
      lutPath: 'lut-0.cube'
    }, stabilization: { enabled: true, strength: 0.5, smoothing: 0.5 } } as Partial<VideoClip>)
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('deshake=')
    expect(fc).toContain('colorbalance=')
    expect(fc).toContain('vibrance=')
    expect(fc).toContain('curves=master=')
    expect(fc).toContain('lut3d=file=lut-0.cube')
  })

  it('compiles audio cleanup, compression, pan and volume automation', () => {
    let doc = docWithVideo(1)
    doc = updateClip(doc, 'c0', { volumeKeyframes: [{ t: 0, value: 0.2 }, { t: 1, value: 1 }], audio: {
      pan: 0.4,
      noiseReduction: 0.5,
      equalizer: { low: 3, mid: -2, high: 1 },
      compressor: { enabled: true, thresholdDb: -18, ratio: 4, attackMs: 20, releaseMs: 250, makeupDb: 2 },
      normalize: true,
      targetLufs: -14
    } } as Partial<VideoClip>)
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('afftdn=')
    expect(fc).toContain('equalizer=f=100')
    expect(fc).toContain('acompressor=')
    expect(fc).toContain('loudnorm=I=-14')
    expect(fc).toContain("volume='(")
    expect(fc).toContain('stereotools=balance_out=0.4')
  })

  it('keeps processed volume automation on cross-dissolve audio handles', () => {
    let doc = docWithVideo(2)
    doc = updateClip(doc, 'c1', {
      inPoint: 0.5,
      outPoint: 2.5,
      transitionIn: { type: 'dissolve', duration: 0.25 },
      volumeKeyframes: [{ t: 0, value: 0.2 }, { t: 1, value: 0.8 }],
      audio: { pan: -0.25 }
    } as Partial<VideoClip>)
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    const preroll = fc.split(';').find((chain) => /\[pa\d+\]$/.test(chain))
    expect(preroll).toContain("volume='(")
    expect(preroll).toContain('stereotools=balance_out=-0.25')
  })

  it('compiles clip speed into setpts and an atempo chain', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 8, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c0', assetId: 'a1', start: 0, inPoint: 0, outPoint: 8, speed: 2
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('setpts=(PTS-STARTPTS)/2')
    expect(fc).toContain('atempo=2')
  })

  it('chains atempo for speeds below 0.5', () => {
    let doc = createProject({ name: 't', width: 1080, height: 1920, fps: 30 })
    doc = addAsset(doc, { id: 'a1', type: 'video', path: 'C:/clip.mp4', duration: 2, hasAudio: true })
    const vt = doc.tracks.find((t) => t.kind === 'video')!
    doc = addClipToTrack(doc, vt.id, {
      id: 'c0', assetId: 'a1', start: 0, inPoint: 0, outPoint: 2, speed: 0.25
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('atempo=0.5,atempo=0.5')
  })

  it('the overlay enable window uses timeline (speed-adjusted) duration', () => {
    let doc = docWithVideo(1)
    doc = addTrack(doc, 'video')
    const v2 = doc.tracks.filter((t) => t.kind === 'video')[1]
    doc = addClipToTrack(doc, v2.id, {
      id: 'ov1', assetId: 'a1', start: 0, inPoint: 0, outPoint: 2, speed: 2 // 1s on screen
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain("enable='gte(t,0)*lt(t,1)'")
  })

  it('a sped-up audio-track clip gets atempo before the mix', () => {
    let doc = docWithVideo(1)
    doc = addAsset(doc, { id: 'mus', type: 'audio', path: 'C:/m.mp3', duration: 30, hasAudio: true })
    const at = doc.tracks.find((t) => t.kind === 'audio')!
    doc = addClipToTrack(doc, at.id, {
      id: 'm1', assetId: 'mus', start: 0, inPoint: 0, outPoint: 4, volume: 1, muted: false, speed: 2
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('atempo=2')
  })

  it('mixes clips from every audio track', () => {
    let doc = docWithVideo(1)
    doc = addAsset(doc, { id: 'mus', type: 'audio', path: 'C:/m.mp3', duration: 30, hasAudio: true })
    doc = addTrack(doc, 'audio')
    const [a1, a2] = doc.tracks.filter((t) => t.kind === 'audio')
    doc = addClipToTrack(doc, a1.id, {
      id: 'm1', assetId: 'mus', start: 0, inPoint: 0, outPoint: 2, volume: 1, muted: false
    })
    doc = addClipToTrack(doc, a2.id, {
      id: 'm2', assetId: 'mus', start: 0, inPoint: 0, outPoint: 2, volume: 1, muted: false
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('amix=inputs=3') // program + two music clips
  })

  it('mixes an audio-track clip with adelay + amix', () => {
    let doc = docWithVideo(1)
    doc = addAsset(doc, { id: 'mus', type: 'audio', path: 'C:/music.mp3', duration: 30, hasAudio: true })
    const at = doc.tracks.find((t) => t.kind === 'audio')!
    doc = addClipToTrack(doc, at.id, {
      id: 'm1', assetId: 'mus', start: 1, inPoint: 0, outPoint: 5, volume: 0.5, muted: false
    })
    const fc = getFilterComplex(compileExport(doc, { outPath: 'o.mp4' }))
    expect(fc).toContain('adelay=1000|1000')
    expect(fc).toContain('amix=inputs=2')
    expect(fc).toContain('volume=0.5')
  })

  it('composes the active multicam angle on its video track', () => {
    let doc = docWithVideo(1)
    doc = updateClip(doc, 'c0', { multicam: { groupId: 'mc', segmentId: 'seg', angle: 1, active: false } })
    doc = addTrack(doc, 'video')
    const second = doc.tracks.filter((track) => track.kind === 'video')[1]
    doc = addClipToTrack(doc, second.id, {
      id: 'camera-2', assetId: 'a1', start: 0, inPoint: 0, outPoint: 2,
      multicam: { groupId: 'mc', segmentId: 'seg', angle: 2, active: true }
    })
    const args = compileExport(doc, { outPath: 'o.mp4' })
    expect(args.filter((arg) => arg === '-i')).toHaveLength(1)
    expect(getFilterComplex(args)).toContain('[vc][ov0]overlay=')
  })
})
