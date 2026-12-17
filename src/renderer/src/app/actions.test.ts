import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createProject } from '@shared/document/ops'
import { EFFECTS } from '@shared/document/effects'
import { TITLE_TEMPLATES } from '@shared/subtitles/title-templates'
import type { ProjectDocument, TextClip, VideoClip } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { ACTIONS, SUGGESTED_ACTIONS, actionContext, availability } from './actions'

const action = (id: string) => {
  const found = ACTIONS.find((a) => a.id === id)
  if (!found) throw new Error(`unknown action ${id}`)
  return found
}

function project(): ProjectDocument {
  const doc = createProject({ name: 'Prueba', width: 1080, height: 1920 })
  doc.assets = [{ id: 'asset', type: 'video', path: 'C:/v.mp4', duration: 10 }]
  const video: VideoClip = { id: 'v1', assetId: 'asset', start: 0, inPoint: 0, outPoint: 4 }
  const text: TextClip = { id: 't1', start: 1, end: 2, text: 'hola', source: 'manual', style: {} as TextClip['style'] }
  doc.tracks[0].clips = [video] as never
  doc.tracks[2].clips = [text] as never
  return doc
}

const ctx = () => actionContext(useEditorStore.getState())

describe('action registry', () => {
  it('has unique ids, a name, a group and an icon for every action', () => {
    const ids = ACTIONS.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const a of ACTIONS) {
      expect(a.nombre).toBeTruthy()
      expect(a.grupo).toBeTruthy()
      expect(a.icono).toBeTruthy()
    }
    for (const id of SUGGESTED_ACTIONS) expect(ids).toContain(id)
  })

  it('covers the actions the search must offer', () => {
    const required = ['dividir', 'duplicar', 'borrar', 'borrar-cerrar-hueco', 'recortar-inicio', 'recortar-fin', 'deshacer',
      'rehacer', 'marcar-entrada', 'marcar-salida', 'reproducir', 'ir-inicio', 'ir-final', 'anadir-texto',
      'subtitulos-automaticos', 'quitar-silencios', 'abrir', 'abrir-reel', 'guardar', 'guardar-como', 'recuperar',
      'editar-transcripcion', 'monitor-multicamara', 'seguir-sujeto', 'probar-mp4',
      'exportar', 'exportar-rapido', 'atajos', 'ajustes', 'herramienta-select', 'herramienta-blade', 'iman', 'marcador',
      'ajustar-zoom', 'panel-medios', 'panel-textos', 'panel-efectos', 'panel-audio', 'panel-revision', 'panel-estructura']
    expect(ACTIONS.map((a) => a.id)).toEqual(expect.arrayContaining(required))
  })
})

describe('availability', () => {
  beforeEach(() => {
    useEditorStore.getState().setDoc(project())
    useEditorStore.setState({ selectedClipId: null, selectedClipIds: [], playhead: 0, activeSequenceId: null, clipboard: null })
  })

  it('asks for a clip before editing one', () => {
    for (const id of ['dividir', 'duplicar', 'borrar', 'borrar-cerrar-hueco', 'recortar-inicio', 'recortar-fin']) {
      expect(availability(action(id), ctx())).toBe('Selecciona un clip')
    }
  })

  it('asks for the playhead inside the clip before cutting it', () => {
    useEditorStore.getState().select('v1')
    useEditorStore.getState().setPlayhead(6)
    expect(availability(action('dividir'), ctx())).toBe('Pon el cabezal dentro del clip seleccionado')
    expect(availability(action('borrar'), ctx())).toBe(true)
    useEditorStore.getState().setPlayhead(1.5)
    expect(availability(action('dividir'), ctx())).toBe(true)
    expect(availability(action('recortar-fin'), ctx())).toBe(true)
  })

  it('explains undo, paste, markers and export when they cannot run', () => {
    const empty = createProject({ name: 'Vacío', width: 1920, height: 1080 })
    useEditorStore.setState({ doc: empty, past: [], future: [], activeSequenceId: 'seq' })
    expect(availability(action('deshacer'), ctx())).toBe('No hay nada que deshacer')
    expect(availability(action('rehacer'), ctx())).toBe('No hay nada que rehacer')
    expect(availability(action('pegar'), ctx())).toBe('Copia un clip primero')
    expect(availability(action('marcador'), ctx())).toBe('Los marcadores son de la secuencia principal')
    expect(availability(action('exportar'), ctx())).toBe('Añade un clip a la línea de tiempo primero')
    expect(availability(action('ajustar-zoom'), ctx())).toBe('El proyecto está vacío')
    expect(availability(action('agrupar'), ctx())).toBe('Selecciona dos clips o más')
  })

  it('always offers file, help and panel actions', () => {
    for (const id of ['abrir', 'guardar', 'recuperar', 'atajos', 'ajustes', 'panel-medios', 'subtitulos-automaticos']) {
      expect(availability(action(id), ctx())).toBe(true)
    }
  })
})

