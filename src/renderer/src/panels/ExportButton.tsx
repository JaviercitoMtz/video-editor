import { useEffect, useId, useRef, useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { projectDuration } from '@shared/document/ops'
import { EXPORT_QUALITY } from '@shared/export-quality'
import { exportSize } from '@shared/export-size'
import { Button, Dialog, Field, IconButton, Segmented, Select, Tooltip } from '@renderer/ui'
import { IconCerrar, IconDesplegar, IconError, IconExportar, IconPlegar } from '@renderer/ui/icons'
import { useAppAction } from '@renderer/app/editor-events'

type Quality = keyof typeof EXPORT_QUALITY
type Encoder = 'auto' | 'software' | 'nvenc'
type ResourceMode = 'balanced' | 'performance'

interface ExportChoices {
  quality: Quality
  scalePercent: number
  /** 0 = the project's fps. */
  fps: number
  encoder: Encoder
  resourceMode: ResourceMode
  masterLimiter: boolean
}

const DEFAULTS: ExportChoices = { quality: 'medium', scalePercent: 100, fps: 0, encoder: 'auto', resourceMode: 'balanced', masterLimiter: true }
const STORAGE_KEY = 'editor.exportSettings'

const QUALITY: { value: Quality; label: string; help: string }[] = [
  { value: 'high', label: 'Alta', help: 'Más lenta y archivo más grande.' },
  { value: 'medium', label: 'Media', help: 'Equilibrio entre tiempo y tamaño.' },
  { value: 'low', label: 'Baja', help: 'Más rápida y archivo más pequeño.' }
]

// Last settings, so Ctrl+E repeats them. Browser storage is a per-viewer
// convenience: any failure falls back to the defaults.
function loadChoices(): ExportChoices {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const saved = raw ? (JSON.parse(raw) as Partial<ExportChoices>) : {}
    const pick = <K extends keyof ExportChoices>(key: K, allowed: readonly ExportChoices[K][]): ExportChoices[K] =>
      allowed.includes(saved[key] as ExportChoices[K]) ? (saved[key] as ExportChoices[K]) : DEFAULTS[key]
    return {
      quality: pick('quality', ['high', 'medium', 'low']),
      scalePercent: pick('scalePercent', [100, 75, 50]),
      fps: pick('fps', [0, 24, 30, 60]),
      encoder: pick('encoder', ['auto', 'software', 'nvenc']),
      resourceMode: pick('resourceMode', ['balanced', 'performance']),
      masterLimiter: pick('masterLimiter', [true, false])
    }
  } catch {
    return DEFAULTS
  }
}

function saveChoices(choices: ExportChoices): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(choices)) } catch { /* defaults next time */ }
}

/**
 * «Exportar» in the top bar: opens a short dialog (destination, quality and the
 * format deduced from the project, with «Avanzado» folded). Ctrl+E exports at
 * once with the last settings. While exporting, the button becomes the progress
 * and its cancel button.
 */
