import type { CapturedPng, CaptureRequest } from '@shared/agent/commands'
import { programFadeOpacity, programFades } from '@shared/document/effects'
import { clipSpeed } from '@shared/document/ops'
import { videoDuration } from '@shared/document/video-timing'
import { visibleSubtitleLayers } from '@shared/subtitles/ass'
import type { ProjectDocument } from '@shared/types/document'
import { EditorConflict } from '@renderer/store/document-target'
import { useEditorStore } from '@renderer/store/editor-store'
import type { PlaybackController } from './PlaybackController'
import { visibleVideoLayers, visibleVideoTracks } from './program-layers'

export interface SubtitleCapture {
  draw(time: number, signal: AbortSignal): Promise<HTMLCanvasElement | null>
  restore(time: number): void
}

interface Preview {
  doc: ProjectDocument
  activeSequenceId: string | null
  viewDoc: ProjectDocument
  canvas: HTMLCanvasElement
  controller: Pick<PlaybackController, 'renderAt' | 'pause' | 'play' | 'getVideoFrame'>
  subtitles(): SubtitleCapture | null
  lutMissing(): boolean
  showingReference(): boolean
}

let preview: Preview | undefined
let capturing = false

export function bindFramePreview(player: Preview) {
  preview = player
  return () => { if (preview === player) preview = undefined }
}

function cutTimes(doc: ProjectDocument, limit: number, fallback: number) {
  const assets = new Map(doc.assets.map(asset => [asset.id, asset]))
  const samples = new Set<number>()
  for (const track of visibleVideoTracks(doc)) {
    for (const clip of track.clips) {
      const asset = assets.get(clip.assetId)
      if (!asset || clip.multicam?.active === false) continue
      samples.add(clip.start)
      samples.add(clip.start + videoDuration(clip, asset.type) / 2)
    }
  }
  if (!samples.size) return [fallback]
  const times = [...samples].sort((a, b) => a - b)
  if (times.length <= limit) return times
  // Cover the full edit even when there are hundreds of cuts.
  return Array.from({ length: limit }, (_, i) => times[Math.round(i * (times.length - 1) / Math.max(1, limit - 1))])
}