describe('running actions', () => {
  beforeEach(() => {
    useEditorStore.getState().setDoc(project())
    useEditorStore.setState({ selectedClipId: null, selectedClipIds: [], playhead: 0, activeSequenceId: null })
  })

  it('splits the selected clip at the playhead with the store', () => {
    useEditorStore.getState().select('v1')
    useEditorStore.getState().setPlayhead(2)
    action('dividir').ejecutar()
    expect(useEditorStore.getState().doc.tracks[0].clips).toHaveLength(2)
  })

  it.each(TITLE_TEMPLATES)('inserts an editable $id title and respects locked tracks', (template) => {
    const add = action('titulo-' + template.id)
    const before = useEditorStore.getState()
    before.setPlayhead(2.25)
    add.ejecutar()
    expect(ctx().selectedClip).toMatchObject({
      text: template.example, source: 'manual', start: 2.25, origin: { by: 'user' }, style: { color: expect.any(String) }
    })
    before.undo()
    expect(useEditorStore.getState().doc.tracks).toEqual(before.doc.tracks)
    before.updateTrackState(before.doc.tracks[2].id, { locked: true })
    const locked = useEditorStore.getState()
    expect(availability(add, ctx())).toMatch(/bloqueadas/)
    add.ejecutar()
    expect(useEditorStore.getState()).toBe(locked)
  })

  it.each(EFFECTS)('inserts one second of $label at the playhead and leaves it selected', effect => {
    const before = useEditorStore.getState()
    before.setPlayhead(1.25)
    action('efecto-' + effect.type).ejecutar()
    expect(ctx().selectedClip).toMatchObject({ effect: { type: effect.type }, start: 1.25, end: 2.25, origin: { by: 'user' } })
    before.undo()
    expect(useEditorStore.getState().doc.tracks).toEqual(before.doc.tracks)
  })

  it('trims the start to the playhead like Q', () => {
    useEditorStore.getState().select('v1')
    useEditorStore.getState().setPlayhead(1)
    action('recortar-inicio').ejecutar()
    const clip = useEditorStore.getState().doc.tracks[0].clips[0] as VideoClip
    expect(clip.start).toBeCloseTo(1)
    expect(clip.inPoint).toBeCloseTo(1)
  })

  it('adds a text at the playhead and selects it', () => {
    useEditorStore.getState().setPlayhead(3)
    action('anadir-texto').ejecutar()
    const st = useEditorStore.getState()
    const added = st.doc.tracks[2].clips.find((c) => c.id !== 't1') as TextClip
    expect(added.start).toBe(3)
    expect(st.selectedClipId).toBe(added.id)
  })

  it('switches the tool and toggles the magnet', () => {
    action('herramienta-blade').ejecutar()
    expect(useEditorStore.getState().timelineTool).toBe('blade')
    expect(action('herramienta-blade').estado?.(ctx())).toBe('Activa')
    const before = useEditorStore.getState().doc.snap?.enabled ?? true
    action('iman').ejecutar()
    expect(useEditorStore.getState().doc.snap?.enabled ?? true).toBe(!before)
  })

  it('asks other regions through window events', () => {
    const events: string[] = []
    const target = new EventTarget()
    vi.stubGlobal('window', Object.assign(target, { dispatchEvent: (e: Event) => { events.push(`${e.type}:${(e as CustomEvent).detail}`); return true } }))
    vi.stubGlobal('CustomEvent', class extends Event { detail: unknown; constructor(type: string, init?: { detail?: unknown }) { super(type); this.detail = init?.detail } })
    try {
      action('panel-revision').ejecutar()
      action('subtitulos-automaticos').ejecutar()
      action('importar-subtitulos').ejecutar()
      action('exportar-subtitulos').ejecutar()
      action('quitar-silencios').ejecutar()
      action('exportar').ejecutar()
      action('guardar-como').ejecutar()
    } finally {
      vi.unstubAllGlobals()
    }
    expect(events).toEqual([
      'editor:panel:revision', 'editor:panel:textos', 'editor:text-tab:subtitulos',
      'editor:action:importar-subtitulos', 'editor:action:exportar-subtitulos',
      'editor:panel:audio', 'editor:audio-tab:silencios', 'editor:action:exportar', 'editor:action:guardar-como'
    ])
  })
})
