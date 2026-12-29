import { popPoints } from '@shared/document/clip-pop'
import { exportSize } from '@shared/export-size'
import type {
  ProjectDocument,
  VideoTrack,
  AudioTrack,
  AudioClip,
  VideoClip,
  ClipTransform,
  Asset,
  FileAsset,
  Keyframe,
  EffectTrack,
  AudioProcessing,
  ScalarKeyframe,
  TrackState
} from '@shared/types/document'
import { projectDuration, clipTimelineDuration, clipSpeed } from '@shared/document/ops'
import { piecewiseExpr, varies, type SampledProps } from '@shared/document/keyframes'
import { isStillAsset } from '@shared/document/visual-source'
import { compareTimelineEffects, effectExprs, effectIntensityExpr, isPixelEffect, pixelEffectFilter, programFades, vignetteAlphaExpr } from '@shared/document/effects'
import { dbToGain } from '@shared/document/audio'
import { maskFilters } from './mask-filters'
import { SOURCE_AUDIO_CLOCK } from './audio-clock'
import { videoGamma } from '@shared/document/color'
import { dissolvePreroll, videoDuration, videoSpeed } from '@shared/document/video-timing'

// ffmpeg's atempo only accepts 0.5–2 per instance; chain them for the rest.
function atempoChain(speed: number): string {
  if (speed === 1) return ''
  let s = speed
  const parts: string[] = []
  while (s > 2) {
    parts.push('atempo=2')
    s /= 2
  }
  while (s < 0.5) {
    parts.push('atempo=0.5')
    s *= 2
  }
  if (s !== 1) parts.push(`atempo=${Number(s.toFixed(6))}`)
  return `,${parts.join(',')}`
}

function setptsFor(speed: number, offsetSeconds?: number): string {
  const base = speed !== 1 ? `setpts=(PTS-STARTPTS)/${speed}` : 'setpts=PTS-STARTPTS'
  return offsetSeconds !== undefined ? `${base}+${offsetSeconds}/TB` : base
}

function volumeExpression(keyframes: ScalarKeyframe[] | undefined, fallback: number): string {
  if (!keyframes?.length) return String(Number(fallback.toFixed(6)))
  return piecewiseExpr(keyframes.map((point) => ({ t: point.t, v: point.value })))
}

// Audio cleanup/mix chain shared by embedded video audio and dedicated audio
// clips. All time-based automation is evaluated after atempo, in timeline time.
function audioProcessingChain(
  processing: AudioProcessing | undefined,
  keyframes: ScalarKeyframe[] | undefined,
  baseVolume: number,
  track: Pick<TrackState, 'gain' | 'pan'> | undefined
): string {
  let chain = ''
  const noise = Math.max(0, Math.min(1, processing?.noiseReduction ?? 0))
  if (noise > 0) {
    const reduction = Number((5 + noise * 25).toFixed(2))
    const highpass = Math.round(55 + noise * 165)
    chain += `,highpass=f=${highpass},afftdn=nr=${reduction}:tn=1`
  }
  const eq = processing?.equalizer
  if (eq) {
    if (eq.low) chain += `,equalizer=f=100:t=q:w=1:g=${eq.low}`
    if (eq.mid) chain += `,equalizer=f=1000:t=q:w=1:g=${eq.mid}`
    if (eq.high) chain += `,equalizer=f=10000:t=q:w=1:g=${eq.high}`
  }
  const compressor = processing?.compressor
  if (compressor?.enabled) {
    chain +=
      `,acompressor=threshold=${Number(dbToGain(compressor.thresholdDb).toFixed(6))}` +
      `:ratio=${compressor.ratio}:attack=${compressor.attackMs}:release=${compressor.releaseMs}` +
      `:makeup=${Number(dbToGain(compressor.makeupDb).toFixed(6))}`
  }
  if (processing?.normalize) {
    chain += `,loudnorm=I=${processing.targetLufs ?? -14}:TP=-1.5:LRA=11`
  }
  const trackGain = Math.max(0, track?.gain ?? 1)
  if (keyframes?.length) {
    const volume = volumeExpression(keyframes, baseVolume)
    chain += `,volume='(${volume})*${Number(trackGain.toFixed(6))}':eval=frame`
  } else {
    const staticGain = Number((baseVolume * trackGain).toFixed(6))
    if (staticGain !== 1) chain += `,volume=${staticGain}`
  }
  const pan = Math.max(-1, Math.min(1, (processing?.pan ?? 0) + (track?.pan ?? 0)))
  if (Math.abs(pan) > 1e-4) chain += `,stereotools=balance_out=${Number(pan.toFixed(4))}`
  return chain
}

// A transform worth compiling for — identity transforms keep the simpler
// (and concat-friendly) scale+pad chain.
function activeTransform(clip: VideoClip): ClipTransform | null {
  const t = clip.transform
  if (!t) return null
  if (t.x === 0 && t.y === 0 && t.scale === 1 && t.rotation === 0) return null
  return t
}