function timeLabel(time: number) {
  const hundredths = Math.round(time * 100)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${Math.floor(hundredths / 6000)}:${pad(Math.floor(hundredths / 100) % 60)}.${pad(hundredths % 100)}`
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 12))

// A minimized window can suspend animation frames indefinitely. Always
// release the controller even if the ASS worker or presentation stalls.
async function drawSubtitles(subtitles: SubtitleCapture, time: number, signal: AbortSignal) {
  signal.throwIfAborted()
  let abort: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([subtitles.draw(time, signal), cancelled])
  } finally {
    signal.removeEventListener('abort', abort!)
  }
}

// Paused scrubbing deliberately tolerates up to 50 ms of drift. For a still,
// seek even adjacent frames, then wait for seeked/loadeddata before repainting.
function seekSources(player: Preview, layers: ReturnType<typeof visibleVideoLayers>, time: number) {
  let ready = true
  for (const { clip, asset } of layers) {
    const frame = player.controller.getVideoFrame(clip, asset, player.viewDoc.canvas)
    if (!frame) { ready = false; continue }
    if (asset.type !== 'video') continue
    const video = frame.source as HTMLVideoElement
    if (video.seeking || video.readyState < 2) { ready = false; continue }
    const target = clip.freezeFrame ?? Math.max(0, clip.inPoint + (time - clip.start) * clipSpeed(clip))
    const position = Math.min(target, video.duration)
    if (Math.abs(video.currentTime - position) > 0.00001) {
      video.currentTime = position
      ready = false
    }
  }
  return ready
}

function warnings(layers: ReturnType<typeof visibleVideoLayers>, basicText: boolean) {
  const flags = new Set<string>()
  for (const { clip, asset } of layers) {
    if (clip.adjust?.lutPath) flags.add('lut-3d')
    if (clip.stabilization?.enabled) flags.add('stabilization')
    if (clip.adjust && Object.keys(clip.adjust).some(key => key !== 'lutPath')) flags.add('color-adjustments')
    if (clip.id === useEditorStore.getState().colorBypassClipId) flags.add('color-bypass')
    if (asset.type === 'video' && asset.proxyPath && clip.freezeFrame === undefined) flags.add('proxy-video')
  }
  if (basicText) flags.add('basic-text-and-ass-animations')
  return [...flags]
}

async function render(request: CaptureRequest, signal: AbortSignal): Promise<CapturedPng> {
  const initial = useEditorStore.getState()
  const check = () => {
    signal.throwIfAborted()
    const state = useEditorStore.getState()
    if (state.doc !== initial.doc || state.activeSequenceId !== initial.activeSequenceId || state.gestureBase ||
        state.playhead !== initial.playhead || state.isPlaying !== initial.isPlaying || preview?.showingReference()) {
      throw new EditorConflict('revision_conflict', 'The viewer changed or is busy. Retry on the idle timeline.')
    }
  }
  // The HTTP command that preceded this read may have just committed. Wait
  // until React has installed that document on the actual program controller.
  check()
  while (!preview || preview.doc !== initial.doc || preview.activeSequenceId !== initial.activeSequenceId) {
    await tick()
    check()
  }
  const player = preview
  const { viewDoc: doc, controller, canvas } = player
  const assets = new Map(doc.assets.map(asset => [asset.id, asset]))
  const fades = programFades(doc)
  const sheet = request.kind === 'contactSheet'
  const times = sheet ? request.times ?? cutTimes(doc, request.maxFrames, initial.playhead) : [request.t ?? initial.playhead]
  const columns = sheet ? Math.min(request.columns, times.length) : 1
  const width = Math.min(canvas.width, sheet ? request.thumbWidth : request.maxWidth)
  const height = Math.max(1, Math.round(canvas.height * width / canvas.width))
  const rowHeight = height + (sheet ? 24 : 0)
  const output = document.createElement('canvas')
  output.width = width * columns
  output.height = rowHeight * Math.ceil(times.length / columns)
  if (output.height > 16384 || output.width * output.height > 32_000_000) {
    throw new Error('Image too large. Reduce thumbWidth or maxFrames, or increase columns.')
  }
  const ctx = output.getContext('2d')
  if (!ctx) throw new Error('Program capture canvas unavailable')
  ctx.fillStyle = '#111'
  ctx.fillRect(0, 0, output.width, output.height)
  const frames: { time: number; approximations: string[] }[] = []
  const subtitles = player.subtitles()
  const original = visibleVideoLayers(doc, assets, initial.playhead)
  try {
    if (initial.isPlaying) controller.pause()
    for (const [i, time] of times.entries()) {
      check()
      const layers = visibleVideoLayers(doc, assets, time)
      controller.renderAt(time)
      const start = performance.now()
      while (!seekSources(player, layers, time)) {
        if (performance.now() - start > 8000) throw new Error('Timed out decoding visible media')
        await tick()
        check()
      }
      while (player.lutMissing() && performance.now() - start < 300) { await tick(); check() }
      const hasText = visibleSubtitleLayers(doc, time).length > 0
      const overlay = hasText && subtitles ? await drawSubtitles(subtitles, time, signal) : null
      check()
      controller.renderAt(time)
      const x = i % columns * width
      const y = Math.floor(i / columns) * rowHeight
      ctx.drawImage(canvas, x, y, width, height)
      if (overlay) ctx.drawImage(overlay, x, y, width, height)
      const fade = programFadeOpacity(fades, time)
      if (fade) {
        ctx.fillStyle = `rgba(0,0,0,${fade})`
        ctx.fillRect(x, y, width, height)
      }
      if (sheet) {
        ctx.fillStyle = '#fff'
        ctx.font = '14px monospace'
        ctx.fillText(timeLabel(time), x + 6, y + height + 17, width - 12)
      }
      frames.push({ time, approximations: warnings(layers, hasText && !overlay) })
    }
  } finally {
    // No store writes, even on failure. Respect an intervening owner seek.
    const state = useEditorStore.getState()
    if (preview?.controller === controller && !preview.showingReference()) {
      controller.renderAt(state.playhead)
      if (state.doc === initial.doc && state.activeSequenceId === initial.activeSequenceId && state.playhead === initial.playhead) {
        seekSources(player, original, state.playhead)
      }
      preview.subtitles()?.restore(state.playhead)
      if (state.isPlaying) controller.play()
    }
  }
  const base64 = output.toDataURL('image/png').split(',')[1]
  if (!base64) throw new Error('Could not encode the program capture')
  return {
    width: output.width, height: output.height, base64,
    approximations: [...new Set(frames.flatMap(frame => frame.approximations))],
    ...(sheet ? { frames, columns } : { time: times[0] })
  }
}

export async function capturePreview(request: CaptureRequest, signal?: AbortSignal): Promise<CapturedPng> {
  if (capturing) throw new EditorConflict('revision_conflict', 'Another preview capture is in progress.')
  capturing = true
  try {
    const timeout = AbortSignal.timeout(60000)
    return await render(request, signal ? AbortSignal.any([signal, timeout]) : timeout)
  } finally {
    capturing = false
  }
}
