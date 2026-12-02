import { wrapText, DEFAULT_TEXT_MAX_WIDTH } from '@shared/subtitles/wrap'
import { cssTextFont, displayText } from '@shared/subtitles/text-style'
import type { Asset, CanvasSpec, ProjectDocument, TextClip, VideoClip, VideoTrack } from '@shared/types/document'
import { clipTimelineDuration } from '@shared/document/ops'
import { sampleClipProps } from '@shared/document/keyframes'
import { sampleEffect } from '@shared/document/effects'
import { cropPixels } from '@shared/document/visual-source'
import { dissolvePreroll, videoDuration } from '@shared/document/video-timing'

export function visibleVideoTracks(doc: ProjectDocument): VideoTrack[] {
  return doc.tracks.filter((track): track is VideoTrack => track.kind === 'video' && !track.hidden)
}

interface VideoLayer {
  clip: VideoClip
  asset: Asset
  locked: boolean
  /** Transition progress for the incoming layer, null for a normally active clip. */
  ramp: number | null
  frozen?: boolean
}

/** The compositor's bottom-to-top stack, including incoming dissolves. */
export function visibleVideoLayers(doc: ProjectDocument, assets: ReadonlyMap<string, Asset>, playhead: number): VideoLayer[] {
  const layers: VideoLayer[] = []
  for (const track of visibleVideoTracks(doc)) {
    const start = layers.length
    let active: VideoLayer | undefined
    for (const clip of track.clips) {
      if (clip.multicam?.active === false) continue
      const asset = assets.get(clip.assetId)
      if (!asset) continue
      if (!active && playhead >= clip.start && playhead < clip.start + videoDuration(clip, asset.type)) {
        active = { clip, asset, locked: Boolean(track.locked), ramp: null }
      }
      const pre = dissolvePreroll(clip, asset.type)
      if (pre && playhead >= pre.start && playhead < pre.end) {
        layers.push({
          clip, asset, locked: Boolean(track.locked),
          ramp: (playhead - pre.rampStart) / pre.duration,
          frozen: playhead < pre.start + pre.freezeFor
        })
      }
    }
    if (active) layers.splice(start, 0, active)
  }
  return layers
}

export function videoLayerGeometry(clip: VideoClip, playhead: number, canvas: Pick<CanvasSpec, 'width' | 'height'>, sourceWidth: number, sourceHeight: number) {
  const props = sampleClipProps(clip, playhead - clip.start)
  if (clip.effect) {
    const effect = sampleEffect(clip.effect, playhead - clip.start, clipTimelineDuration(clip), canvas.height)
    props.x += effect.dx
    props.y += effect.dy
    props.scale *= effect.scale
    props.rotation += effect.rot
  }
  const crop = clip.crop ? cropPixels(clip.crop, sourceWidth, sourceHeight) : undefined
  const width = crop?.width ?? sourceWidth
  const height = crop?.height ?? sourceHeight
  const fit = Math.min(canvas.width / width, canvas.height / height)
  const stabilizationCrop = clip.stabilization?.enabled
    ? 1 + clip.stabilization.strength * (0.04 + clip.stabilization.smoothing * 0.08)
    : 1
  const scale = fit * props.scale * stabilizationCrop
  return {
    crop, opacity: props.opacity, rotation: props.rotation,
    cx: canvas.width / 2 + props.x, cy: canvas.height / 2 + props.y,
    w: width * scale, h: height * scale
  }
}

// Pop / back-out easing — overshoot bounce common to YouTube-style intros.
function easeOutBack(t: number): number {
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
}

export function textLayerPose(clip: TextClip, playhead: number, canvas: Pick<CanvasSpec, 'width' | 'height'>) {
  const s = clip.style
  const dur = clip.end - clip.start
  const tc = playhead - clip.start
  const animIn = clip.animIn ?? 'none'
  const animOut = clip.animOut ?? 'none'
  const animInDur = clip.animInDuration ?? 0.3
  const animOutDur = clip.animOutDuration ?? 0.3

  // Animation state
  let alpha = 1
  let scale = 1
  let offsetY = 0
  let typewriter = 1
  if (animIn === 'reel-title') {
    const intro = Math.min(animInDur, dur)
    scale = tc < intro ? 1 + 0.7 * (1 - tc / intro) ** 4
      : 1 + 0.06 * Math.max(0, (tc - intro) / Math.max(0.001, dur - intro))
  }

  if (animIn !== 'none' && tc < animInDur) {
    const u = Math.max(0, Math.min(1, tc / animInDur))
    if (animIn === 'fade') alpha = u
    else if (animIn === 'pop') scale = easeOutBack(u)
    else if (animIn === 'slide-up') {
      alpha = u
      offsetY = (1 - u) * canvas.height * 0.06
    } else if (animIn === 'typewriter') {
      typewriter = u
    }
  }
  if (animOut !== 'none' && tc > dur - animOutDur) {
    const u = Math.max(0, Math.min(1, (dur - tc) / animOutDur))
    if (animOut === 'fade') alpha = Math.min(alpha, u)
    else if (animOut === 'pop') scale = Math.min(scale, easeOutBack(u))
    else if (animOut === 'slide-down') {
      alpha = Math.min(alpha, u)
      offsetY = (1 - u) * canvas.height * 0.06
    }
  }

  const px = s.x * canvas.width
  const py = s.y * canvas.height + offsetY
  const lineHeight = s.fontSize * (animIn === 'reel-title' ? 1.02 : 1.2)
  return { alpha, scale, typewriter, px, py, lineHeight }
}

export function textLayerLines(clip: TextClip, canvasWidth: number, typewriter: number, ctx: CanvasRenderingContext2D): string[] {
  const style = clip.style
  ctx.font = cssTextFont(style, true)
  // Wrap the full text before revealing characters so the lines stay in place.
  const maxPx = (style.maxWidth ?? DEFAULT_TEXT_MAX_WIDTH) * canvasWidth
  const wrapped = wrapText(displayText(clip.text, style), maxPx, text => ctx.measureText(text).width).join('\n')
  ctx.font = cssTextFont(style)
  const visibleText = typewriter < 1
    ? wrapped.substring(0, Math.max(0, Math.ceil(wrapped.length * typewriter)))
    : wrapped
  return visibleText.split('\n')
}

// Fade-transition ramps only; layer opacity is sampled separately so
// keyframed opacity composes with fades instead of replacing them.
export function clipFadeAlpha(clip: VideoClip, playhead: number): number {
  const dur = clipTimelineDuration(clip)
  const t = playhead - clip.start
  let alpha = 1
  // Only 'fade' ramps the clip itself; a 'dissolve' is rendered as a
  // pre-roll layer over the previous clip and must not dim this one.
  if (clip.transitionIn?.type === 'fade' && t < clip.transitionIn.duration) {
    alpha = t / clip.transitionIn.duration
  }
  if (clip.transitionOut?.type === 'fade' && t > dur - clip.transitionOut.duration) {
    alpha = Math.min(alpha, (dur - t) / clip.transitionOut.duration)
  }
  return Math.max(0, Math.min(1, alpha))
}
