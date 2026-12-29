import type { CanvasSpec, TextClip } from '@shared/types/document'
import { textLayerLines, textLayerPose } from './program-layers'

/** Draw the basic Canvas title on the viewer or a scaled tracking sample.
 * Canvas shadows, unlike glyphs, use device coordinates. */
export function drawTextLayer(
  ctx: CanvasRenderingContext2D, clip: TextClip, playhead: number,
  canvas: Pick<CanvasSpec, 'width' | 'height'>, pixelScale = 1
): void {
  const s = clip.style
  const { alpha, scale, typewriter, px, py, lineHeight, rotation } = textLayerPose(clip, playhead, canvas)

  ctx.save()
  ctx.globalAlpha = alpha
  if (scale !== 1 || rotation) {
    ctx.translate(px, py)
    if (rotation) ctx.rotate((rotation * Math.PI) / 180)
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
  const shBlur = (s.shadowBlur ?? 0) * pixelScale
  const shX = (s.shadowOffsetX ?? 0) * pixelScale
  const shY = (s.shadowOffsetY ?? 0) * pixelScale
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