function signedOffset(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`
}

function rotateFilter(degrees: number): string {
  const rad = Number(((degrees * Math.PI) / 180).toFixed(6))
  return `rotate=${rad}:ow=rotw(${rad}):oh=roth(${rad}):c=black@0`
}

// Multiply the alpha channel for layer opacity (colorchannelmixer needs RGB).
function alphaChain(opacity: number): string {
  return opacity < 1 ? `,format=rgba,colorchannelmixer=aa=${opacity}` : ''
}

const hasPopIn = (clip: VideoClip): boolean =>
  clip.transitionIn?.type === 'pop' && clip.transitionIn.duration > 0

const hasPopOut = (clip: VideoClip): boolean =>
  clip.transitionOut?.type === 'pop' && clip.transitionOut.duration > 0

function hasPop(clip: VideoClip): boolean {
  return hasPopIn(clip) || hasPopOut(clip)
}

// True when the clip needs the animated (expression-based) chain.
// != null (not !== undefined): agent patches can set effect to JSON null.
function isAnimated(clip: VideoClip): boolean {
  return (
    (clip.keyframes?.length ?? 0) > 0 ||
    clip.effect != null ||
    clip.imageEffect != null ||
    hasPop(clip)
  )
}

function needsAnimationClock(clip: VideoClip): boolean {
  return hasPop(clip) || !!clip.keyframes?.some((k, i, all) => i + 1 < all.length && k.ease !== undefined && k.ease !== 'linear')
}

// Animated video chain: keyframed curves and/or a procedural effect baked
// into filter expressions in output time so they match the preview's
// sampleClipProps + sampleEffect exactly. Filter order matters: rotate runs
// before the animated scale so every filter except the last sees a fixed
// frame size.
function keyframeChain(opts: {
  sourceVideo: string
  filterIndex: number
  fps: number
  clip: VideoClip
  asset: Asset
  base: number // absolute timeline time of the clip's first frame
  W: number
  H: number
  speed: number
}): { chain: string; posX: string; posY: string } {
  const { sourceVideo, clip, asset, base, W, H, speed } = opts
  // No keyframes (effect-only clip) → one synthetic keyframe from the static
  // transform, so every curve below degenerates to a constant.
  const kfs: Keyframe[] =
    clip.keyframes && clip.keyframes.length > 0
      ? clip.keyframes
      : [
          {
            t: 0,
            x: clip.transform?.x ?? 0,
            y: clip.transform?.y ?? 0,
            scale: clip.transform?.scale ?? 1,
            rotation: clip.transform?.rotation ?? 0,
            opacity: clip.opacity ?? 1
          }
        ]
  const pts = (prop: keyof SampledProps, map: (v: number) => number = (v) => v) =>
    kfs.map((k) => ({ t: base + k.t, v: map(k[prop]), ease: k.ease }))

  const fmtN = (v: number): string => String(Number(v.toFixed(6)))
  const dur = (clip.outPoint - clip.inPoint) / speed
  const tc = base === 0 ? 't' : `(t-${fmtN(base)})`
  const eff = clip.effect ? effectExprs(clip.effect, tc, dur, H) : {}

  // Evaluate pop and eased scale, rotation and alpha on the canvas clock, even when
  // the source has fewer frames. Keep the original graph for linear clips.
  const clock = needsAnimationClock(clip) ? `,fps=${opts.fps}:eof_action=pass` : ''
  let chain = `${sourceVideo}${clock}${adjustChain(clip)},format=yuva420p`
  if (clip.imageEffect) {
    const filter = pixelEffectFilter(clip.imageEffect, base, base + dur, H, opts.filterIndex)
    if (filter) chain += `,${filter},format=yuva420p`
  }
  if (clip.crop) chain += `,scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1`

  if (varies(kfs, 'rotation') || kfs[0].rotation !== 0 || eff.rot) {
    let rad = piecewiseExpr(pts('rotation', (d) => (d * Math.PI) / 180))
    if (eff.rot) rad = `(${rad})+(${eff.rot})*${fmtN(Math.PI / 180)}`
    chain += `,rotate=a='${rad}':ow='hypot(iw,ih)':oh='hypot(iw,ih)':c=black@0`
  }

  // Fit factor from the source dims (constant), times the animated scale.
  // The iw-relative form also keeps rotated bounding boxes proportional
  // (rotate runs first, so iw is the bbox — uniform scaling either way).
  const w0 = asset.type === 'color' ? W : asset.width || W
  const h0 = asset.type === 'color' ? H : asset.height || H
  const fit = clip.crop ? 1 : Math.min(W / w0, H / h0)
  const pops = popPoints(clip, dur, opts.fps).map((p) => ({ ...p, t: base + p.t }))
  const scaleAnimated = pops.length > 0 || varies(kfs, 'scale') || eff.scale !== undefined
  let s = varies(kfs, 'scale')
    ? piecewiseExpr(pts('scale', (v) => v * fit))
    : String(Number((kfs[0].scale * fit).toFixed(6)))
  if (pops.length) s = `(${s})*(${piecewiseExpr(pops)})`
  if (eff.scale) s = `(${s})*(${eff.scale})`
  chain += `,scale=w='max(2,trunc(iw*(${s})/2)*2)':h='max(2,trunc(ih*(${s})/2)*2)'${scaleAnimated ? ':eval=frame' : ''}`

  if (varies(kfs, 'opacity')) {
    const o = piecewiseExpr(pts('opacity'), 'T')
    chain += `,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${o})'`
  } else if (kfs[0].opacity < 1) {
    chain += alphaChain(kfs[0].opacity)
  }

  let xExpr = piecewiseExpr(pts('x'))
  let yExpr = piecewiseExpr(pts('y'))
  if (eff.dx) xExpr = `(${xExpr})+(${eff.dx})`
  if (eff.dy) yExpr = `(${yExpr})+(${eff.dy})`
  const posX = `'(W-w)/2+${xExpr}'`
  const posY = `'(H-h)/2+${yExpr}'`
  return { chain, posX, posY }
}

// BT.2020 primaries alone also occur in SDR material.
export function isHdrAsset(asset: Asset): asset is FileAsset & { colorTransfer: 'smpte2084' | 'arib-std-b67' } {
  return asset.type === 'video' && (asset.colorTransfer === 'smpte2084' || asset.colorTransfer === 'arib-std-b67')
}

// eq-based color adjustments. Stored as offsets (brightness/contrast 0 =
// unchanged, saturation 1 = unchanged); eq contrast/saturation are
// multiplicative so contrast maps to 1+c. The preview's CSS filters are
// multiplicative for brightness too, so very large values can drift slightly.
function adjustChain(clip: VideoClip): string {
  const a = clip.adjust
  let chain = ''
  if (clip.stabilization?.enabled) {
    const radius = Math.max(
      16,
      Math.min(64, Math.round((16 + Math.max(0, Math.min(1, clip.stabilization.strength)) * 48) / 16) * 16)
    )
    const blocksize = clip.stabilization.smoothing >= 0.66 ? 32 : clip.stabilization.smoothing >= 0.33 ? 16 : 8
    chain += `,deshake=rx=${radius}:ry=${radius}:blocksize=${blocksize}:edge=mirror`
  }
  if (!a) return chain
  const exposure = Math.max(-3, Math.min(3, a.exposure ?? 0))
  const b = Math.max(-1, Math.min(1, (a.brightness ?? 0) + (Math.pow(2, exposure) - 1) * 0.25))
  const c = a.contrast ?? 0
  const s = a.saturation ?? 1
  const gamma = videoGamma(a.gamma)
  if (b !== 0 || c !== 0 || s !== 1 || gamma !== 1) {
    chain += `,eq=brightness=${Number(b.toFixed(4))}:contrast=${Number((1 + c).toFixed(4))}:saturation=${s}:gamma=${gamma}`
  }
  const temperature = Math.max(-1, Math.min(1, a.temperature ?? 0))
  const tint = Math.max(-1, Math.min(1, a.tint ?? 0))
  if (temperature !== 0 || tint !== 0) {
    chain +=
      `,colorbalance=rs=${Number((temperature * 0.3).toFixed(4))}` +
      `:bs=${Number((-temperature * 0.3).toFixed(4))}` +
      `:gm=${Number((-tint * 0.22).toFixed(4))}` +
      `:rm=${Number((tint * 0.11).toFixed(4))}:bm=${Number((tint * 0.11).toFixed(4))}`
  }
  if (a.vibrance) chain += `,vibrance=intensity=${Number(a.vibrance.toFixed(4))}`
  if (a.curves) {
    const clamp = (value: number): number => Math.max(0, Math.min(1, value))
    let shadows = clamp(0.25 + a.curves.shadows * 0.2)
    let midtones = clamp(0.5 + a.curves.midtones * 0.2)
    let highlights = clamp(0.75 + a.curves.highlights * 0.2)
    shadows = Math.min(shadows, 0.48)
    midtones = Math.max(shadows + 0.01, Math.min(midtones, 0.74))
    highlights = Math.max(midtones + 0.01, highlights)
    chain += `,curves=master='0/0 0.25/${shadows.toFixed(4)} 0.5/${midtones.toFixed(4)} 0.75/${highlights.toFixed(4)} 1/1'`
  }
  if (a.lutPath) {
    if (/^lut-\d+\.cube$/.test(a.lutPath)) chain += `,lut3d=file=${a.lutPath}`
  }
  return chain
}

