import type { CanvasSpec, TextClip } from '../types/document'
import { textOffsetAt } from '../document/motion-path'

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

  const motion = textOffsetAt(clip.motionPath, tc)
  const px = (s.x + motion.dx) * canvas.width
  const py = (s.y + motion.dy) * canvas.height + offsetY
  const lineHeight = s.fontSize * (animIn === 'reel-title' ? 1.02 : 1.2)
  return { alpha, scale, typewriter, px, py, lineHeight, rotation: motion.rotation ?? 0 }
}
