import { useEffect, useState } from 'react'
import type { EditPlan, EditVariant, EditVariantId } from '@shared/agent/edit-planner'
import { Badge, Button, Dialog, Field, IconButton, Input, Select } from '@renderer/ui'
import { IconEdicionIA } from '@renderer/ui/icons'
import { useEditorStore } from '@renderer/store/editor-store'

interface AgentJob {
  id: string
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  progress: number
  message?: string
  error?: string
  result?: WorkflowResult
}

interface WorkflowResult {
  revision: string
  planArtifact: { id: string }
  analysisArtifact: { id: string }
  plan: EditPlan
  summary: {
    scenes: number
    speechRanges: number
    moments: number
    highlights: number
    transcript: { accepted: number; rejected: number }
    transcriptionWarning?: string
  }
}

interface ApplyResult {
  ok: boolean
  sequenceDuration: number
  diff?: { clipsRemoved?: string[]; durationDelta?: number }
  verification?: { issues?: unknown[] }
}

const VARIANT_NAMES: Record<EditVariantId, string> = {
  fast: 'Corte rápido',
  balanced: 'Equilibrado',
  narrative: 'Narrativo'
}

function asJob(value: unknown): AgentJob {
  return (value as { job: AgentJob }).job
}

function VariantCard({
  variant,
  checking,
  applying,
  check,
  apply
}: {
  variant: EditVariant
  checking: boolean
  applying: boolean
  check: () => void
  apply: () => void
}) {
  const name = VARIANT_NAMES[variant.id]
  const empty = !variant.keptRanges.length
  const reason = empty ? 'Sin fragmentos para conservar. Genera otra propuesta antes de editar.' : undefined
  return (
    <article aria-label={name} className="flex min-w-0 flex-col rounded-lg border border-line bg-bg2 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-body font-semibold text-tx1">{name}</h3>
          <p className="mt-0.5 font-mono text-label text-tx3">
            {Math.round(variant.estimatedDuration)} s · {variant.selectedMoments.length} momentos ·{' '}
            {Math.round(variant.pacing.cutsPerMinute)} cortes/min
          </p>
        </div>
        <Badge tone="acc" srLabel={`Confianza ${Math.round(variant.confidence * 100)} %`}>
          {Math.round(variant.confidence * 100)} %
        </Badge>
      </div>
      <p className="mt-2 line-clamp-3 text-label text-tx2">{variant.rationale.join(' ')}</p>
      {variant.warnings.length > 0 && <p className="mt-2 text-label text-warn">{variant.warnings.join(' ')}</p>}
      <div className="mt-auto flex justify-end gap-2 pt-3">
        <Button
          size="sm"
          variant="ghost"
          onClick={check}
          disabled={empty || checking || applying}
          disabledReason={reason}
          tooltip="Lo prueba sin cambiar el proyecto"
          aria-label={`Comprobar ${name}`}
        >
          {checking ? 'Comprobando…' : 'Comprobar'}
        </Button>
        <Button size="sm" onClick={apply} disabled={empty || checking || applying} disabledReason={reason} aria-label={`Aplicar ${name}`} className="text-ia">
          {applying ? 'Aplicando…' : 'Aplicar'}
        </Button>
      </div>
    </article>
  )
}

/**
 * «Proponer edición con IA»: analyses scenes, audio and speech and proposes
 * three reversible edit plans. `variant="panel"` is the full-width button at
 * the foot of the Revisión panel; `icon` is the compact one.
 */
