import type {
  Asset,
  CanvasSpec,
  ProjectDocument,
  VideoClip,
  AudioTrack,
  EffectClip,
  AudioProcessing
} from '@shared/types/document'
import { projectDuration, clipTimelineDuration, clipSpeed } from '@shared/document/ops'
import { sampleEffect, samplePixelEffect, isPixelEffect, sampleEffectIntensity, VIGNETTE_RADII, VIGNETTE_STOPS } from '@shared/document/effects'
import { toMediaUrl } from './media-url'
import { dbToGain, sampleScalarKeyframes } from '@shared/document/audio'
import { censorshipPixels, censorshipStrength } from '@shared/document/censorship'
import { videoGamma } from '@shared/document/color'
import { visibleSubtitleLayers } from '@shared/subtitles/ass'
import { clipFadeAlpha, textLayerLines, textLayerPose, videoLayerGeometry, visibleVideoLayers, visibleVideoTracks } from './program-layers'
import { PreviewGamma } from './preview-gamma'

interface Hooks {
  onAdvance: (playhead: number) => void
  onEnded: () => void
  onSourceReady?: () => void
}

interface VideoFrameSource {
  source?: CanvasImageSource
  color?: string
  srcW: number
  srcH: number
}

const RESYNC_THRESHOLD = 0.3 // seconds of drift before forcing a video seek

interface AudioGraph {
  source: MediaElementAudioSourceNode
  highpass: BiquadFilterNode
  lowpass: BiquadFilterNode
  low: BiquadFilterNode
  mid: BiquadFilterNode
  high: BiquadFilterNode
  compressor: DynamicsCompressorNode
  gain: GainNode
  pan: StereoPannerNode
}

// Drives the preview: keeps one <video> per video CLIP (clips on different
// tracks may show the same asset at different times simultaneously), composites
// every video track's active frame in stacking order plus text overlays onto
// the canvas, and advances the playhead.
export class PlaybackController {
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private videos = new Map<string, HTMLVideoElement>() // keyed by clip id
  private images = new Map<string, HTMLImageElement>() // keyed by asset id
  private audios = new Map<string, HTMLAudioElement>() // keyed by clip id
  private doc: ProjectDocument | null = null
  private assets = new Map<string, Asset>()
  private duration = 0
  // Offscreen canvases for timeline effects: the program composites into
  // `fx`, then draws onto the main canvas transformed/filtered; chanR/chanC
  // isolate color channels for the glitch RGB split. Allocated lazily.
  private fx: HTMLCanvasElement | null = null
  private chanR: HTMLCanvasElement | null = null
  private chanC: HTMLCanvasElement | null = null
  private censorSource: HTMLCanvasElement | null = null
  private censorSmall: HTMLCanvasElement | null = null
  private raf = 0
  private lastTs = 0
  private lastPaintTs = 0
  private playing = false
  private rate = 1
  setPlaybackRate(rate: number): void { this.rate = rate }
  private currentPlayhead = 0
  private poolAt = -Infinity
  private externalSubtitleRendering = false
  private colorBypassClipId: string | null = null
  private gamma = new PreviewGamma()
  private audioContext: AudioContext | null = null
  private audioGraphs = new Map<string, AudioGraph>()
  private hooks: Hooks

