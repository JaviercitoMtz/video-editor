import { useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { reorderStoryBlocks, storyBlocks } from '@shared/document/story'
import { MarkerList } from '@renderer/timeline/TimelineTools'
import { Button, IconButton, Input } from '@renderer/ui'
import { IconAnadir, IconBajar, IconSubir } from '@renderer/ui/icons'
import { PanelSection, PanelShell } from './PanelShell'
import { MulticamMonitor } from './MulticamMonitor'

function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${(seconds % 60).toFixed(1).padStart(4, '0')}`
}

/** Bloques de historia: each marker starts a block; moving a block carries all its tracks. */
export function StoryPanel() {
  const doc = useEditorStore(s => s.doc)
  const sequence = useEditorStore(s => s.activeSequenceId)
  const [label, setLabel] = useState('')
  const [status, setStatus] = useState('')
  const blocks = storyBlocks(doc)
  const blocked = doc.tracks.filter(t => t.locked && t.clips.length)
  const reason = sequence ? 'Sal de la secuencia para reordenar el proyecto' : blocked.length ? 'Desbloquea las pistas para mover bloques' : undefined
  const move = (index: number, delta: number): void => {
    const order = blocks.map(b => b.id)
    ;[order[index], order[index + delta]] = [order[index + delta], order[index]]
    try {
      const st = useEditorStore.getState()
      st.setPlaying(false)
      st.replaceDoc(reorderStoryBlocks(st.doc, order), false)
      st.setPlayhead(storyBlocks(useEditorStore.getState().doc)[index + delta].start)
      setStatus('Bloque movido con sus pistas, títulos y efectos. Ctrl+Z deshace todo el cambio.')
    } catch (e) {
      // The shared op answers in English for the API; the panel speaks Spanish.
      setStatus(e instanceof Error && /Desbloquea/.test(e.message) ? e.message : 'No se pudo mover el bloque.')
    }
  }
  return <div className="flex flex-col gap-2.5 text-body text-tx1" data-editor-shortcuts="off">
    <p className="text-label text-tx2">Cada marcador empieza un bloque. Al moverlo se llevan todas sus pistas: audio, capturas y títulos.</p>
    <div className="flex items-end gap-2">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-label text-tx2">Nombre del bloque
        <Input value={label} onChange={e => setLabel(e.target.value)} placeholder="Introducción, llamada, pruebas…" />
      </label>
      <Button icon={IconAnadir} aria-label="Iniciar bloque en el cabezal" tooltip="Iniciar bloque en el cabezal" onClick={() => { useEditorStore.getState().addMarker(undefined, label); setLabel('') }}>Bloque</Button>
    </div>
    {blocked.length > 0 && <p role="alert" className="text-label text-warn">Pistas bloqueadas: {blocked.map(t => t.name ?? t.id).join(', ')}. Desbloquéalas para mover bloques.</p>}
    {sequence && <p role="alert" className="text-label text-warn">Sal de la secuencia activa para reorganizar el proyecto completo.</p>}
    <ol className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Bloques de historia">{blocks.map((b, i) => <li key={b.id} className="flex items-center gap-1 border-b border-line px-1.5 py-1 last:border-b-0">
      <button type="button" className="flex min-h-8 min-w-0 flex-1 items-baseline gap-2 rounded-md px-1.5 text-left hover:bg-bg3" aria-label={`Ir al bloque ${i + 1}, ${b.label}, ${(b.end - b.start).toFixed(1)} segundos`} onClick={() => useEditorStore.getState().setPlayhead(b.start)}>
        <span aria-hidden="true" className="w-11 shrink-0 font-mono text-label text-tx3">{clock(b.start)}</span>
        <span aria-hidden="true" className="min-w-0 truncate">{i + 1}. {b.label}</span>
        <span aria-hidden="true" className="ml-auto shrink-0 font-mono text-label text-tx3">{(b.end - b.start).toFixed(1)} s</span>
      </button>
      <IconButton size="sm" variant="ghost" icon={IconSubir} label={`Subir ${b.label}`} disabled={i === 0 || Boolean(reason)} disabledReason={i === 0 ? 'Ya es el primero' : reason} onClick={() => move(i, -1)} />
      <IconButton size="sm" variant="ghost" icon={IconBajar} label={`Bajar ${b.label}`} disabled={i === blocks.length - 1 || Boolean(reason)} disabledReason={i === blocks.length - 1 ? 'Ya es el último' : reason} onClick={() => move(i, 1)} />
    </li>)}</ol>
    <p role="status" className="break-words text-label text-tx2">{status}</p>
  </div>
}

/** Estructura: story blocks and the markers (jump and editable label). */
export function StructurePanel() {
  const markers = useEditorStore(s => s.doc.markers)
  const sequence = useEditorStore(s => s.activeSequenceId)
  return <PanelShell title="Estructura" aside={`${markers?.length ?? 0} ${(markers?.length ?? 0) === 1 ? 'marcador' : 'marcadores'}`}>
    <div className="flex flex-col gap-5 p-3.5">
      <PanelSection title="Multicámara"><MulticamMonitor /></PanelSection>
      <PanelSection title="Bloques de historia"><StoryPanel /></PanelSection>
      <PanelSection title="Marcadores"><MarkerList disabledReason={sequence ? 'Los marcadores son de la secuencia principal' : undefined} /></PanelSection>
    </div>
  </PanelShell>
}
