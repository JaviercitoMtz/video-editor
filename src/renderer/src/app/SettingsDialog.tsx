import { useState } from 'react'
import { PerformancePanel } from '@renderer/panels/PerformancePanel'
import { Dialog, IconButton } from '@renderer/ui'
import { IconAjustes, IconEquipo } from '@renderer/ui/icons'
import { useAppAction } from './editor-events'

/**
 * «Ajustes» button of the top bar. For now it has one section, «Equipo y
 * rendimiento» (the same panel as the «PC» tab until the layout batch removes it).
 */
export function SettingsButton() {
  const [open, setOpen] = useState(false)
  useAppAction('ajustes', () => setOpen(true))
  return (
    <>
      <IconButton icon={IconAjustes} label="Ajustes" variant="ghost" onClick={() => setOpen(true)} />
      <Dialog open={open} onClose={() => setOpen(false)} title="Ajustes" size="md">
        <section aria-labelledby="ajustes-equipo" className="flex flex-col gap-3">
          <h3 id="ajustes-equipo" className="flex items-center gap-2 text-title text-tx1">
            <IconEquipo size={16} aria-hidden="true" className="text-tx3" />
            Equipo y rendimiento
          </h3>
          <PerformancePanel embedded />
        </section>
      </Dialog>
    </>
  )
}
