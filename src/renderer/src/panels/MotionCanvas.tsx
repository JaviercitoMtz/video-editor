import { useEffect, useRef, type PointerEvent } from 'react'
import type { CanvasSpec, RegionBounds, RegionKeyframe, TextClip } from '@shared/types/document'
import { subjectCenter, type TrackingSample } from '@shared/document/motion-tracking'
import { drawTextLayer } from '@renderer/player/draw-text-layer'

const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x))

export function constrainZone(b: RegionBounds): RegionBounds {
  const width = clamp(b.width, 0.01, 1)
  const height = clamp(b.height, 0.01, 1)
  return { width, height, x: clamp(b.x, 0, 1 - width), y: clamp(b.y, 0, 1 - height) }
}

function point(e: PointerEvent<HTMLCanvasElement>) {
  const rect = e.currentTarget.getBoundingClientRect()
  return { x: clamp((e.clientX - rect.left) / rect.width, 0, 1), y: clamp((e.clientY - rect.top) / rect.height, 0, 1) }
}

export function MotionCanvas({ frame, region, path, ellipse, lost, disabled, onChange, title, projectCanvas }: {
  frame: TrackingSample
  region: RegionBounds
  projectCanvas: CanvasSpec
  title?: TextClip
  path?: RegionKeyframe[]
  ellipse: boolean
  lost: boolean
  disabled: boolean
  onChange: (region: RegionBounds) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ x: number; y: number; from: RegionBounds; moving: boolean } | null>(null)
  const { width, height } = frame
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const image = ctx.createImageData(width, height)
    for (let i = 0, j = 0; i < frame.pixels.length; i += 3, j += 4) {
      image.data[j] = frame.pixels[i]
      image.data[j + 1] = frame.pixels[i + 1]
      image.data[j + 2] = frame.pixels[i + 2]
      image.data[j + 3] = 255
    }
    ctx.putImageData(image, 0, 0)
    const x = region.x * width, y = region.y * height, w = region.width * width, h = region.height * height
    ctx.beginPath()
    ctx.rect(0, 0, width, height)
    if (ellipse) ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
    else ctx.rect(x, y, w, h)
    ctx.fillStyle = 'rgba(0,0,0,.22)'
    ctx.fill('evenodd')
    ctx.beginPath()
    if (path?.length) {
      for (const p of path) {
        const center = subjectCenter(p)
        ctx.lineTo(center.x * width, center.y * height)
      }
    }
    if (ellipse) {
      ctx.moveTo(x + w, y + h / 2)
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
    } else ctx.rect(x, y, w, h)
    ctx.lineWidth = 3
    ctx.strokeStyle = '#000a'
    ctx.stroke()
    ctx.lineWidth = 1.5
    ctx.strokeStyle = lost ? '#ffad48' : '#38d6ff'
    ctx.stroke()
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.arc(x + w / 2, y + h / 2, 2.5, 0, Math.PI * 2)
    ctx.fill()
    if (title) {
      ctx.save()
      ctx.scale(width / projectCanvas.width, height / projectCanvas.height)
      drawTextLayer(ctx, title, title.start + frame.t, projectCanvas, width / projectCanvas.width)
      ctx.restore()
    }
  }, [frame, height, width, region, path, ellipse, lost, title, projectCanvas])

  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current
    if (disabled || !d || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const p = point(e)
    const dx = p.x - d.x, dy = p.y - d.y
    if (d.moving) onChange(constrainZone({ ...d.from, x: d.from.x + dx, y: d.from.y + dy }))
    else if (Math.abs(dx) > 0.01 && Math.abs(dy) > 0.01) {
      onChange(constrainZone({ x: Math.min(d.x, p.x), y: Math.min(d.y, p.y), width: Math.abs(dx), height: Math.abs(dy) }))
    }
  }
  return (
    <canvas ref={canvas} width={width} height={height} role="img" tabIndex={disabled ? -1 : 0}
      className="block max-h-[43vh] max-w-full touch-none rounded outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
      style={{ width: 'min(100%, ' + (43 * width / height) + 'vh)', cursor: disabled ? 'default' : 'crosshair' }}
      aria-label={disabled ? 'Muestra del seguimiento' : 'Zona para seguir. Flechas para mover, Mayús y flechas para cambiar el tamaño.'}
      aria-description={'Centro del sujeto al ' + Math.round((region.x + region.width / 2) * 100) + ' % horizontal y ' +
        Math.round((region.y + region.height / 2) * 100) + ' % vertical.'}
      onKeyDown={e => {
        if (disabled || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        const dx = (e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0) / width
        const dy = (e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0) / height
        onChange(constrainZone(e.shiftKey
          ? { ...region, width: region.width + dx, height: region.height + dy }
          : { ...region, x: region.x + dx, y: region.y + dy }))
      }}
      onPointerDown={e => {
        if (disabled || e.button !== 0 || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        const { x, y } = point(e)
        const inside = x > region.x && x < region.x + region.width && y > region.y && y < region.y + region.height
        drag.current = { x, y, from: region, moving: inside && !e.shiftKey }
      }}
      onPointerMove={move}
      onPointerUp={e => { move(e); drag.current = null }}
      onPointerCancel={() => { if (drag.current && !disabled) onChange(drag.current.from); drag.current = null }}
      onLostPointerCapture={() => { drag.current = null }}
    />
  )
}