export interface ExportOptions {
  encoder?: 'auto' | 'software' | 'nvenc'
  threads?: number
  filterThreads?: number
  outPath: string
  // Relative filename of an ASS subtitle file placed in ffmpeg's working dir.
  // Using a relative name avoids Windows filtergraph path-escaping pain.
  assFileName?: string
  // Relative directory (under ffmpeg's cwd) holding TTF/OTF fonts for libass to
  // resolve. Relative for the same escaping reason as assFileName.
  fontsDir?: string
  crf?: number // x264 quality (lower = better); default 23
  encodePreset?: string // x264 preset; default veryfast
  scalePercent?: number // output resolution as % of canvas; default 100
  fps?: number // output frame rate; default canvas fps
  // Optional true-peak safety stage on the final master. Disabled by default
  // so existing projects retain byte-for-byte filtergraph behaviour.
  masterLimiter?: boolean | MasterLimiterSettings
  programLoudness?: boolean | ProgramLoudnessSettings
}

export interface LoudnormMeasured {
  input_i: number
  input_lra: number
  input_tp: number
  input_thresh: number
  target_offset: number
}

export interface ProgramLoudnessSettings {
  targetI?: number
  targetTp?: number
  targetLra?: number
  measured?: LoudnormMeasured
}

export function loudnormFilter(settings: ProgramLoudnessSettings = {}): string {
  const { targetI = -14, targetTp = -1.5, targetLra = 11, measured } = settings
  const filter = `loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}`
  if (!measured) return filter
  return filter + `:measured_I=${measured.input_i}:measured_LRA=${measured.input_lra}` +
    `:measured_TP=${measured.input_tp}:measured_thresh=${measured.input_thresh}` +
    `:offset=${measured.target_offset}:linear=true`
}

// FFmpeg prints decimal strings and, for silence, "-inf" / "inf". Keep
// whatever is finite (e.g. a short clip can have a peak but no integrated I).
export function readLoudnormStats(stderr: string): Partial<LoudnormMeasured> | undefined {
  const block = stderr.match(/\{\s*"input_i"\s*:[^{}]*\}/g)?.at(-1)
  if (!block) return
  const values = JSON.parse(block)
  const result: Partial<LoudnormMeasured> = {}
  for (const field of ['input_i', 'input_lra', 'input_tp', 'input_thresh', 'target_offset'] as const) {
    const number = Number(values[field])
    if (Number.isFinite(number)) result[field] = number
  }
  return result
}

export interface MasterLimiterSettings {
  ceilingDb?: number // -12..0 dBFS; default -1
  attackMs?: number // 0.1..80; default 5
  releaseMs?: number // 1..8000; default 50
}

// User-facing export settings (subset of ExportOptions the renderer chooses).
export interface ExportSettings {
  encoder?: 'auto' | 'software' | 'nvenc'
  resourceMode?: 'balanced' | 'performance'
  crf?: number
  encodePreset?: string
  scalePercent?: number
  fps?: number
  masterLimiter?: boolean | MasterLimiterSettings
  programLoudness?: boolean | ProgramLoudnessSettings
}

interface CompiledExport {
  argsBeforeGraph: string[]
  filterGraph: string
  argsAfterGraph: string[]
  mediaPaths: string[]
  measurement?: { filterGraph: string; argsAfterGraph: string[] }
}

export function compileExport(doc: ProjectDocument, opts: ExportOptions): string[] {
  const { argsBeforeGraph, filterGraph, argsAfterGraph } = compileExportPlan(doc, opts)
  return [...argsBeforeGraph, '-filter_complex', filterGraph, ...argsAfterGraph]
}