export function ExportButton() {
  const doc = useEditorStore((s) => s.doc)
  const [progress, setProgress] = useState<number | null>(null)
  const [progressDetail, setProgressDetail] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [choices, setChoices] = useState<ExportChoices>(loadChoices)
  const confirmed = useRef(choices)
  const [hardware, setHardware] = useState<Awaited<ReturnType<typeof window.api.hardwareProfile>>>()
  const limiterNote = useId()
  const advancedId = useId()
  const exportingRef = useRef(false)
  const confirmRef = useRef<HTMLButtonElement>(null)

  const hasContent = projectDuration(doc) > 0
  const exporting = progress !== null
  const projectFps = doc.canvas.fps
  const { width: outWidth, height: outHeight } = exportSize(doc.canvas, choices.scalePercent)
  const outFps = choices.fps || projectFps
  const set = <K extends keyof ExportChoices>(key: K, value: ExportChoices[K]): void => setChoices((c) => ({ ...c, [key]: value }))
  const openDialog = (): void => {
    if (!hasContent || exportingRef.current) return
    setChoices(confirmed.current)
    setAdvanced(false)
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    void window.api?.hardwareProfile?.(choices.resourceMode).then(setHardware).catch(() => undefined)
  }, [open, choices.resourceMode])

  useEffect(() => {
    // Tolerate non-Electron contexts (browser preview, tests) without the bridge.
    if (typeof window.api?.onExportProgress !== 'function') return
    return window.api.onExportProgress((p, update) => {
      setProgress(p)
      setProgressDetail(update?.detail ?? null)
    })
  }, [])

  const run = async (settings: ExportChoices): Promise<void> => {
    if (exportingRef.current) return
    exportingRef.current = true
    setError(null)
    setOpen(false)
    setProgress(0)
    try {
      const res = await window.api.exportVideo(useEditorStore.getState().doc, {
        encoder: settings.encoder,
        resourceMode: settings.resourceMode,
        ...EXPORT_QUALITY[settings.quality],
        scalePercent: settings.scalePercent,
        fps: settings.fps || undefined,
        masterLimiter: settings.masterLimiter
      }, () => {
        confirmed.current = settings
        saveChoices(settings)
      })
      if ('canceled' in res) return
      if (!res.ok) setError(res.error)
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : String(exportError))
    } finally {
      exportingRef.current = false
      setProgress(null)
      setProgressDetail(null)
    }
  }

  // Ctrl+E: export at once with the last settings. Free in keyboard.ts,
  // useGlobalShortcuts, Timeline and Player. A modal dialog owns the keyboard.
  const runRef = useRef(run)
  runRef.current = run
  const hasContentRef = useRef(hasContent)
  hasContentRef.current = hasContent
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'e') return
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      if (hasContentRef.current) void runRef.current(confirmed.current)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The action search (Ctrl+K) runs the same two paths as the button and Ctrl+E.
  useAppAction('exportar', openDialog)
  useAppAction('exportar-rapido', () => { if (hasContentRef.current) void runRef.current(confirmed.current) })

  const percent = Math.round((progress ?? 0) * 100)

  return (
    <div className="flex shrink-0 items-center gap-2">
      {error && !exporting && (
        <Tooltip content={<span className="block [overflow-wrap:anywhere]">{error}</span>} placement="bottom">
          <span role="alert" className="flex max-w-56 items-center gap-1.5 text-label text-danger">
            <IconError size={14} aria-hidden="true" className="shrink-0" />
            <span className="truncate">No se pudo exportar: {error}</span>
          </span>
        </Tooltip>
      )}
      {exporting ? (
        <div className="flex items-center gap-2">
          <div className="flex w-44 flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2 text-label">
              <span className="font-medium text-tx1">Exportando</span>
              <span className="tabular-nums text-tx2">{percent} %</span>
            </div>
            <div
              role="progressbar"
              aria-label="Progreso de la exportación"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-valuetext={progressDetail ? `${percent} %, ${progressDetail}` : `${percent} %`}
              className="h-1.5 overflow-hidden rounded-full bg-bg3"
            >
              <div className="h-full rounded-full bg-pri" style={{ width: `${percent}%` }} />
            </div>
            {progressDetail && <span className="sr-only">{progressDetail}</span>}
          </div>
          <IconButton icon={IconCerrar} label="Cancelar exportación" size="sm" onClick={() => void window.api.cancelExport()} />
        </div>
      ) : (
        <Button
          variant="primary"
          icon={IconExportar}
          shortcut="Ctrl+E"
          tooltip="Exportar a MP4"
          disabled={!hasContent}
          disabledReason="Añade un clip a la línea de tiempo primero"
          onClick={openDialog}
        >
          Exportar
        </Button>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Exportar"
        initialFocus={confirmRef}
        description="Crea un archivo MP4 con todo lo que hay en la línea de tiempo."
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
            <Button ref={confirmRef} variant="primary" icon={IconExportar} onClick={() => void run(choices)}>Elegir destino y exportar</Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-line bg-bg2 px-3 py-2.5">
            <dt className="text-label text-tx3">Destino</dt>
            <dd className="text-body text-tx1">Eliges la carpeta y el nombre en el paso siguiente.</dd>
            <dt className="text-label text-tx3">Formato</dt>
            <dd className="text-body tabular-nums text-tx1">MP4 · H.264 · {outWidth}×{outHeight} · {outFps} fps</dd>
          </dl>
          <div className="flex flex-col gap-1.5">
            <span aria-hidden="true" className="text-label text-tx2">Calidad</span>
            <Segmented
              label="Calidad"
              size="md"
              value={choices.quality}
              onChange={(value) => set('quality', value)}
              options={QUALITY.map(({ value, label }) => ({ value, label }))}
              className="self-start"
            />
            <p className="text-label text-tx3">{QUALITY.find((q) => q.value === choices.quality)?.help}</p>
          </div>
          <div className="border-t border-line pt-3">
            <Button
              variant="ghost"
              icon={advanced ? IconPlegar : IconDesplegar}
              aria-expanded={advanced}
              aria-controls={advancedId}
              onClick={() => setAdvanced((v) => !v)}
              className="-ml-2.5"
            >
              Avanzado
            </Button>
            {advanced && (
              <div id={advancedId} className="mt-3 grid gap-4 sm:grid-cols-2">
                <Field label="Codificación" help={hardware?.encoderDetail ?? 'Detectando el equipo…'}>
                  {(p) => (
                    <Select {...p} value={choices.encoder} onChange={(e) => set('encoder', e.target.value as Encoder)}>
                      <option value="auto">Automática (GPU si está disponible)</option>
                      <option value="nvenc" disabled={!hardware?.nvenc}>NVIDIA NVENC</option>
                      <option value="software">CPU · x264</option>
                    </Select>
                  )}
                </Field>
                <Field
                  label="Recursos"
                  help={hardware ? `${hardware.threads} hilos de codificación y ${hardware.filterThreads} de composición. NVENC acelera la codificación; efectos y mezcla también usan CPU.` : undefined}
                >
                  {(p) => (
                    <Select {...p} value={choices.resourceMode} onChange={(e) => set('resourceMode', e.target.value as ResourceMode)}>
                      <option value="balanced">Equilibrado · seguir editando</option>
                      <option value="performance">Rendimiento · priorizar la exportación</option>
                    </Select>
                  )}
                </Field>
                <Field label="Resolución">
                  {(p) => (
                    <Select {...p} value={choices.scalePercent} onChange={(e) => set('scalePercent', Number(e.target.value))}>
                      {[100, 75, 50].map((s) => {
                        const { width, height } = exportSize(doc.canvas, s)
                        return <option key={s} value={s}>{s} % ({width}×{height})</option>
                      })}
                    </Select>
                  )}
                </Field>
                <Field label="Cuadros por segundo">
                  {(p) => (
                    <Select {...p} value={choices.fps} onChange={(e) => set('fps', Number(e.target.value))}>
                      <option value={0}>Los del proyecto ({projectFps} fps)</option>
                      <option value={24}>24 fps</option>
                      <option value={30}>30 fps</option>
                      <option value={60}>60 fps</option>
                    </Select>
                  )}
                </Field>
                <label className="flex items-start gap-2.5 rounded-lg border border-line bg-bg2 p-3 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={choices.masterLimiter}
                    aria-describedby={limiterNote}
                    onChange={(event) => set('masterLimiter', event.target.checked)}
                    className="mt-0.5 size-4 shrink-0 accent-acc"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-body font-medium text-tx1">Limitador maestro</span>
                    <span className="text-label text-tx2">Limita los picos a −1 dBFS después de la mezcla final.</span>
                    <span id={limiterNote} className="text-label text-tx3">El limitador maestro solo se escucha en el MP4 exportado.</span>
                  </span>
                </label>
              </div>
            )}
          </div>
        </div>
      </Dialog>
    </div>
  )
}
