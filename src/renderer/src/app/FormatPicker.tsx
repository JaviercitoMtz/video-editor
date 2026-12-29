import { useState } from 'react'
import { VerticalReframeDialog } from '@renderer/panels/VerticalReframeDialog'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Popover, cx } from '@renderer/ui'
import { IconDesplegar, IconFormatoHorizontal, IconFormatoVertical } from '@renderer/ui/icons'

export const CANVAS_PRESETS = [
  { label: '9:16', name: 'Vertical', use: 'Shorts, TikTok, Reels', width: 1080, height: 1920 },
  { label: '16:9', name: 'Horizontal', use: 'YouTube', width: 1920, height: 1080 },
  { label: '1:1', name: 'Cuadrado', use: 'Publicaciones', width: 1080, height: 1080 },
  { label: '4:5', name: 'Retrato', use: 'Publicaciones de Instagram', width: 1080, height: 1350 }
]

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a
}

/** «9:16», or the reduced ratio of a custom canvas. */
export function aspectLabel(width: number, height: number): string {
  const preset = CANVAS_PRESETS.find((p) => p.width === width && p.height === height)
  if (preset) return preset.label
  const d = gcd(width, height) || 1
  return `${width / d}:${height / d}`
}

/** Format chip of the top bar: «9:16 · 1080×1920 · 30 fps ▾». */
export function FormatPicker() {
  const [reframe, setReframe] = useState(false)
  const canvas = useEditorStore((s) => s.doc.canvas)
  const setCanvasSize = useEditorStore((s) => s.setCanvasSize)
  const isPreset = CANVAS_PRESETS.some((p) => p.width === canvas.width && p.height === canvas.height)
  const summary = `${aspectLabel(canvas.width, canvas.height)} · ${canvas.width}×${canvas.height} · ${canvas.fps} fps`
  return (
    <>
    <Popover
      label="Formato del proyecto"
      placement="bottom-start"
      className="w-80"
      trigger={(props) => (
        <Button
          {...props}
          size="sm"
          icon={canvas.width >= canvas.height ? IconFormatoHorizontal : IconFormatoVertical}
          iconAfter={IconDesplegar}
          aria-label={`Formato: ${summary}`}
          className="font-normal tabular-nums"
        >
          {summary}
        </Button>
      )}
    >
      {({ close }) => (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-2 text-title text-tx1">Formato</legend>
          {!isPreset && (
            <label className="flex min-h-10 items-center gap-3 rounded-md border border-acc/40 bg-acc/14 px-2.5">
              <input type="radio" name="formato" checked readOnly className="size-4 accent-acc" />
              <span className="flex-1 text-body text-tx1">Personalizado</span>
              <span className="font-mono text-label text-tx2">{canvas.width}×{canvas.height}</span>
            </label>
          )}
          {CANVAS_PRESETS.map((preset) => {
            const checked = preset.width === canvas.width && preset.height === canvas.height
            return (
              <label
                key={preset.label}
                className={cx(
                  'flex min-h-10 cursor-pointer items-center gap-3 rounded-md border px-2.5',
                  checked ? 'border-acc/40 bg-acc/14' : 'border-transparent hover:bg-bg3'
                )}
              >
                <input
                  type="radio"
                  name="formato"
                  value={preset.label}
                  checked={checked}
                  onChange={() => setCanvasSize(preset.width, preset.height)}
                  onKeyDown={(event) => { if (event.key === 'Enter') close() }}
                  className="size-4 accent-acc"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-body text-tx1">{preset.label} · {preset.name}</span>
                  <span className="truncate text-label text-tx3">{preset.use}</span>
                </span>
                <span className="font-mono text-label text-tx2">{preset.width}×{preset.height}</span>
              </label>
            )
          })}
          <Button className="mt-1" icon={IconFormatoVertical} onClick={() => {
            close()
            setReframe(true)
          }}>Reencuadrar a 9:16…</Button>
          <p className="mt-2 border-t border-line pt-2 text-label text-tx3">
            Cuadros por segundo: <span className="font-mono text-tx2">{canvas.fps} fps</span>, los del proyecto. Para exportar a otra velocidad usa Exportar ▸ Avanzado.
          </p>
        </fieldset>
      )}
    </Popover>
    {reframe && <VerticalReframeDialog close={() => setReframe(false)} />}
    </>
  )
}