// Pure: turns the timeline document into an FFmpeg plan.
// Compose visible tracks in stacking order, mix audio and burn subtitles.
export function compileExportPlan(doc: ProjectDocument, opts: ExportOptions): CompiledExport {
  const { width: W, height: H, fps } = doc.canvas

  const videoTracks = doc.tracks.filter(
    (t): t is VideoTrack => t.kind === 'video' && !t.hidden
  )
  const audioTracks = doc.tracks.filter(
    (t): t is AudioTrack => t.kind === 'audio' && !t.hidden && !t.muted
  )

  const assetById = new Map(doc.assets.map((a) => [a.id, a]))

  const layers = videoTracks.map(track => ({
    track,
    clips: track.clips.filter(clip => clip.multicam?.active !== false && assetById.has(clip.assetId))
  }))
  const allVideo = layers.flatMap(layer => layer.clips)
  const assetFor = (clip: VideoClip | AudioClip): Asset => assetById.get(clip.assetId)!
  const videoEnd = (clip: VideoClip): number => clip.start + videoDuration(clip, assetFor(clip).type)
  const base = [...(layers[0]?.clips ?? [])].sort((a, b) => a.start - b.start)
  // A non-overlapping bottom track can be compiled into one concat stream
  // with black filler. This avoids a chain of full-program overlays on long
  // timelines. All other tracks composite directly onto that black program.
  const useBaseConcat = base.every((clip, index) => index === 0 ||
    videoEnd(base[index - 1]) - clip.start < 1e-6)
  const videoClips = useBaseConcat ? base : []
  const overlayLayers = useBaseConcat ? layers.slice(1) : layers
  const overlayClips = overlayLayers.flatMap(layer => layer.clips)
  const prerolls = new Map(allVideo.map(clip => [clip.id, dissolvePreroll(clip, assetFor(clip).type)]))
  const audioClips = audioTracks
    .flatMap((t) => t.clips)
    .filter((c) => !c.muted && c.multicam?.active !== false && assetById.has(c.assetId))

  for (const clip of allVideo) {
    const scales = [clip.transform?.scale ?? 1, ...(clip.keyframes ?? []).map((frame) => frame.scale)]
    if (scales.some((scale) => !Number.isFinite(scale) || scale <= 0)) {
      throw new Error(`Invalid transform scale for clip ${clip.id}: scale must be greater than 0.`)
    }
  }

  const total = projectDuration(doc)
  if (total <= 0) throw new Error('Nothing to export: add a clip to the timeline.')
  const timelineFrame = (time: number): number => Math.ceil(time * fps - 1e-7)
  const timelineSample = (time: number): number => Math.round(time * 44100)
  const frameCount = (clip: VideoClip): number => timelineFrame(videoEnd(clip)) - timelineFrame(clip.start)

  const owners = new Map(layers.flatMap(({ track, clips }) => clips.map(clip => [clip.id, track] as const)))
  const ownerTrackFor = (clip: VideoClip): VideoTrack | undefined => owners.get(clip.id)
  const usesClipAudio = (clip: VideoClip, asset: Asset): boolean => {
    const clipVolume = clip.volume ?? 1
    return asset.type === 'video' && clip.freezeFrame === undefined && asset.hasAudio === true && !clip.muted && !ownerTrackFor(clip)?.muted &&
      (clipVolume > 0 || clip.volumeKeyframes?.some((point) => point.value > 0) === true)
  }

  // One demuxer input per unique source. A source stream can only feed one
  // filter pad directly, so repeated uses are explicitly split/asplit below.
  // This materially lowers open handles and decoder/demuxer overhead on edits
  // made from many cuts of the same long recording.
  type InputStream = 'v' | 'a'
  interface InputEntry {
    asset: FileAsset
    index: number
    videoUses: number
    audioUses: number
    imageDuration: number
    nextVideo: number
    nextAudio: number
  }
  const inputEntries = new Map<string, InputEntry>()
  const inputKey = (asset: FileAsset): string => {
    const path = process.platform === 'win32' ? asset.path.replace(/\\/g, '/').toLowerCase() : asset.path
    return `${asset.type === 'image' ? 'image' : 'media'}:${path}`
  }
  // Seek the demuxer before decoding long recordings. Rebase source trims only;
  // timeline positions, keyframes and audio/video relationships stay unchanged.
  const sourceWindows = new Map<string, { start: number; end: number; needsPreviousFrame: boolean }>()
  for (const clip of [...videoClips, ...overlayClips, ...audioClips]) {
    const asset = assetById.get(clip.assetId)!
    if (asset.type === 'image' || asset.type === 'color') continue
    const key = inputKey(asset)
    const frozen = (clip as VideoClip).freezeFrame
    const start = frozen === undefined ? Math.floor(prerolls.get(clip.id)?.sourceStart ?? clip.inPoint)
      : Math.max(0, Math.floor(frozen) - 2)
    const end = frozen === undefined ? clip.outPoint : frozen + 1
    const previous = sourceWindows.get(key)
    sourceWindows.set(key, {
      start: Math.min(start, previous?.start ?? Infinity),
      end: Math.max(end, previous?.end ?? 0),
      needsPreviousFrame: frozen !== undefined || previous?.needsPreviousFrame === true
    })
  }
  const rebaseSources = <T extends VideoClip | AudioClip>(clips: T[]): void => {
    for (let index = 0; index < clips.length; index++) {
      const clip = clips[index]
      const asset = assetFor(clip)
      if (asset.type === 'color' || (clip as VideoClip).freezeFrame !== undefined) continue
      const offset = sourceWindows.get(inputKey(asset))?.start ?? 0
      if (offset > 0) clips[index] = { ...clip, inPoint: clip.inPoint - offset, outPoint: clip.outPoint - offset }
    }
  }
  rebaseSources(videoClips)
  rebaseSources(overlayClips)
  rebaseSources(audioClips)
  const rebasedById = new Map([...videoClips, ...overlayClips].map(clip => [clip.id, clip]))
  const registerInputUse = (asset: Asset, stream: InputStream, imageDuration = 0): void => {
    if (asset.type === 'color') return
    const key = inputKey(asset)
    let entry = inputEntries.get(key)
    if (!entry) {
      entry = {
        asset,
        index: inputEntries.size,
        videoUses: 0,
        audioUses: 0,
        imageDuration: 0,
        nextVideo: 0,
        nextAudio: 0
      }
      inputEntries.set(key, entry)
    }
    if (stream === 'v') entry.videoUses++
    else entry.audioUses++
    if (asset.type === 'image') entry.imageDuration = Math.max(entry.imageDuration, imageDuration)
  }

  // Keep primary media first, then overlay media, handles and dedicated audio.
  for (const clip of videoClips) {
    const asset = assetFor(clip)
    if (frameCount(clip) > 0) registerInputUse(asset, 'v', videoDuration(clip, asset.type))
    if (usesClipAudio(clip, asset)) registerInputUse(asset, 'a')
  }
  for (const clip of overlayClips) {
    const asset = assetFor(clip)
    registerInputUse(asset, 'v', videoDuration(clip, asset.type))
    if (usesClipAudio(clip, asset)) registerInputUse(asset, 'a')
  }
  for (const clip of allVideo) {
    const pre = prerolls.get(clip.id)
    if (!pre) continue
    const asset = assetFor(clip)
    registerInputUse(asset, 'v', pre.end - pre.start)
    if (usesClipAudio(clip, asset) && clip.inPoint > pre.sourceStart) registerInputUse(asset, 'a')
  }
  for (const clip of audioClips) registerInputUse(assetById.get(clip.assetId)!, 'a')

  const inputArgs: string[] = []
  const filters: string[] = []
  const loudness = opts.programLoudness === true ? {} : opts.programLoudness
  // Collect exactly the same input clocks, trims, fades and mix for pass one.
  // Preserve interleaved A/V filter order in the regular export graph.
  const audioFilters = loudness && !loudness.measured ? [] as string[] : undefined
  const addAudioFilter = (filter: string): void => {
    filters.push(filter)
    audioFilters?.push(filter)
  }
  for (const entry of inputEntries.values()) {
    if (opts.threads) inputArgs.push('-threads', String(Math.max(1, Math.min(4, Math.floor(opts.threads / Math.max(1, inputEntries.size))))))
    if (entry.asset.type === 'image') {
      inputArgs.push('-i', entry.asset.path)
      // Loop the decoded still so even a single-frame GIF named .png works.
      // FFmpeg autodetects its demuxer, which has different input options.
      const output = entry.videoUses > 1 ? `[still${entry.index}]` : `[src${entry.index}v0]`
      filters.push(
        `[${entry.index}:v]trim=end_frame=1,loop=loop=-1:size=1:start=0,settb=1/${fps},` +
        `setpts=N,trim=duration=${entry.imageDuration}${output}`
      )
    } else {
      const window = sourceWindows.get(inputKey(entry.asset))
      if (window?.start) {
        inputArgs.push('-ss', String(window.start))
        // Keep the previous keyframe available for sparse video timestamps.
        if (window.needsPreviousFrame) inputArgs.push('-noaccurate_seek')
      }
      // With a non-accurate seek, input -t counts preroll before the seek
      // position. Let the filter trims stop decoding once they have the frames.
      if (window && !(window.start && window.needsPreviousFrame)) {
        inputArgs.push('-t', String(window.end - window.start + 0.1))
      }
      inputArgs.push('-i', entry.asset.path)
    }
    if (entry.videoUses > 1) {
      const labels = Array.from({ length: entry.videoUses }, (_, index) => `[src${entry.index}v${index}]`).join('')
      const input = entry.asset.type === 'image' ? `[still${entry.index}]` : `[${entry.index}:v]`
      filters.push(`${input}split=${entry.videoUses}${labels}`)
    }
    if (entry.audioUses > 0) {
      const labels = Array.from({ length: entry.audioUses }, (_, index) => `[src${entry.index}a${index}]`).join('')
      const split = entry.audioUses > 1 ? `,asplit=${entry.audioUses}` : ''
      addAudioFilter(`[${entry.index}:a]${SOURCE_AUDIO_CLOCK}${split}${labels}`)
    }
  }
  const takeInput = (asset: Asset, stream: InputStream): string => {
    if (asset.type === 'color') throw new Error('A solid color has no file streams')
    const entry = inputEntries.get(inputKey(asset))
    if (!entry) throw new Error(`Internal export error: unregistered input ${asset.path}`)
    if (stream === 'a') return `[src${entry.index}a${entry.nextAudio++}]`
    if (entry.videoUses === 1 && asset.type !== 'image') return `[${entry.index}:v]`
    return `[src${entry.index}v${entry.nextVideo++}]`
  }

  const sourceOffset = (asset: Asset): number =>
    asset.type === 'color' ? 0 : sourceWindows.get(inputKey(asset))?.start ?? 0

  let convertedHdr = false
  const prepVideo = (
    clip: VideoClip,
    asset: Asset,
    range: { inPoint: number; outPoint: number },
    setpts: string
  ): string => {
    const duration = range.outPoint - range.inPoint
    let chain: string
    if (asset.type === 'color') {
      const color = clip.color ?? asset.color
      chain = `color=c=0x${color.slice(1)}:s=${W}x${H}:r=${fps},format=rgb24,trim=duration=${duration}`
    } else if (clip.freezeFrame !== undefined) {
      const target = clip.freezeFrame - sourceOffset(asset)
      // Shifting before rounding UP maps the last source frame at or before
      // the requested instant to output frame zero. Clone only that frame.
      chain = `${takeInput(asset, 'v')}settb=AVTB,setpts=PTS-(${target})/TB,` +
        `fps=fps=${fps}:start_time=0:round=up:eof_action=pass,trim=end_frame=1,` +
        `tpad=stop_mode=clone:stop_duration=${duration},trim=duration=${duration}`
    } else {
      chain = `${takeInput(asset, 'v')}trim=start=${range.inPoint}:end=${range.outPoint}`
    }
    chain += ',' + setpts
    if (isHdrAsset(asset)) {
      convertedHdr = true
      // Keep the decoded gamut and matrix when known. Transfer-only HDR
      // needs explicit defaults or zscale cannot find a conversion path.
      chain += `,setparams=color_trc=${asset.colorTransfer}`
      if (!asset.colorPrimaries) chain += ':color_primaries=bt2020'
      if (!asset.colorSpace) chain += ':colorspace=bt2020nc'
      // Normalize to 100 nits. Map the full PQ (10000) or HLG (1000)
      // range before any SDR adjustments, scaling or compositing.
      const peak = asset.colorTransfer === 'smpte2084' ? 100 : 10
      chain += ',zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709' +
        `,tonemap=tonemap=hable:desat=0:peak=${peak},zscale=t=bt709:m=bt709:r=tv,format=yuv420p`
    }
    if (clip.crop) {
      const { x, y, width, height } = clip.crop
      const left = `floor(iw*${x})`
      const top = `floor(ih*${y})`
      chain += `,crop=w='max(1,floor(iw*${x + width})-${left})':h='max(1,floor(ih*${y + height})-${top})'` +
        `:x='${left}':y='${top}':exact=1,setsar=1`
    }
    return chain
  }

  const args: string[] = ['-y', ...inputArgs]

  // Quantize each absolute timeline boundary once. Concatenating independently
  // rounded A/V segments accumulates drift, since concat advances by whichever
  // stream in the segment is longer.
  const videoSegments: string[] = []
  const audioSegments: string[] = []
  let cursor = 0
  let fillerCount = 0
  // sendcmd targets are graph-wide, including base clips, layers, prerolls and FX.
  let nextFilterIndex = 0

  const pushFiller = (start: number, end: number): void => {
    const g = fillerCount++
    const frames = timelineFrame(end) - timelineFrame(start)
    const samples = timelineSample(end) - timelineSample(start)
    if (frames > 0) {
      filters.push(`color=c=black:s=${W}x${H}:r=${fps},trim=end_frame=${frames},format=yuv420p,setsar=1[vg${g}]`)
      videoSegments.push(`[vg${g}]`)
    }
    if (samples > 0) {
      addAudioFilter(`anullsrc=r=44100:cl=stereo,atrim=end_sample=${samples}[ag${g}]`)
      audioSegments.push(`[ag${g}]`)
    }
  }

  const renderBaseVideo = (clip: VideoClip, asset: Asset, i: number, speed: number, dur: number, frames: number): void => {
    const sourceRange = isStillAsset(asset.type) || clip.freezeFrame !== undefined ? { inPoint: 0, outPoint: dur } : clip
    const videoSource = prepVideo(clip, asset, sourceRange, setptsFor(speed))
    const t = activeTransform(clip)
    const opacity = clip.opacity ?? 1
    // Only 'fade' transitions darken the clip itself; 'dissolve' is rendered
    // as a pre-roll overlay over the previous program content (see below).
    let fades = ''
    if (clip.transitionIn?.type === 'fade') {
      fades += `,fade=t=in:st=0:d=${clip.transitionIn.duration}`
    }
    if (clip.transitionOut?.type === 'fade') {
      const st = Math.max(0, dur - clip.transitionOut.duration)
      fades += `,fade=t=out:st=${st}:d=${clip.transitionOut.duration}`
    }
    // Resampling after shortest=1 can drop the final animated frame and
    // make tpad repeat the previous pose. Pop and eased clips already run at fps.
    const clock = needsAnimationClock(clip) ? '' : `fps=${fps}:eof_action=pass,`
    const tail = `${clock}tpad=stop_mode=clone:stop=${frames},trim=end_frame=${frames}${fades}[v${i}]`
    if (isAnimated(clip)) {
      // Let the black canvas reach the closing frame even if the source
      // ends early. Gate the zero-scale poses by exact segment frame index.
      const pop = hasPop(clip) && frames > 1
      const first = hasPopIn(clip) ? 1 : 0
      const last = frames - (hasPopOut(clip) ? 2 : 1)
      const overlayTiming = pop ? `enable='between(n,${first},${last})'` : 'shortest=1'
      // Keyframed base clip: animated chain composited over black. Frames
      // here run in segment-local time (concat shifts them later), so the
      // expressions are clip-relative (base 0).
      const kc = keyframeChain({
        sourceVideo: videoSource,
        filterIndex: nextFilterIndex++,
        fps,
        clip,
        asset,
        base: 0,
        W,
        H,
        speed
      })
      filters.push(`${kc.chain}[fg${i}]`)
      const canvasTrim = pop ? `trim=end_frame=${frames},` : ''
      filters.push(`color=c=black:s=${W}x${H}:r=${fps},${canvasTrim}format=yuv420p,setsar=1[cb${i}]`)
      filters.push(
        `[cb${i}][fg${i}]overlay=x=${kc.posX}:y=${kc.posY}:${overlayTiming},` +
          `format=yuv420p,${tail}`
      )
    } else if (t || opacity < 1 || isStillAsset(asset.type)) {
      // Transformed/translucent base clip: scale (and rotate) the frame, then
      // composite it onto a black canvas — padding can't place it off-center
      // and a plain chain has no alpha to attenuate.
      let fg =
        `${videoSource}${adjustChain(clip)},` +
        `scale=${Math.max(2, Math.round(W * (t?.scale ?? 1)))}:${Math.max(2, Math.round(H * (t?.scale ?? 1)))}:force_original_aspect_ratio=decrease,` +
        `setsar=1,format=yuva420p`
      if (t && t.rotation !== 0) fg += `,${rotateFilter(t.rotation)}`
      fg += alphaChain(opacity)
      filters.push(`${fg}[fg${i}]`)
      filters.push(`color=c=black:s=${W}x${H}:r=${fps},format=yuv420p,setsar=1[cb${i}]`)
      filters.push(
        `[cb${i}][fg${i}]overlay=(W-w)/2${signedOffset(t?.x ?? 0)}:(H-h)/2${signedOffset(t?.y ?? 0)}:shortest=1,` +
          `format=yuv420p,${tail}`
      )
    } else {
      const vChain =
        `${videoSource}${adjustChain(clip)},` +
        `scale=${W}:${H}:force_original_aspect_ratio=decrease,` +
        `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,${tail}`
      filters.push(vChain)
    }
    videoSegments.push(`[v${i}]`)
  }

  videoClips.forEach((clip, i) => {
    if (clip.start > cursor) pushFiller(cursor, clip.start)
    const asset = assetFor(clip)
    const speed = videoSpeed(clip, asset.type)
    const dur = videoDuration(clip, asset.type)
    const end = clip.start + dur
    const frames = frameCount(clip)
    if (frames > 0) renderBaseVideo(clip, asset, i, speed, dur, frames)

    const samples = timelineSample(end) - timelineSample(clip.start)
    const clipVolume = clip.volume ?? 1
    const ownerTrack = ownerTrackFor(clip)
    if (usesClipAudio(clip, asset)) {
      const audioSource = takeInput(asset, 'a')
      // Normalize rate/layout so concat never sees mismatched audio params
      // (sources may be 48 kHz/mono while filler segments are 44.1 kHz stereo).
      addAudioFilter(
        `${audioSource}atrim=start=${clip.inPoint}:end=${clip.outPoint},asetpts=PTS-STARTPTS` +
          `${atempoChain(speed)}${audioProcessingChain(clip.audio, clip.volumeKeyframes, clipVolume, ownerTrack)},` +
          `aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
          `apad=whole_len=${samples},atrim=end_sample=${samples}[a${i}]`
      )
    } else {
      addAudioFilter(`anullsrc=r=44100:cl=stereo,atrim=end_sample=${samples}[a${i}]`)
    }
    audioSegments.push(`[a${i}]`)
    cursor = end
  })

  if (total > cursor) pushFiller(cursor, total)

  // Concat outputs microsecond timestamps. Use an exact frame clock before
  // compositing so masks at the canvas rate cannot duplicate the last frame.
  filters.push(`${videoSegments.join('')}concat=n=${videoSegments.length}:v=1:a=0,settb=1/${fps},setpts=N[vc]`)
  addAudioFilter(`${audioSegments.join('')}concat=n=${audioSegments.length}:v=0:a=1,asetpts=N/SR/TB[ac]`)

  let vCur = '[vc]'
  const mixLabels: string[] = []

  const window = (start: number, end: number): string => `gte(t,${start})*lt(t,${end})`

  // Both active layers and dissolve handles use the same layer compositor.
  // A handle is drawn above its own track's active clip, below higher tracks.
  function drawLayer(
    clip: VideoClip,
    index: number,
    start: number,
    end: number,
    blockers: VideoClip[],
    pre?: NonNullable<ReturnType<typeof dissolvePreroll>>
  ): void {
    const asset = assetFor(clip)
    const speed = videoSpeed(clip, asset.type)
    const dur = videoDuration(clip, asset.type)
    const still = isStillAsset(asset.type) || clip.freezeFrame !== undefined
    let sourceRange = still ? { inPoint: 0, outPoint: dur } : clip
    let setpts = setptsFor(speed, start)
    if (pre) {
      const inPoint = still ? 0 : pre.sourceStart - sourceOffset(asset)
      // Fetch at least the first source frame when the clip has no handle.
      const outPoint = still ? end - start
        : Math.min(clip.outPoint, Math.max(clip.inPoint, inPoint + 2 * speed / fps))
      sourceRange = { inPoint, outPoint }
      setpts = `${setptsFor(speed)},fps=${fps}`
      if (pre.freezeFor > 0) setpts += `,tpad=start_mode=clone:start_duration=${pre.freezeFor}`
      setpts += `,settb=AVTB,setpts=PTS+${start}/TB`
    }

    const sourceVideo = prepVideo(clip, asset, sourceRange, setpts)
    let chain: string
    let pos: string
    if (isAnimated(clip)) {
      const kc = keyframeChain({ sourceVideo, filterIndex: nextFilterIndex++, fps, clip, asset, base: clip.start, W, H, speed })
      chain = kc.chain
      pos = `x=${kc.posX}:y=${kc.posY}`
    } else {
      const t = activeTransform(clip)
      const scaleW = Math.max(2, Math.round(W * (t?.scale ?? 1)))
      const scaleH = Math.max(2, Math.round(H * (t?.scale ?? 1)))
      chain = `${sourceVideo}${adjustChain(clip)},` +
        `scale=${scaleW}:${scaleH}:force_original_aspect_ratio=decrease,setsar=1,format=yuva420p`
      if (t && t.rotation !== 0) chain += `,${rotateFilter(t.rotation)}`
      chain += alphaChain(clip.opacity ?? 1)
      pos = t ? `(W-w)/2${signedOffset(t.x)}:(H-h)/2${signedOffset(t.y)}` : '(W-w)/2:(H-h)/2'
    }

    if (pre) {
      if (pre.rampStart >= 0) {
        chain += `,fade=t=in:st=${pre.rampStart}:d=${pre.duration}:alpha=1`
      } else {
        // FFmpeg's fade filter cannot start before zero; evaluate the
        // same ramp directly when it was clipped by the timeline origin.
        chain += `,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip((T-(${pre.rampStart}))/${pre.duration},0,1)'`
      }
    } else {
      if (clip.transitionIn?.type === 'fade') {
        chain += `,fade=t=in:st=${start}:d=${clip.transitionIn.duration}:alpha=1`
      }
      if (clip.transitionOut?.type === 'fade') {
        const fadeStart = Math.max(start, end - clip.transitionOut.duration)
        chain += `,fade=t=out:st=${fadeStart}:d=${clip.transitionOut.duration}:alpha=1`
      }
    }
    const enabled = [
      window(
        start + (clip.transitionIn?.type === 'pop' ? 0.5 / fps : 0),
        end - (clip.transitionOut?.type === 'pop' ? 0.95 / fps : 0)
      ),
      ...blockers.map(blocker => `not(${window(blocker.start, videoEnd(blocker))})`)
    ].join('*')
    const foreground = `[${pre ? 'pr' : 'ov'}${index}]`
    const next = `[${pre ? 'vp' : 'vo'}${index}]`
    filters.push(`${chain}${foreground}`)
    filters.push(`${vCur}${foreground}overlay=${pos}:enable='${enabled}'${next}`)
    vCur = next
  }

  function drawPrerolls(clips: VideoClip[]): void {
    for (const original of clips) {
      const pre = prerolls.get(original.id)
      if (!pre) continue
      const clip = rebasedById.get(original.id)!
      const index = drawIndex++
      drawLayer(clip, index, pre.start, pre.end, [], pre)
      const asset = assetFor(clip)
      const preSource = pre.sourceStart - sourceOffset(asset)
      if (!usesClipAudio(clip, asset) || original.inPoint <= pre.sourceStart) continue
      const speed = videoSpeed(clip, asset.type)
      const audioStart = pre.start + pre.freezeFor
      const delayMs = Math.round(audioStart * 1000)
      const gainOffset = (audioStart - pre.rampStart) / pre.duration
      addAudioFilter(
        `${takeInput(asset, 'a')}atrim=start=${preSource}:end=${clip.inPoint},asetpts=PTS-STARTPTS` +
          `${atempoChain(speed)},volume='clip(${gainOffset}+t/${pre.duration},0,1)':eval=frame` +
          `${audioProcessingChain(clip.audio, clip.volumeKeyframes, clip.volume ?? 1, ownerTrackFor(clip))},` +
          `aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[pa${index}]`
      )
      mixLabels.push(`[pa${index}]`)
    }
  }

  let drawIndex = 0
  if (useBaseConcat) drawPrerolls(layers[0]?.clips ?? [])
  for (const layer of overlayLayers) {
    const earlier: VideoClip[] = []
    for (const original of layer.clips) {
      const clip = rebasedById.get(original.id)!
      const asset = assetFor(clip)
      const index = drawIndex++
      const start = clip.start
      const end = videoEnd(clip)
      // Match the preview's first active clip on a track even when an
      // imported timeline contains overlapping entries on that same track.
      const blockers = earlier.filter(item => item.start < end && videoEnd(item) > start)
      drawLayer(clip, index, start, end, blockers)
      earlier.push(clip)

      if (usesClipAudio(clip, asset)) {
        const delayMs = Math.round(start * 1000)
        addAudioFilter(
          `${takeInput(asset, 'a')}atrim=start=${clip.inPoint}:end=${clip.outPoint},asetpts=PTS-STARTPTS` +
            `${atempoChain(videoSpeed(clip, asset.type))}${audioProcessingChain(clip.audio, clip.volumeKeyframes, clip.volume ?? 1, layer.track)},` +
            `aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[oa${index}]`
        )
        mixLabels.push(`[oa${index}]`)
      }
    }
    drawPrerolls(layer.clips)
  }

  // Timeline effect clips: applied to the composited program (text is burned
  // later, so it stays unaffected — same as the preview). Pixel effects are
  // plain filters gated by enable=; motion effects wrap the program in the
  // same animated scale/rotate/overlay chain as clips, with every expression
  // guarded by the same half-open frame range. The concat time base is in
  // microseconds, so a raw timestamp can be just below an exact frame cut.
  const effectClips = doc.tracks
    .filter((t): t is EffectTrack => t.kind === 'effect' && !t.hidden)
    .flatMap((t) => t.clips)
    .filter((c) => timelineFrame(c.end) > timelineFrame(c.start))
    .sort(compareTimelineEffects)
  effectClips.forEach((fx, q) => {
    if (fx.effect.type === 'program-fade') return
    const { start: s, end: e } = fx
    const frame = `round(t*${fps})`
    const g = `gte(${frame},${timelineFrame(s)})*lt(${frame},${timelineFrame(e)})`
    if (fx.effect.region) {
      filters.push(...maskFilters(vCur, q, fx.effect, fx.effect.region, s, doc.canvas, {
        first: timelineFrame(s), end: timelineFrame(e), enabled: g
      }))
      vCur = `[vfx${q}]`
      return
    }
    if (fx.effect.type === 'vignette') {
      // Overlay holds one mask for a static vignette. Animated masks only
      // need to be generated for the frames where the effect is visible.
      const maskTiming = fx.effect.intensityKeyframes?.length
        ? `trim=end_frame=${Math.max(1, timelineFrame(fx.end) - timelineFrame(fx.start))},` +
          `settb=AVTB,setpts=PTS+${timelineFrame(fx.start) / fps}/TB`
        : 'trim=end_frame=1'
      filters.push(
        `color=c=black:s=${W}x${H}:r=${fps},format=yuva420p,${maskTiming},` +
        `geq=lum=16:cb=128:cr=128:a='${vignetteAlphaExpr(fx.effect, fx.start)}'[vigmask${q}]`
      )
      filters.push(`${vCur}[vigmask${q}]overlay=enable='${g}'[vfx${q}]`)
      vCur = `[vfx${q}]`
      return
    }
    if (isPixelEffect(fx.effect.type)) {
      const filter = pixelEffectFilter(fx.effect, s, e, H, nextFilterIndex++, g, `round(T*${fps})/${fps}`)
      if (filter) {
        filters.push(`${vCur}${filter}[vfx${q}]`)
        vCur = `[vfx${q}]`
      }
      return
    }
    const eff = effectExprs(fx.effect, `(${frame}/${fps}-${s})`, e - s, H)
    // Match the black background's exact frame clock. With concat's
    // microsecond time base, overlay=shortest can drop the last frame.
    let chain = `${vCur}settb=1/${fps},setpts=N,format=yuva420p`
    if (eff.rot) {
      const rad = Number((Math.PI / 180).toFixed(6))
      chain += `,rotate=a='((${eff.rot})*${rad})*${g}':ow='hypot(iw,ih)':oh='hypot(iw,ih)':c=black@0`
    }
    if (eff.scale) {
      const sc = `1+((${eff.scale})-1)*${g}`
      chain += `,scale=w='trunc(iw*(${sc})/2)*2':h='trunc(ih*(${sc})/2)*2':eval=frame`
    }
    filters.push(`${chain}[fxf${q}]`)
    filters.push(`color=c=black:s=${W}x${H}:r=${fps},format=yuv420p,setsar=1[fxb${q}]`)
    const px = eff.dx ? `'(W-w)/2+(${eff.dx})*${g}'` : `(W-w)/2`
    const py = eff.dy ? `'(H-h)/2+(${eff.dy})*${g}'` : `(H-h)/2`
    filters.push(`[fxb${q}][fxf${q}]overlay=x=${px}:y=${py}:shortest=1,format=yuv420p[vfx${q}]`)
    vCur = `[vfx${q}]`
  })

  let vOut = vCur
  if (opts.assFileName) {
    const fontsOpt = opts.fontsDir ? `:fontsdir=${opts.fontsDir}` : ''
    filters.push(`${vCur}ass=${opts.assFileName}${fontsOpt}[vsub]`)
    vOut = '[vsub]'
  }
  for (const [i, fade] of programFades(doc).entries()) {
    const elapsed = `(T-(${fade.start}))`
    const alpha = `255*clip(${elapsed}/${fade.end - fade.start},0,1)*(${effectIntensityExpr(fade.effect, elapsed)})`
    filters.push(
      `color=black:s=2x2:r=${fps},trim=duration=${fade.end},format=yuva420p,` +
      `geq=lum=16:cb=128:cr=128:a='${alpha}',scale=${W}:${H}:flags=neighbor,setsar=1[fadeMask${i}]`
    )
    filters.push(`${vOut}[fadeMask${i}]overlay=enable='${window(fade.start, fade.end)}'[fadeOut${i}]`)
    vOut = `[fadeOut${i}]`
  }

  audioClips.forEach((clip, j) => {
    const asset = assetById.get(clip.assetId)!
    const audioSource = takeInput(asset, 'a')
    const delayMs = Math.round(clip.start * 1000)
    // After atempo, timestamps run in timeline time — fades are timeline secs.
    const dur = clipTimelineDuration(clip)
    const ownerTrack = audioTracks.find((track) => track.clips.some((item) => item.id === clip.id))
    let fades = ''
    if (clip.fadeIn && clip.fadeIn > 0) fades += `,afade=t=in:st=0:d=${clip.fadeIn}`
    if (clip.fadeOut && clip.fadeOut > 0) {
      const st = Number(Math.max(0, dur - clip.fadeOut).toFixed(4))
      fades += `,afade=t=out:st=${st}:d=${clip.fadeOut}`
    }
    addAudioFilter(
      `${audioSource}atrim=start=${clip.inPoint}:end=${clip.outPoint},asetpts=PTS-STARTPTS` +
        `${atempoChain(clipSpeed(clip))}${fades}` +
        `${audioProcessingChain(clip.audio, clip.volumeKeyframes, clip.volume ?? 1, ownerTrack)},` +
        `aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
        `adelay=${delayMs}|${delayMs}[am${j}]`
    )
    mixLabels.push(`[am${j}]`)
  })

  let aOut = '[ac]'
  if (mixLabels.length > 0) {
    // duration=first pins the mix to the program audio ([ac], which equals the
    // video length) so trailing music past the last frame doesn't extend the file.
    addAudioFilter(
      `[ac]${mixLabels.join('')}amix=inputs=${mixLabels.length + 1}:normalize=0:duration=first[aout]`
    )
    aOut = '[aout]'
  }

  let measurement: CompiledExport['measurement']
  if (loudness && [...inputEntries.values()].some(entry => entry.audioUses > 0)) {
    const filter = loudnormFilter(loudness)
    if (audioFilters) {
      audioFilters.push(`${aOut}${filter}:print_format=json[measured]`)
      measurement = { filterGraph: audioFilters.join(';'), argsAfterGraph: ['-map', '[measured]', '-vn', '-f', 'null', '-'] }
    }
    // Dynamic loudnorm can output 192 kHz. Restore the program sample rate
    // before the final safety limiter and AAC encoder, including on silence.
    filters.push(`${aOut}${filter},aresample=44100[aleveled]`)
    aOut = '[aleveled]'
  }

  if (opts.masterLimiter) {
    const limiter = typeof opts.masterLimiter === 'object' ? opts.masterLimiter : {}
    const ceilingDb = Math.max(-12, Math.min(0, limiter.ceilingDb ?? -1))
    const attackMs = Math.max(0.1, Math.min(80, limiter.attackMs ?? 5))
    const releaseMs = Math.max(1, Math.min(8000, limiter.releaseMs ?? 50))
    const limit = Number(dbToGain(ceilingDb).toFixed(6))
    filters.push(
      `${aOut}alimiter=limit=${limit}:attack=${attackMs}:release=${releaseMs}:level=0:latency=1[afinal]`
    )
    aOut = '[afinal]'
  }

  const scalePercent = opts.scalePercent ?? 100
  if (scalePercent !== 100) {
    const output = exportSize(doc.canvas, scalePercent)
    filters.push(`${vOut}scale=${output.width}:${output.height}[vfinal]`)
    vOut = '[vfinal]'
  }

  if (opts.filterThreads) args.push('-filter_complex_threads', String(opts.filterThreads))
  const output = ['-map', vOut, '-map', aOut]
  if (convertedHdr) output.push('-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709')
  if (opts.threads) output.push('-threads', String(opts.threads))
  if (opts.encoder === 'nvenc') output.push('-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', String(opts.crf ?? 23), '-b:v', '0')
  else output.push('-c:v', 'libx264', '-preset', opts.encodePreset ?? 'veryfast', '-crf', String(opts.crf ?? 23))
  output.push(
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-r', String(opts.fps ?? fps),
    opts.outPath
  )
  return {
    argsBeforeGraph: args,
    filterGraph: filters.join(';'),
    argsAfterGraph: output,
    measurement,
    mediaPaths: [...new Set([...inputEntries.values()].map(({ asset }) => asset.path))]
  }
}
