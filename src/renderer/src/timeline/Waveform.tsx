import { useEffect, useRef, useState } from 'react'

// One waveform fetch per asset path, shared by every clip of that asset.
const cache = new Map<string, Promise<number[]>>()

function peaksFor(path: string): Promise<number[]> {
  let p = cache.get(path)
  if (!p) {
    p = window.api.waveform(path).catch(() => {
      cache.delete(path) // allow a retry after e.g. a transient decode failure
      return []
    })
    cache.set(path, p)
  }
  return p
}

// Draws the slice of the asset's waveform that the clip exposes
// ([inPoint, outPoint) of assetDuration) behind the clip label.
export function Waveform({
  path,
  assetDuration,
  inPoint,
  outPoint,
  widthPx,
  heightPx
}: {
  path: string
  assetDuration: number
  inPoint: number
  outPoint: number
  widthPx: number
  heightPx: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [peaks, setPeaks] = useState<number[] | null>(null)

  useEffect(() => {
    let alive = true
    void peaksFor(path).then((p) => alive && setPeaks(p))
    return () => {
      alive = false
    }
  }, [path])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !peaks || peaks.length === 0 || assetDuration <= 0) return
    const w = Math.max(1, Math.floor(widthPx))
    const h = Math.max(1, Math.floor(heightPx))
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = 'rgba(255,255,255,0.35)'
    const i0 = (inPoint / assetDuration) * peaks.length
    const span = ((outPoint - inPoint) / assetDuration) * peaks.length
    const mid = h / 2
    for (let x = 0; x < w; x++) {
      const idx = Math.min(peaks.length - 1, Math.floor(i0 + (x / w) * span))
      const amp = Math.max(0.05, peaks[idx]) * mid
      ctx.fillRect(x, mid - amp, 1, amp * 2)
    }
  }, [peaks, assetDuration, inPoint, outPoint, widthPx, heightPx])

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden
    />
  )
}
