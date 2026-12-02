import type { ReelNotice } from '@shared/clip-studio/reel'
import type { regenerateReel } from '@shared/clip-studio/regenerate'
import { clipTimelineEnd } from '@shared/document/ops'
import { Badge, Dialog } from '@renderer/ui'

type ReportItem = ReturnType<typeof regenerateReel>['report'][number]

export interface ReelNoticeEntry {
  group: string
  ref: string
  text: string
}

// Order of the groups in the dialog: what was lost first, then what changed.
const NOTICE_GROUPS: Record<ReelNotice['type'], string> = {
  omitted: 'Piezas omitidas',
  approximation: 'Aproximaciones',
  warning: 'Recomendaciones de la plantilla'
}

const REPORT_GROUPS: Record<ReportItem['reason'], string> = {
  'owner-edited': 'Se conservó tu edición',
  'owner-accepted': 'Se conservó la pieza aceptada',
  'owner-deleted': 'Se respetó tu borrado',
  'linked-to-owner-clip': 'Se conservó el enlace de audio y video',
  'overlaps-owner-clip': 'Se superpone con una pieza tuya'
}

const GROUP_ORDER = [...Object.values(NOTICE_GROUPS), ...Object.values(REPORT_GROUPS)]

/** Flattens the importer notices and the regeneration report into grouped entries. */
export function reelNoticeEntries(notices: ReelNotice[], report: ReportItem[]): ReelNoticeEntry[] {
  return [
    ...notices.map((notice) => ({ group: NOTICE_GROUPS[notice.type], ref: notice.ref, text: notice.reason })),
    ...report.map((item) => {
      const clip = item.proposed?.clip
      const proposal = clip
        ? `Nueva versión: ${'text' in clip ? `«${clip.text}»` : clip.origin?.label ?? item.ref} (${clip.start.toFixed(2)}–${clipTimelineEnd(clip).toFixed(2)} s)`
        : 'La nueva versión omite esta pieza'
      return { group: REPORT_GROUPS[item.reason], ref: item.ref, text: proposal }
    })
  ]
}

export function ReelNoticesDialog({ open, onClose, entries }: { open: boolean; onClose: () => void; entries: ReelNoticeEntry[] }) {
  const groups = GROUP_ORDER
    .map((title) => ({ title, items: entries.filter((entry) => entry.group === title) }))
    .filter((group) => group.items.length > 0)
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Avisos del reel"
      description={`${entries.length} ${entries.length === 1 ? 'aviso' : 'avisos'} del último reel de Clip Studio que abriste. La referencia identifica la pieza en reel.json.`}
    >
      {!groups.length && <p className="text-body text-tx3">No hay avisos.</p>}
      <div className="flex flex-col gap-5">
        {groups.map((group, index) => (
          <section key={group.title} aria-labelledby={`aviso-reel-${index}`}>
            <h3 id={`aviso-reel-${index}`} className="mb-2 flex items-center gap-2 text-body font-semibold text-tx1">
              {group.title}
              <Badge srLabel={`, ${group.items.length}`}>{group.items.length}</Badge>
            </h3>
            <ul className="divide-y divide-line rounded-lg border border-line bg-bg2">
              {group.items.map((item, itemIndex) => (
                <li key={itemIndex} className="flex flex-col gap-0.5 px-3 py-2">
                  <code className="break-all font-mono text-label text-tx3">{item.ref}</code>
                  <span className="text-body text-tx1">{item.text}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  )
}
