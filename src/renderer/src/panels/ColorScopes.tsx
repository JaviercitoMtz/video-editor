import { useEffect, useRef, useState } from 'react'
import { Segmented } from '@renderer/ui'

type ScopeMode = 'histogram' | 'waveform'

export function ColorScopes() {
  const ref = useRef<HTMLCanvasElement>(null)
  const [mode, setMode] = useState<ScopeMode>('histogram')
  const [available, setAvailable] = useState(true)

  useEffect(() => {
    let canceled = false
    const sample = document.createElement('canvas')
    sample.width = 256
    sample.height = 144
    const sampleCtx = sample.getContext('2d', { willReadFrequently: true })
    const render = (): void => {
      if (canceled) return
      const source = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Video preview"]')
      const output = ref.current
      const ctx = output?.getContext('2d')
      if (!source || !output || !ctx || !sampleCtx || source.width === 0 || source.height === 0) return
      try {
        sampleCtx.drawImage(source, 0, 0, sample.width, sample.height)
        const pixels = sampleCtx.getImageData(0, 0, sample.width, sample.height).data
        ctx.fillStyle = '#080a0d'
        ctx.fillRect(0, 0, output.width, output.height)
        ctx.strokeStyle = 'rgba(255,255,255,.08)'
        ctx.lineWidth = 1
        for (let line = 1; line < 4; line++) {
          const y = (output.height * line) / 4
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(output.width, y); ctx.stroke()
        }
        if (mode === 'histogram') {
          const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]
          for (let index = 0; index < pixels.length; index += 16) {
            bins[0][pixels[index]]++
            bins[1][pixels[index + 1]]++
            bins[2][pixels[index + 2]]++
          }
          const max = Math.max(1, ...bins.flatMap((bin) => Array.from(bin)))
          ;['#fb7185', '#4ade80', '#38bdf8'].forEach((color, channel) => {
            ctx.strokeStyle = color
            ctx.globalAlpha = 0.75
            ctx.beginPath()
            for (let value = 0; value < 256; value++) {
              const x = (value / 255) * output.width
              const y = output.height - (bins[channel][value] / max) * (output.height - 4)
              if (value === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
            }
            ctx.stroke()
          })
          ctx.globalAlpha = 1
        } else {
          ctx.fillStyle = 'rgba(125,211,252,.08)'
          for (let y = 0; y < sample.height; y += 2) {
            for (let x = 0; x < sample.width; x += 2) {
              const index = (y * sample.width + x) * 4
              const luma = Math.round(pixels[index] * 0.2126 + pixels[index + 1] * 0.7152 + pixels[index + 2] * 0.0722)
              ctx.fillRect((x / sample.width) * output.width, output.height - (luma / 255) * output.height, 1.2, 1.2)
            }
          }
        }
        setAvailable(true)
      } catch {
        setAvailable(false)
      }
    }
    render()
    const timer = window.setInterval(render, 300)
    return () => { canceled = true; window.clearInterval(timer) }
  }, [mode])

  const label = mode === 'histogram' ? 'Histograma' : 'Forma de onda'
  return (
    <div className="space-y-2">
      <Segmented
        label="Monitor de color"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'histogram', label: 'Histograma' },
          { value: 'waveform', label: 'Forma de onda' }
        ]}
      />
      <canvas ref={ref} width={280} height={100} role="img" aria-label={`Monitor de color: ${label}`} className="h-24 w-full rounded-md border border-line bg-bg0" />
      {!available && <p role="status" className="text-label text-warn">No se puede leer el cuadro actual para los monitores de color.</p>}
    </div>
  )
}