export function AiEditButton({ variant = 'icon' }: { variant?: 'icon' | 'panel' }) {
  const nested = useEditorStore(state => state.activeSequenceId !== null)
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'tiktok' | 'longform'>('tiktok')
  const [aspectRatio, setAspectRatio] = useState<'9:16' | '16:9'>('9:16')
  const [targetDuration, setTargetDuration] = useState(45)
  const [quality, setQuality] = useState<'fast' | 'quality'>('fast')
  const [transcribe, setTranscribe] = useState(true)
  const [job, setJob] = useState<AgentJob | null>(null)
  const [busyVariant, setBusyVariant] = useState<EditVariantId | null>(null)
  const [checkingVariant, setCheckingVariant] = useState<EditVariantId | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (!job || !['queued', 'running'].includes(job.state)) return
    const timer = window.setTimeout(() => {
      void window.api.getAiEditJob(job.id)
        .then((value) => setJob(asJob(value)))
        .catch((error) => setNotice(error instanceof Error ? error.message : String(error)))
    }, 650)
    return () => window.clearTimeout(timer)
  }, [job])

  const start = async (): Promise<void> => {
    setNotice(null)
    try {
      const { canvas } = useEditorStore.getState().doc
      const format = nested ? (canvas.width < canvas.height ? '9:16' : '16:9') : aspectRatio
      const response = await window.api.startAiEdit({ mode, aspectRatio: format, targetDuration, quality, transcribe, language: 'es' })
      setJob(asJob(response))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const applyVariant = async (variantId: EditVariantId, dryRun: boolean): Promise<void> => {
    const result = job?.result
    if (!result) return
    if (dryRun) setCheckingVariant(variantId)
    else setBusyVariant(variantId)
    setNotice(null)
    try {
      const applied = (await window.api.applyAiEditVariant({
        artifactId: result.planArtifact.id,
        variantId,
        expectedRevision: result.revision,
        includeHook: false,
        reframe: !result.plan.sequenceId,
        dryRun
      })) as ApplyResult
      if (dryRun) {
        setNotice(
          applied.ok
            ? `Comprobación correcta · ${Math.round(applied.sequenceDuration)} s · ${applied.verification?.issues?.length ?? 0} avisos`
            : 'Hay que revisar esta propuesta antes de aplicarla.'
        )
      } else {
        setNotice(`Aplicada como un solo paso de deshacer · ${Math.round(applied.sequenceDuration)} s`)
        setOpen(false)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setCheckingVariant(null)
      setBusyVariant(null)
    }
  }

  const result = job?.result
  const running = Boolean(job && ['queued', 'running'].includes(job.state))
  const percent = Math.round((job?.progress ?? 0) * 100)
  const footer = (
    <>
      {running && (
        <Button variant="danger" onClick={() => job && void window.api.cancelAiEditJob(job.id).then((value) => setJob(asJob(value)))}>
          Cancelar análisis
        </Button>
      )}
      {!running && (
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Cerrar
        </Button>
      )}
      {result && !running && (
        <Button
          onClick={() => {
            setJob(null)
            setNotice(null)
          }}
        >
          Analizar de nuevo
        </Button>
      )}
      {!result && !running && (
        <Button variant="primary" icon={IconEdicionIA} onClick={() => void start()}>
          Analizar y proponer
        </Button>
      )}
    </>
  )

  return (
    <>
      {variant === 'panel' ? (
        <Button
          icon={IconEdicionIA}
          aria-haspopup="dialog"
          className="w-full text-ia"
          onClick={() => setOpen(true)}
        >
          Proponer edición con IA
        </Button>
      ) : (
        <IconButton
          size="sm"
          variant="ghost"
          icon={IconEdicionIA}
          label="Proponer edición con IA"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="!text-ia"
        />
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Proponer edición con IA"
        description={nested
          ? 'Propone tres ediciones de esta secuencia. Se conserva el formato de imagen del proyecto.'
          : 'Analiza escenas, audio y voz, y propone tres ediciones que se pueden deshacer.'}
        size="lg"
        dismissible={!running}
        footer={footer}
      >
        {!result && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Field label="Formato del video">
              {(p) => (
                <Select {...p} value={mode} disabled={running} onChange={(event) => setMode(event.target.value as 'tiktok' | 'longform')}>
                  <option value="tiktok">Short o TikTok</option>
                  <option value="longform">Video largo</option>
                </Select>
              )}
            </Field>
            <Field label="Formato de imagen">
              {(p) => (
                <Select {...p} value={nested ? 'project' : aspectRatio} disabled={running || nested} onChange={(event) => setAspectRatio(event.target.value as '9:16' | '16:9')}>
                  {nested && <option value="project">Del proyecto</option>}
                  <option value="9:16">9:16 vertical</option>
                  <option value="16:9">16:9 horizontal</option>
                </Select>
              )}
            </Field>
            <Field label="Duración objetivo" aside="s">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={5}
                  max={600}
                  value={targetDuration}
                  disabled={running}
                  onChange={(event) => setTargetDuration(Math.max(5, Number(event.target.value)))}
                />
              )}
            </Field>
            <Field label="Modelo de voz">
              {(p) => (
                <Select {...p} value={quality} disabled={running} onChange={(event) => setQuality(event.target.value as 'fast' | 'quality')}>
                  <option value="fast">Tiny · rápido</option>
                  <option value="quality">Base · más calidad</option>
                </Select>
              )}
            </Field>
            <label className="col-span-2 flex min-h-8 items-center gap-2 text-body text-tx2 md:col-span-4">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--acc)]"
                checked={transcribe}
                disabled={running}
                onChange={(event) => setTranscribe(event.target.checked)}
              />
              Usar la voz y las palabras de reacción
            </label>
          </div>
        )}

        {running && (
          <div className="mt-3 rounded-lg border border-ia/30 bg-ia-bg/40 p-3" role="status" aria-live="polite">
            <div className="flex items-center justify-between gap-3 text-body text-tx1">
              <span>{job?.message ?? 'Empezando…'}</span>
              <span className="font-mono">{percent} %</span>
            </div>
            <div
              role="progressbar"
              aria-label="Progreso del análisis"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg3"
            >
              <div className="h-full rounded-full bg-ia" style={{ width: `${percent}%` }} />
            </div>
          </div>
        )}

        {job?.state === 'failed' && (
          <p role="alert" className="mt-3 rounded-md border border-danger/30 bg-danger/12 p-3 text-body text-danger">
            {job.error}
          </p>
        )}

        {result && (
          <>
            <div className="flex flex-wrap gap-2">
              <Badge>{result.summary.moments} momentos</Badge>
              <Badge>{result.summary.scenes} cambios de escena</Badge>
              <Badge>{result.summary.transcript.accepted} frases de voz</Badge>
              <Badge>{result.summary.transcript.rejected} descartadas</Badge>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              {result.plan.variants.map((item) => (
                <VariantCard
                  key={item.id}
                  variant={item}
                  checking={checkingVariant === item.id}
                  applying={busyVariant === item.id}
                  check={() => void applyVariant(item.id, true)}
                  apply={() => void applyVariant(item.id, false)}
                />
              ))}
            </div>
          </>
        )}

        <p role="status" aria-live="polite" className="mt-3 text-body text-tx2 empty:hidden">
          {notice}
        </p>
      </Dialog>
    </>
  )
}
