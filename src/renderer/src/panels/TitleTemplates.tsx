import { useId, type CSSProperties } from 'react'
import { TITLE_TEMPLATES, titleTemplateFields } from '@shared/subtitles/title-templates'
import { resolveTextFont } from '@shared/subtitles/text-style'
import { useEditorStore } from '@renderer/store/editor-store'
import { addTextDisabledReason, addTitleAtPlayhead } from '@renderer/app/add-text'
import { cx } from '@renderer/ui'
import { PanelSection } from './PanelShell'

// The sample shows the real face, colours, outline and placement of each
// template. Its size follows the template's relative size against the card
// width (container units), kept between 11 and 20 px so it stays readable.
const SAMPLE_CANVAS = { width: 1920, height: 1080 }
const SAMPLE_CQI_PER_PX = 0.13
const SAMPLE_MIN = 11
const SAMPLE_MAX = 20
const OUTLINE_SCALE = 0.15

function sampleStyle(id: string): { text: CSSProperties; box: CSSProperties; uppercase: boolean } | null {
  const fields = titleTemplateFields(id, SAMPLE_CANVAS)
  if (!fields) return null
  const style = fields.style
  const font = resolveTextFont(style)
  const size = `clamp(${SAMPLE_MIN}px, ${(style.fontSize * SAMPLE_CQI_PER_PX).toFixed(1)}cqi, ${SAMPLE_MAX}px)`
  const outline = style.outlineWidth && style.outlineColor ? Math.max(1, Math.round(style.outlineWidth * OUTLINE_SCALE)) : 0
  const shadow = style.shadowColor && (style.shadowOffsetX || style.shadowOffsetY)
    ? `${Math.sign(style.shadowOffsetX ?? 0)}px ${Math.sign(style.shadowOffsetY ?? 0) * 2}px 0 ${style.shadowColor}`
    : undefined
  const vertical = style.y < 0.34 ? 'flex-start' : style.y > 0.66 ? 'flex-end' : 'center'
  const horizontal = style.align === 'left' ? 'flex-start' : style.align === 'right' ? 'flex-end' : 'center'
  return {
    uppercase: Boolean(style.uppercase),
    box: { alignItems: vertical, justifyContent: horizontal, textAlign: style.align ?? 'center' },
    text: {
      fontFamily: JSON.stringify(font.family),
      fontWeight: font.weight,
      fontStyle: style.italic ? 'italic' : undefined,
      fontSize: size,
      color: style.color,
      backgroundColor: style.background,
      padding: style.background ? '1px 5px' : undefined,
      WebkitTextStroke: outline ? `${outline}px ${style.outlineColor}` : undefined,
      paintOrder: outline ? 'stroke fill' : undefined,
      textShadow: shadow
    }
  }
}

function TitleSample({ id, example }: { id: string; example: string }) {
  const sample = sampleStyle(id)
  return (
    <span aria-hidden="true" className="title-sample" style={sample?.box}>
      <span className="title-sample__text" style={sample?.text}>
        {sample?.uppercase ? example.toUpperCase() : example}
      </span>
    </span>
  )
}

/**
 * Títulos listos: four starting points at the top of Textos. Each one lands
 * at the playhead on the first free text track, selected for editing in
 * Propiedades. Blocked together, with one visible reason, when no text track
 * can take it.
 */
export function TitleTemplates() {
  const tracks = useEditorStore((state) => state.doc.tracks)
  const reason = addTextDisabledReason(tracks)
  const id = useId()
  return (
    <PanelSection title="Títulos" aside={<span className="text-label text-tx3">en el cabezal</span>}>
      {reason && (
        <p id={`${id}-reason`} className="text-label text-warn">
          {reason}.
        </p>
      )}
      <ul aria-label="Títulos listos para editar" className="grid grid-cols-2 gap-2">
        {TITLE_TEMPLATES.map((template) => (
          <li key={template.id} className="min-w-0">
            <button
              type="button"
              aria-label={`Añadir ${template.name}`}
              aria-describedby={cx(`${id}-${template.id}`, `${id}-hint`, reason && `${id}-reason`)}
              aria-disabled={reason ? true : undefined}
              onClick={() => {
                if (!reason) addTitleAtPlayhead(template.id)
              }}
              className={cx(
                'flex h-full w-full flex-col rounded-lg border border-line bg-bg2 p-2 text-left outline-offset-[-2px]',
                reason ? 'cursor-not-allowed opacity-40' : 'hover:border-line2 hover:bg-bg3'
              )}
            >
              <TitleSample id={template.id} example={template.example} />
              <span className="mt-1.5 block break-words text-label font-semibold text-tx1">{template.name}</span>
              <span id={`${id}-${template.id}`} className="mt-0.5 block text-label leading-snug text-tx3">
                {template.description}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p id={`${id}-hint`} className="sr-only">
        Se añade en el cabezal y queda seleccionado para cambiar el texto en Propiedades.
      </p>
    </PanelSection>
  )
}