  constructor(hooks: Hooks) {
    this.hooks = hooks
  }

  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    // Webfonts (Bebas Neue, Anton, …) may not be ready on first paint; redraw
    // once they load so the canvas uses the correct typeface.
    if (typeof document !== 'undefined' && document.fonts) {
      void document.fonts.ready.then(() => {
        if (!this.playing) this.paint(this.currentPlayhead)
      })
    }
  }

  setDoc(doc: ProjectDocument): void {
    this.doc = doc
    this.assets = new Map(doc.assets.map(asset => [asset.id, asset]))
    this.duration = projectDuration(doc)
    if (this.canvas) {
      this.canvas.width = doc.canvas.width
      this.canvas.height = doc.canvas.height
    }
    this.syncPool(this.currentPlayhead, true)
  }

  private syncPool(playhead: number, force = false): void {
    if (!this.doc) return
    const active = new Set<string>()
    let missingActive = false
    for (const { clip, asset } of this.visibleClips(playhead)) {
      active.add(clip.id)
      if (asset.type === 'image') missingActive ||= !this.images.has(asset.id)
      else if (asset.type === 'video') missingActive ||= !this.videos.has(clip.id)
    }
    for (const clip of this.audioClips(this.doc)) {
      if (clip.start <= playhead && clip.start + clipTimelineDuration(clip) > playhead) {
        active.add(clip.id)
        missingActive ||= !this.audios.has(clip.id)
      }
    }
    if (!force && !missingActive && Math.abs(playhead - this.poolAt) < 0.25) return
    this.poolAt = playhead
    const upcoming = this.doc.tracks.flatMap(t => t.clips as import('@shared/types/document').AnyClip[])
      .filter(c => 'assetId' in c && !active.has(c.id) && c.start <= playhead + 3 && c.start + clipTimelineDuration(c) >= playhead - 0.5)
      .sort((a, b) => Math.abs(a.start - playhead) - Math.abs(b.start - playhead)).slice(0, 8)
    const wanted = new Set([...active, ...upcoming.map(c => c.id)])
    const pool = { ...this.doc, tracks: this.doc.tracks.map(t => ({ ...t, clips: t.clips.filter(c => wanted.has(c.id)) })) } as ProjectDocument
    this.syncVideos(pool); this.syncImages(pool); this.syncAudios(pool)
    if (this.canvas) { this.canvas.dataset.videoDecoders = String(this.videos.size); this.canvas.dataset.audioDecoders = String(this.audios.size) }
  }

  setExternalSubtitleRendering(enabled: boolean): void {
    if (this.externalSubtitleRendering === enabled) return
    this.externalSubtitleRendering = enabled
    if (!this.playing) this.paint(this.currentPlayhead)
  }

  setColorBypassClipId(clipId: string | null): void {
    this.colorBypassClipId = clipId
    if (!this.playing) this.paint(this.currentPlayhead)
  }

  private ensureAudioContext(): AudioContext | null {
    if (this.audioContext) return this.audioContext
    try {
      this.audioContext = new AudioContext()
      return this.audioContext
    } catch {
      return null
    }
  }

  private ensureAudioGraph(key: string, element: HTMLMediaElement): AudioGraph | null {
    const existing = this.audioGraphs.get(key)
    if (existing) return existing
    const context = this.ensureAudioContext()
    if (!context) return null
    try {
      const graph: AudioGraph = {
        source: context.createMediaElementSource(element),
        highpass: context.createBiquadFilter(),
        lowpass: context.createBiquadFilter(),
        low: context.createBiquadFilter(),
        mid: context.createBiquadFilter(),
        high: context.createBiquadFilter(),
        compressor: context.createDynamicsCompressor(),
        gain: context.createGain(),
        pan: context.createStereoPanner()
      }
      graph.highpass.type = 'highpass'
      graph.lowpass.type = 'lowpass'
      graph.low.type = 'lowshelf'
      graph.mid.type = 'peaking'
      graph.high.type = 'highshelf'
      graph.low.frequency.value = 100
      graph.mid.frequency.value = 1000
      graph.mid.Q.value = 1
      graph.high.frequency.value = 10000
      graph.source.connect(graph.highpass)
      graph.highpass.connect(graph.lowpass)
      graph.lowpass.connect(graph.low)
      graph.low.connect(graph.mid)
      graph.mid.connect(graph.high)
      graph.high.connect(graph.compressor)
      graph.compressor.connect(graph.gain)
      graph.gain.connect(graph.pan)
      graph.pan.connect(context.destination)
      this.audioGraphs.set(key, graph)
      return graph
    } catch {
      return null
    }
  }

  private configureAudio(
    key: string,
    element: HTMLMediaElement,
    processing: AudioProcessing | undefined,
    gain: number,
    pan: number
  ): void {
    const graph = this.ensureAudioGraph(key, element)
    if (!graph) {
      element.volume = Math.max(0, Math.min(1, gain))
      return
    }
    element.volume = 1
    const noise = Math.max(0, Math.min(1, processing?.noiseReduction ?? 0))
    graph.highpass.frequency.value = noise > 0 ? 55 + noise * 165 : 10
    graph.lowpass.frequency.value = noise > 0 ? 20000 - noise * 4000 : 22000
    const eq = processing?.equalizer
    graph.low.gain.value = eq?.low ?? 0
    graph.mid.gain.value = eq?.mid ?? 0
    graph.high.gain.value = eq?.high ?? 0
    const compressor = processing?.compressor
    if (compressor?.enabled) {
      graph.compressor.threshold.value = compressor.thresholdDb
      graph.compressor.ratio.value = Math.max(1, Math.min(20, compressor.ratio))
      graph.compressor.attack.value = Math.max(0, Math.min(1, compressor.attackMs / 1000))
      graph.compressor.release.value = Math.max(0, Math.min(1, compressor.releaseMs / 1000))
    } else {
      graph.compressor.threshold.value = 0
      graph.compressor.ratio.value = 1
      graph.compressor.attack.value = 0
      graph.compressor.release.value = 0.01
    }
    graph.gain.gain.value = Math.max(0, gain) * dbToGain(compressor?.enabled ? compressor.makeupDb : 0)
    graph.pan.pan.value = Math.max(-1, Math.min(1, (processing?.pan ?? 0) + pan))
  }

  private removeAudioGraph(key: string): void {
    const graph = this.audioGraphs.get(key)
    if (!graph) return
    graph.source.disconnect()
    graph.pan.disconnect()
    this.audioGraphs.delete(key)
  }

  private syncVideos(doc: ProjectDocument): void {
    // One element per clip: two clips can expose the same asset at different
    // source times at the same moment (e.g. main + overlay track).
    const needed = new Map<string, { path: string; frozen: boolean }>()
    for (const track of visibleVideoTracks(doc)) {
      for (const c of track.clips) {
        const asset = this.assets.get(c.assetId)
        if (asset?.type === 'video') {
          const frozen = c.freezeFrame !== undefined
          needed.set(c.id, { path: frozen ? asset.path : asset.proxyPath ?? asset.path, frozen })
        }
      }
    }

    for (const [clipId, { path, frozen }] of needed) {
      const current = this.videos.get(clipId)
      if (current?.dataset.sourcePath === path) {
        current.dataset.frozen = String(frozen)
        continue
      }
      if (current) {
        this.removeAudioGraph(`video:${clipId}`)
        current.dataset.disposed = 'true'; current.pause(); current.removeAttribute('src'); current.load()
        this.videos.delete(clipId)
      }
      const v = document.createElement('video')
      v.crossOrigin = 'anonymous'
      v.src = toMediaUrl(path)
      v.dataset.sourcePath = path
      v.dataset.frozen = String(frozen)
      v.preload = 'auto'
      v.muted = true
      v.addEventListener('error', () => {
        if (v.dataset.disposed === 'true') return
        const clip = this.doc?.tracks.flatMap(t => t.clips as import('@shared/types/document').AnyClip[]).find(c => c.id === clipId)
        const asset = clip && 'assetId' in clip ? this.doc?.assets.find(a => a.id === clip.assetId) : undefined
        if (asset?.proxyPath && v.src !== toMediaUrl(asset.path)) v.src = toMediaUrl(asset.path)
      })
      const repaint = (): void => {
        if (!this.playing) this.paint(this.currentPlayhead)
      }
      v.addEventListener('seeked', () => {
        repaint()
        if (v.dataset.disposed !== 'true' && v.dataset.frozen === 'true') this.hooks.onSourceReady?.()
      })
      v.addEventListener('loadeddata', () => {
        if (v.dataset.disposed === 'true') return
        if (!this.playing) this.renderAt(this.currentPlayhead)
        this.hooks.onSourceReady?.()
      })
      this.videos.set(clipId, v)
    }

    for (const [clipId, v] of [...this.videos]) {
      if (!needed.has(clipId)) {
        this.removeAudioGraph(`video:${clipId}`)
        v.dataset.disposed = 'true'; v.pause(); v.removeAttribute('src'); v.load()
        this.videos.delete(clipId)
      }
    }
  }

  // Still images on video tracks are backed by an <img>, decoded once and
  // composited each frame (transitions/animations still apply via paint()).
  private syncImages(doc: ProjectDocument): void {
    const needed = new Set<string>()
    for (const track of visibleVideoTracks(doc)) {
      for (const c of track.clips) {
        const asset = this.assets.get(c.assetId)
        if (asset?.type === 'image') needed.add(c.assetId)
      }
    }

    for (const assetId of needed) {
      const asset = this.assets.get(assetId)
      if (asset?.type !== 'image') continue
      const existing = this.images.get(assetId)
      if (existing?.dataset.sourcePath === asset.path) continue
      if (existing) {
        existing.onload = null
        existing.src = ''
        this.images.delete(assetId)
      }
      const img = new Image()
      img.onload = (): void => {
        if (!this.playing) this.paint(this.currentPlayhead)
        this.hooks.onSourceReady?.()
      }
      img.crossOrigin = 'anonymous'
      img.src = toMediaUrl(asset.path)
      img.dataset.sourcePath = asset.path
      this.images.set(assetId, img)
    }

    for (const [assetId, img] of [...this.images]) {
      if (!needed.has(assetId)) {
        img.src = ''
        this.images.delete(assetId)
      }
    }
  }

  private audioTracks(doc: ProjectDocument): AudioTrack[] {
    return doc.tracks.filter(
      (t): t is AudioTrack => t.kind === 'audio' && !t.hidden && !t.muted
    )
  }

  private audioClips(doc: ProjectDocument): AudioTrack['clips'] {
    return this.audioTracks(doc).flatMap((t) => t.clips.filter((clip) => clip.multicam?.active !== false))
  }

  private syncAudios(doc: ProjectDocument): void {
    const needed = new Map<string, string>() // clip id -> asset path
    for (const c of this.audioClips(doc)) {
      const asset = this.assets.get(c.assetId)
      if (asset?.path) needed.set(c.id, asset.path)
    }

    for (const [clipId, path] of needed) {
      const existing = this.audios.get(clipId)
      if (existing?.dataset.sourcePath === path) continue
      if (existing) {
        this.removeAudioGraph(`audio:${clipId}`)
        existing.src = ''
        this.audios.delete(clipId)
      }
      const a = document.createElement('audio')
      a.crossOrigin = 'anonymous'
      a.src = toMediaUrl(path)
      a.dataset.sourcePath = path
      a.preload = 'auto'
      this.audios.set(clipId, a)
    }

    for (const [clipId, a] of [...this.audios]) {
      if (!needed.has(clipId)) {
        this.removeAudioGraph(`audio:${clipId}`)
        a.pause(); a.removeAttribute('src'); a.load()
        this.audios.delete(clipId)
      }
    }
  }

  private updateAudio(playhead: number, playing: boolean): void {
    if (!this.doc) return
    const clipById = new Map(this.audioClips(this.doc).map((c) => [c.id, c]))
    for (const [clipId, a] of this.audios) {
      const clip = clipById.get(clipId)
      const dur = clip ? clipTimelineDuration(clip) : 0
      const active = clip && playhead >= clip.start && playhead < clip.start + dur
      if (clip && active && playing && !clip.muted) {
        const speed = clipSpeed(clip)
        const target = clip.inPoint + (playhead - clip.start) * speed
        if (Math.abs(a.currentTime - target) > RESYNC_THRESHOLD * speed) a.currentTime = target
        a.playbackRate = Math.min(16, Math.max(0.0625, speed * this.rate))
        // Gain envelope: volume scaled by the fade ramps (timeline seconds).
        const tl = playhead - clip.start
        let gain = sampleScalarKeyframes(clip.volumeKeyframes, tl, clip.volume)
        if (clip.fadeIn && tl < clip.fadeIn) gain *= tl / clip.fadeIn
        if (clip.fadeOut && tl > dur - clip.fadeOut) {
          gain *= Math.max(0, (dur - tl) / clip.fadeOut)
        }
        const ownerTrack = this.audioTracks(this.doc).find((track) => track.clips.some((item) => item.id === clip.id))
        this.configureAudio(`audio:${clip.id}`, a, clip.audio, gain * (ownerTrack?.gain ?? 1), ownerTrack?.pan ?? 0)
        if (a.paused) void a.play().catch(() => undefined)
      } else if (!a.paused) {
        a.pause()
      }
    }
  }

  private visibleClips(playhead: number) {
    return this.doc ? visibleVideoLayers(this.doc, this.assets, playhead) : []
  }

  // Source time for a clip at a timeline position; during a dissolve pre-roll
  // this lands before inPoint (handle material), clamped at 0.
  private static sourceTime(clip: VideoClip, playhead: number): number {
    return clip.freezeFrame ?? Math.max(0, clip.inPoint + (playhead - clip.start) * clipSpeed(clip))
  }

  // Seek the active videos (if needed) then composite. Used while paused.
  // We always paint at the end so the canvas updates with whatever frame the
  // video elements currently have; the 'seeked' handler will repaint with the
  // new frame once the seek lands (more robust than returning early).
  renderAt(playhead: number): void {
    this.currentPlayhead = playhead
    this.syncPool(playhead)
    for (const { clip, frozen } of this.visibleClips(playhead)) {
      const v = this.videos.get(clip.id)
      if (v) {
        const target = PlaybackController.sourceTime(clip, playhead)
        const tolerance = frozen || clip.freezeFrame !== undefined ? 0.000001 : 0.05
        if (Math.abs(v.currentTime - target) > tolerance) {
          v.currentTime = target
        }
      }
    }
    this.paint(playhead)
  }

  play(): void {
    if (this.playing) return
    this.playing = true
    void this.ensureAudioContext()?.resume().catch(() => undefined)
    this.lastTs = performance.now()
    const loop = (ts: number): void => {
      if (!this.playing) return
      // The first animation frame can have started before play() was called.
      const dt = Math.max(0, ts - this.lastTs) / 1000
      this.lastTs = Math.max(this.lastTs, ts)
      const total = this.duration
      const ph = this.currentPlayhead + dt * this.rate
      const reachedStart = ph <= 0 && this.rate < 0
      if (ph >= total || reachedStart) {
        const boundary = reachedStart ? 0 : total
        this.currentPlayhead = boundary
        this.hooks.onAdvance(boundary)
        this.stopVideos()
        this.playing = false
        this.hooks.onEnded()
        this.paint(this.currentPlayhead)
        return
      }
      this.currentPlayhead = ph
      this.hooks.onAdvance(ph)
      if (ts - this.lastPaintTs >= 1000 / Math.min(60, this.doc?.canvas.fps || 30) - 1) { this.tickPlayback(ph); this.lastPaintTs = ts }
      this.raf = requestAnimationFrame(loop)
    }
    this.raf = requestAnimationFrame(loop)
  }

  private tickPlayback(playhead: number): void {
    this.syncPool(playhead)
    if (this.rate < 0) { this.stopVideos(); this.renderAt(playhead); return }
    const visible = this.visibleClips(playhead)
    const visibleIds = new Set(visible.map((e) => e.clip.id))
    for (const [clipId, v] of this.videos) {
      if (!visibleIds.has(clipId)) {
        if (!v.paused) v.pause()
        v.muted = true
      }
    }
    for (const { clip, ramp, frozen } of visible) {
      const v = this.videos.get(clip.id)
      if (!v) continue
      if (frozen || clip.freezeFrame !== undefined) {
        if (!v.paused) v.pause()
        const target = clip.freezeFrame ?? 0
        if (Math.abs(v.currentTime - target) > 0.000001) v.currentTime = target
        v.muted = true
        continue
      }
      const speed = clipSpeed(clip)
      const target = PlaybackController.sourceTime(clip, playhead)
      if (Math.abs(v.currentTime - target) > RESYNC_THRESHOLD * speed) v.currentTime = target
      v.playbackRate = Math.min(16, Math.max(0.0625, speed * this.rate))
      const trackMuted = this.doc?.tracks.some(
        (track) =>
          track.kind === 'video' &&
          track.muted &&
          track.clips.some((item) => item.id === clip.id)
      )
      v.muted = (clip.muted ?? false) || Boolean(trackMuted)
      // During a dissolve pre-roll the clip's audio crossfades in with it.
      const local = playhead - clip.start
      const clipGain = sampleScalarKeyframes(clip.volumeKeyframes, local, clip.volume ?? 1)
      const ownerTrack = visibleVideoTracks(this.doc!).find((track) => track.clips.some((item) => item.id === clip.id))
      this.configureAudio(
        `video:${clip.id}`,
        v,
        clip.audio,
        clipGain * (ramp ?? 1) * (ownerTrack?.gain ?? 1),
        ownerTrack?.pan ?? 0
      )
      if (v.paused) void v.play().catch(() => undefined)
    }
    this.updateAudio(playhead, true)
    this.paint(playhead)
  }

  pause(): void {
    this.playing = false
    cancelAnimationFrame(this.raf)
    this.stopVideos()
    this.renderAt(this.currentPlayhead)
  }

  seek(playhead: number): void {
    this.currentPlayhead = playhead
    if (this.playing) this.tickPlayback(playhead)
    else this.renderAt(playhead)
  }

  private stopVideos(): void {
    for (const v of this.videos.values()) {
      if (!v.paused) v.pause()
      v.muted = true
    }
    for (const a of this.audios.values()) {
      if (!a.paused) a.pause()
    }
  }

  /** The same decoded source and dimensions used by paint and the viewer handles. */
  getVideoFrame(clip: VideoClip, asset: Asset, canvas: Pick<CanvasSpec, 'width' | 'height'>): VideoFrameSource | undefined {
    if (asset.type === 'color') return { color: clip.color ?? asset.color, srcW: canvas.width, srcH: canvas.height }
    if (asset.type === 'image') {
      const image = this.images.get(asset.id)
      if (image?.dataset.sourcePath === asset.path && image.naturalWidth) {
        return { source: image, srcW: image.naturalWidth, srcH: image.naturalHeight }
      }
    } else {
      const video = this.videos.get(clip.id)
      const path = clip.freezeFrame === undefined ? asset.proxyPath ?? asset.path : asset.path
      if (video?.dataset.sourcePath === path && video.videoWidth &&
        (clip.freezeFrame === undefined || (!video.seeking && video.readyState >= 2))) {
        return { source: video, srcW: video.videoWidth, srcH: video.videoHeight }
      }
    }
    return undefined
  }

  // Clear, composite every video track's active frame (base first, overlays
  // on top), then draw text overlays.
  private paint(playhead: number): void {
    const { ctx, canvas, doc } = this
    if (!ctx || !canvas || !doc) return

    const layers = this.visibleClips(playhead).flatMap(({ clip, asset, ramp }) => {
      const frame = this.getVideoFrame(clip, asset, canvas)
      return frame ? [{ ...frame, clip, ramp }] : []
    })

    // Timeline effect clips active at this frame apply to the composited
    // program: layers draw into an offscreen canvas, which is then drawn onto
    // the main canvas transformed/filtered. Text renders after, unaffected.
    const activeFx = this.activeEffects(playhead)
    const useFx = layers.length > 0 && activeFx.length > 0
    const target = useFx ? this.ensureFx(canvas) : canvas
    const tctx = useFx ? target.getContext('2d')! : ctx

    if (layers.length > 0) {
      tctx.fillStyle = '#000'
      tctx.fillRect(0, 0, canvas.width, canvas.height)
      for (const layer of layers) {
        const { crop, opacity, rotation, cx, cy, w: dw, h: dh } =
          videoLayerGeometry(layer.clip, playhead, canvas, layer.srcW, layer.srcH)
        tctx.save()
        const fadeAlpha =
          layer.ramp !== null ? layer.ramp : clipFadeAlpha(layer.clip, playhead)
        tctx.globalAlpha = fadeAlpha * Math.max(0, Math.min(1, opacity))
        // Color adjustments — mirrors the export's eq filter (brightness here
        // is multiplicative vs eq's additive; close for moderate values).
        const adj = layer.clip.id === this.colorBypassClipId ? undefined : layer.clip.adjust
        if (adj) {
          const curveContrast = adj.curves
            ? (adj.curves.highlights - adj.curves.shadows) * 0.2
            : 0
          const curveBrightness = adj.curves
            ? (adj.curves.shadows + adj.curves.midtones + adj.curves.highlights) / 3 * 0.12
            : 0
          const exposure = Math.pow(2, adj.exposure ?? 0)
          const gamma = videoGamma(adj.gamma)
          const b = Math.max(0, (1 + (adj.brightness ?? 0) + curveBrightness) * exposure)
          const c = Math.max(0, 1 + (adj.contrast ?? 0) + curveContrast)
          const s = Math.max(0, (adj.saturation ?? 1) * (1 + (adj.vibrance ?? 0) * 0.35))
          const temperature = adj.temperature ?? 0
          const tint = adj.tint ?? 0
          const sepia = Math.abs(temperature) * 0.22
          const hue = temperature * -12 + tint * 18
          tctx.filter = `${gamma === 1 ? '' : this.gamma.filter(gamma) + ' '}brightness(${b}) contrast(${c}) saturate(${s}) sepia(${sepia}) hue-rotate(${hue}deg)`
        }
        // Same model as the export compiler: scale to fit × scale, rotate
        // about the clip center, offset from the canvas center by (x, y).
        tctx.translate(cx, cy)
        if (rotation) tctx.rotate((rotation * Math.PI) / 180)
        if (layer.color) {
          tctx.fillStyle = layer.color
          tctx.fillRect(-dw / 2, -dh / 2, dw, dh)
        } else if (layer.source && crop) {
          tctx.drawImage(layer.source, crop.x, crop.y, crop.width, crop.height, -dw / 2, -dh / 2, dw, dh)
        } else if (layer.source) {
          tctx.drawImage(layer.source, -dw / 2, -dh / 2, dw, dh)
        }
        tctx.restore()
      }
      if (useFx) this.compositeWithEffects(ctx, canvas, target, activeFx, playhead)
    } else if (this.duration > 0) {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    } else {
      // Keep the checkerboard in the empty editor.
      const tile = 80
      for (let y = 0; y < canvas.height; y += tile) {
        for (let x = 0; x < canvas.width; x += tile) {
          ctx.fillStyle = (((x / tile + y / tile) & 1) === 0) ? '#5a5a5a' : '#4a4a4a'
          ctx.fillRect(x, y, tile, tile)
        }
      }
    }

    if (!this.externalSubtitleRendering) this.drawText(playhead)
  }

  private activeEffects(playhead: number): EffectClip[] {
    if (!this.doc) return []
    const out: EffectClip[] = []
    for (const track of this.doc.tracks) {
      if (track.kind !== 'effect') continue
      if (track.hidden) continue
      for (const c of track.clips) {
        if (playhead >= c.start && playhead < c.end) out.push(c)
      }
    }
    return out
  }

  private ensureFx(canvas: HTMLCanvasElement): HTMLCanvasElement {
    if (!this.fx) this.fx = document.createElement('canvas')
    if (this.fx.width !== canvas.width) this.fx.width = canvas.width
    if (this.fx.height !== canvas.height) this.fx.height = canvas.height
    return this.fx
  }

  // Draw the composited program (in `src`) onto the main canvas with every
  // active timeline effect applied — mirrors the export's program-effect
  // chain: motion effects accumulate into one transform, blur/flash become
  // canvas filters, glitch splits the R vs G/B channels.
  private compositeWithEffects(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    src: HTMLCanvasElement,
    fx: EffectClip[],
    playhead: number
  ): void {
    let dx = 0
    let dy = 0
    let scale = 1
    let rot = 0
    let glitch = 0
    const filters: string[] = []
    for (const c of fx) {
      if (c.effect.region || c.effect.type === 'vignette' || c.effect.type === 'program-fade') continue
      const tc = playhead - c.start
      if (isPixelEffect(c.effect.type)) {
        const p = samplePixelEffect(c.effect, tc, canvas.height)
        if (p.blur > 0) filters.push(`blur(${p.blur}px)`)
        if (p.brightness > 0.001) filters.push(`brightness(${1 + p.brightness})`)
        if (p.glitchShift > glitch) glitch = p.glitchShift
      } else {
        const s = sampleEffect(c.effect, tc, c.end - c.start, canvas.height)
        dx += s.dx
        dy += s.dy
        scale *= s.scale
        rot += s.rot
      }
    }

    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.save()
    if (filters.length > 0) ctx.filter = filters.join(' ')
    ctx.translate(canvas.width / 2 + dx, canvas.height / 2 + dy)
    if (rot) ctx.rotate((rot * Math.PI) / 180)
    if (scale !== 1) ctx.scale(scale, scale)
    const x0 = -canvas.width / 2
    const y0 = -canvas.height / 2
    if (glitch > 0) {
      // R channel one way, G+B (cyan) the other; 'lighter' re-adds them.
      const r = this.channel(src, '#ff0000', 0)
      const c = this.channel(src, '#00ffff', 1)
      ctx.drawImage(r, x0 - glitch, y0)
      ctx.globalCompositeOperation = 'lighter'
      ctx.drawImage(c, x0 + glitch, y0)
      ctx.globalCompositeOperation = 'source-over'
    } else {
      ctx.drawImage(src, x0, y0)
    }
    ctx.restore()
    for (const clip of fx.filter(c => c.effect.type === 'vignette')) {
      const intensity = sampleEffectIntensity(clip.effect, playhead - clip.start)
      if (intensity === 0) continue
      const rx = canvas.width * VIGNETTE_RADII.x
      const ry = canvas.height * VIGNETTE_RADII.y
      ctx.save()
      ctx.translate(canvas.width / 2, canvas.height / 2)
      ctx.scale(rx, ry)
      const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
      for (const [stop, alpha] of VIGNETTE_STOPS) {
        gradient.addColorStop(stop, `rgba(0,0,0,${alpha * intensity})`)
      }
      ctx.fillStyle = gradient
      ctx.fillRect(-canvas.width / (2 * rx), -canvas.height / (2 * ry), canvas.width / rx, canvas.height / ry)
      ctx.restore()
    }
    // Regions stay fixed on the program canvas, after global motion/FX and
    // before titles, matching the export compositor's censorship pass.
    for (const c of fx.filter(c => c.effect.region).sort((a, b) => a.start - b.start)) {
      const region = c.effect.region!
      const r = censorshipPixels(region, canvas.width, canvas.height)
      const strength = censorshipStrength(c.effect, canvas.height)
      const source = this.censorSource ??= document.createElement('canvas')
      if (source.width !== canvas.width) source.width = canvas.width
      if (source.height !== canvas.height) source.height = canvas.height
      source.getContext('2d')!.drawImage(canvas, 0, 0)
      ctx.save()
      ctx.beginPath()
      ctx.rect(r.x, r.y, r.width, r.height)
      ctx.clip()
      if (region.mode === 'pixelate') {
        const small = this.censorSmall ??= document.createElement('canvas')
        small.width = Math.max(1, Math.ceil(r.width / strength.block))
        small.height = Math.max(1, Math.ceil(r.height / strength.block))
        const smallContext = small.getContext('2d')!
        smallContext.imageSmoothingEnabled = false
        smallContext.drawImage(source, r.x, r.y, r.width, r.height, 0, 0, small.width, small.height)
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(small, r.x, r.y, r.width, r.height)
      } else {
        // Replace the region before drawing: blur transparency at a canvas
        // edge must never reveal the original unblurred pixels underneath.
        ctx.fillStyle = '#000'
        ctx.fillRect(r.x, r.y, r.width, r.height)
        ctx.filter = `blur(${strength.sigma}px)`
        ctx.drawImage(source, 0, 0)
      }
      ctx.restore()
    }
  }

  // Copy of `src` with only the channels selected by `mask` (multiply blend).
  private channel(src: HTMLCanvasElement, mask: string, slot: 0 | 1): HTMLCanvasElement {
    let c = slot === 0 ? this.chanR : this.chanC
    if (!c) {
      c = document.createElement('canvas')
      if (slot === 0) this.chanR = c
      else this.chanC = c
    }
    if (c.width !== src.width) c.width = src.width
    if (c.height !== src.height) c.height = src.height
    const cx = c.getContext('2d')!
    cx.globalCompositeOperation = 'source-over'
    cx.drawImage(src, 0, 0)
    cx.globalCompositeOperation = 'multiply'
    cx.fillStyle = mask
    cx.fillRect(0, 0, c.width, c.height)
    return c
  }

  private drawText(playhead: number): void {
    const { ctx, canvas, doc } = this
    if (!ctx || !canvas || !doc) return

    for (const { clip } of visibleSubtitleLayers(doc, playhead)) {
      const s = clip.style
      const { alpha, scale, typewriter, px, py, lineHeight } = textLayerPose(clip, playhead, canvas)

      ctx.save()
      ctx.globalAlpha = alpha
      if (scale !== 1) {
        ctx.translate(px, py)
        ctx.scale(scale, scale)
        ctx.translate(-px, -py)
      }
      const lines = textLayerLines(clip, canvas.width, typewriter, ctx)
      ctx.textAlign = s.align
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.miterLimit = 2

      const totalHeight = lineHeight * lines.length

      // Resolve outline/shadow with sensible defaults: if the user dialed in a
      // width or blur but never picked a color, fall back to black instead of
      // silently rendering nothing.
      const outlineW = s.outlineWidth ?? 0
      const outlineColor = outlineW > 0 ? (s.outlineColor ?? '#000000') : null
      const shBlur = s.shadowBlur ?? 0
      const shX = s.shadowOffsetX ?? 0
      const shY = s.shadowOffsetY ?? 0
      const hasShadow = shBlur > 0 || shX !== 0 || shY !== 0
      const shColor = hasShadow ? (s.shadowColor ?? '#000000') : null

      lines.forEach((line, i) => {
        const ly = py - totalHeight / 2 + lineHeight * (i + 0.5)

        // Background box
        if (s.background) {
          const w = ctx.measureText(line).width
          const pad = s.fontSize * 0.25
          let bx = px - pad
          if (s.align === 'center') bx = px - w / 2 - pad
          else if (s.align === 'right') bx = px - w - pad
          ctx.fillStyle = s.background
          ctx.fillRect(bx, ly - lineHeight / 2, w + pad * 2, lineHeight)
        }

        // Outline pass — shadow rides along here so it sits behind everything
        if (outlineColor) {
          if (shColor) {
            ctx.shadowColor = shColor
            ctx.shadowBlur = shBlur
            ctx.shadowOffsetX = shX
            ctx.shadowOffsetY = shY
          } else {
            ctx.shadowColor = 'transparent'
            ctx.shadowBlur = 0
            ctx.shadowOffsetX = 0
            ctx.shadowOffsetY = 0
          }
          ctx.strokeStyle = outlineColor
          ctx.lineWidth = outlineW * 2 // half is clipped by the fill on top
          ctx.strokeText(line, px, ly)
        } else if (shColor) {
          // No outline — drop the shadow on the fill instead
          ctx.shadowColor = shColor
          ctx.shadowBlur = shBlur
          ctx.shadowOffsetX = shX
          ctx.shadowOffsetY = shY
        }

        // Fill pass — clear shadow if outline already carried it (avoid double)
        if (outlineColor) {
          ctx.shadowColor = 'transparent'
          ctx.shadowBlur = 0
          ctx.shadowOffsetX = 0
          ctx.shadowOffsetY = 0
        }
        ctx.fillStyle = s.color
        ctx.fillText(line, px, ly)
      })

      ctx.restore()
    }
  }

  dispose(): void {
    this.gamma.dispose()
    this.playing = false
    cancelAnimationFrame(this.raf)
    for (const v of this.videos.values()) { v.dataset.disposed = 'true'; v.pause(); v.removeAttribute('src'); v.load() }
    this.videos.clear()
    for (const img of this.images.values()) img.src = ''
    this.images.clear()
    for (const a of this.audios.values()) a.src = ''
    this.audios.clear()
    for (const key of [...this.audioGraphs.keys()]) this.removeAudioGraph(key)
    void this.audioContext?.close()
    this.audioContext = null
  }
}
