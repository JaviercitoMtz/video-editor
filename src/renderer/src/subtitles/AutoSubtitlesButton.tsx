import { useId } from 'react'
import { Badge, Button, Field, IconButton, Input, Popover, Select } from '@renderer/ui'
import { IconAjustes, IconSubtitulo } from '@renderer/ui/icons'
import { PanelCard } from '@renderer/panels/PanelShell'
import { TEXT_PRESETS } from './text-presets'
import { PRESET_NAMES } from './SubtitleEditor'
import { useAutoSubtitleController } from './auto-controller'

const LANGUAGES: Record<string, string> = { es: 'Español', en: 'Inglés', pt: 'Portugués', fr: 'Francés', it: 'Italiano', de: 'Alemán' }

/**
 * Subtítulos automáticos, a card of the Textos panel: Generar runs local
 * Whisper over the main video track; idioma, modelo, voces, longitud y estilo
 * are in «Opciones».
 */
export function AutoSubtitlesCard({ hasCaptions }: { hasCaptions: boolean }) {
  const helpId = useId()
  const { settings, busy, status, failed, configure, run } = useAutoSubtitleController()
  const { language, model, speakers, diarization, karaoke, maxChars, preset } = settings

  const languageName = LANGUAGES[language.trim()] ?? (language.trim() || 'Detectar idioma')

  return (
    <PanelCard title="Subtítulos automáticos" aside={<Badge>{languageName}</Badge>}>
      <div className="flex items-center gap-2">
        <Button
          className="min-w-0 flex-1"
          icon={IconSubtitulo}
          disabled={busy}
          disabledReason="Generando subtítulos…"
          aria-busy={busy}
          aria-describedby={helpId}
          onClick={() => void run()}
        >
          {hasCaptions ? 'Generar de nuevo' : 'Generar subtítulos'}
        </Button>
        <Popover
          id="auto-subtitle-settings"
          label="Opciones de los subtítulos automáticos"
          placement="bottom-end"
          className="w-72 space-y-3"
          trigger={(props) => <IconButton {...props} icon={IconAjustes} label="Opciones de los subtítulos automáticos" />}
        >
          <h3 className="text-body font-semibold text-tx1">Opciones</h3>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Idioma" help="Código ISO; vacío detecta">
              {(p) => (
                <>
                  <Input {...p} list="auto-subtitle-languages" value={language} onChange={(event) => configure({ language: event.target.value })} placeholder="es" />
                  <datalist id="auto-subtitle-languages">
                    {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                  </datalist>
                </>
              )}
            </Field>
            <Field label="Modelo">
              {(p) => (
                <Select {...p} value={model} onChange={(event) => configure({ model: event.target.value })}>
                  <option value="tiny">Tiny · rápido</option>
                  <option value="base">Base</option>
                  <option value="small">Small</option>
                  <option value="large">Large · con GPU</option>
                </Select>
              )}
            </Field>
            <Field label="Voces">
              {(p) => (
                <Select {...p} value={speakers} onChange={(event) => configure({ speakers: Number(event.target.value) })}>
                  <option value={1}>1 · sin separar</option>
                  <option value={2}>2 voces</option>
                  <option value={3}>3 voces</option>
                  <option value={4}>4 voces</option>
                </Select>
              )}
            </Field>
            <Field label="Máx. caracteres">
              {(p) => <Input {...p} type="number" min="12" max="80" value={maxChars} onChange={(event) => configure({ maxChars: Math.max(12, Number(event.target.value)) })} />}
            </Field>
          </div>
          <Field label="Separar voces" help="El modo neuronal descarga un modelo una vez y, si falla, usa el rápido.">
            {(p) => (
              <Select {...p} value={diarization} disabled={speakers < 2} onChange={(event) => configure({ diarization: event.target.value as typeof diarization })}>
                <option value="acoustic">Acústico rápido · sin conexión</option>
                <option value="neural">Neuronal WavLM · más preciso</option>
              </Select>
            )}
          </Field>
          <Field label="Estilo">
            {(p) => (
              <Select {...p} value={preset} onChange={(event) => configure({ preset: event.target.value })}>
                {TEXT_PRESETS.map((item) => <option key={item.id} value={item.id}>{PRESET_NAMES[item.id] ?? item.name}</option>)}
              </Select>
            )}
          </Field>
          <label className="flex min-h-8 items-center gap-2 text-body text-tx1">
            <input type="checkbox" className="size-4 accent-acc" checked={karaoke} onChange={(event) => configure({ karaoke: event.target.checked })} />
            Resaltar palabra a palabra (karaoke)
          </label>
        </Popover>
      </div>
      <p id={helpId} className="mt-2 text-label text-tx2">
        Transcribe en tu equipo. Conserva textos manuales y subtítulos fijos, bloqueados, aceptados o retocados.
      </p>
      {status && (
        <p role="status" aria-live="polite" className={failed ? 'mt-1 break-words text-label text-danger' : 'mt-1 break-words text-label text-acc'}>
          {status}
        </p>
      )}
    </PanelCard>
  )
}
