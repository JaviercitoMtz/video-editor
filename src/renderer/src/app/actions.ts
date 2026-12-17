import type { LucideIcon } from 'lucide-react'
import type { AnyClip, ProjectDocument } from '@shared/types/document'
import { clipTimelineEnd, findClip, projectDuration, projectSequenceView } from '@shared/document/ops'
import { useEditorStore, type TimelineTool } from '@renderer/store/editor-store'
import { addTextAtPlayhead, addTextDisabledReason, addTitleAtPlayhead } from './add-text'
import { TITLE_TEMPLATES } from '@shared/subtitles/title-templates'
import { EFFECTS } from '@shared/document/effects'
import { effectMeta } from '@renderer/panels/effects-catalog'
import { openTranscriptEditor } from '@renderer/subtitles/transcript-events'
import { openReferencePreview } from '@renderer/player/reference-preview-events'
import { trackingTarget } from '@shared/document/motion-tracking'
import { announce } from './announcements'
import {
  IconAbrir, IconAbrirReel, IconAcercar, IconAgrupar, IconAjustar, IconAjustes, IconAlejar, IconAtajos,
  IconAudio, IconBorrar, IconBorrarCerrarHueco, IconCopiar, IconCuchilla, IconDesagrupar, IconDeslizarContenido,
  IconDesplazarClip, IconDeshacer, IconDividir, IconDuplicar, IconEfectos, IconEntrada, IconEstructura,
  IconExportar, IconGuardar, IconGuardarComo, IconIman, IconIrAlFinal, IconIrAlInicio, IconMarcador, IconMedios,
  IconPegar, IconRecortarFin, IconRecortarInicio, IconRecuperar, IconRehacer, IconReproducir, IconRevision,
  IconRodarCorte, IconSalida, IconSeleccionar, IconSubtitulo, IconTexto, IconTextos
} from '@renderer/ui/icons'
import { openAudioTab, openPanel, openTextTab, runAppAction, type PanelId } from './editor-events'

/** What an action needs to know to say whether it can run now. */
export interface ActionContext {
  doc: ProjectDocument
  /** The sequence being edited (the main one when `activeSequenceId` is null). */
  view: ProjectDocument
  selectedClip: AnyClip | null
  selectedClipIds: string[]
  playhead: number
  isPlaying: boolean
  activeSequenceId: string | null
  canUndo: boolean
  canRedo: boolean
  hasClipboard: boolean
  editIn: number | null
  editOut: number | null
  timelineTool: TimelineTool
  /** Duration of the sequence being edited. */
  duration: number
}

type EditorState = ReturnType<typeof useEditorStore.getState>

export function actionContext(st: Pick<EditorState,
  'doc' | 'selectedClipId' | 'selectedClipIds' | 'playhead' | 'isPlaying' | 'activeSequenceId' | 'past' | 'future' |
  'clipboard' | 'editIn' | 'editOut' | 'timelineTool'>): ActionContext {
  const view = projectSequenceView(st.doc, st.activeSequenceId)
  return {
    doc: st.doc,
    view,
    selectedClip: st.selectedClipId ? findClip(st.doc, st.selectedClipId)?.clip ?? null : null,
    selectedClipIds: st.selectedClipIds,
    playhead: st.playhead,
    isPlaying: st.isPlaying,
    activeSequenceId: st.activeSequenceId,
    canUndo: st.past.length > 0,
    canRedo: st.future.length > 0,
    hasClipboard: Boolean(st.clipboard),
    editIn: st.editIn,
    editOut: st.editOut,
    timelineTool: st.timelineTool,
    duration: projectDuration(view)
  }
}

/** `true` when the action can run, or the reason why not («Selecciona un clip»). */
export type Availability = true | string

export type ActionGroup = 'Edición' | 'Reproducción' | 'Línea de tiempo' | 'Textos y audio' | 'Efectos' | 'Archivo' | 'Paneles' | 'Ayuda'

export interface EditorAction {
  id: string
  /** Name from the glossary (docs/interfaz.md). */
  nombre: string
  grupo: ActionGroup
  icono: LucideIcon
  /** Same text as the button tooltips and the shortcut sheet. */
  atajo?: string
  /** Synonyms and other words people use for it («cortar», «snap», «render»). */
  palabras?: string[]
  disponible?: (ctx: ActionContext) => Availability
  /** Short state shown at the right, e.g. «Activa» for the current tool. */
  estado?: (ctx: ActionContext) => string | undefined
  ejecutar: () => void
}

export function availability(action: EditorAction, ctx: ActionContext): Availability {
  return action.disponible?.(ctx) ?? true
}

const st = (): EditorState => useEditorStore.getState()
const ctx = (): ActionContext => actionContext(st())

// Reasons, worded as the toolbar's disabled tooltips.
const SELECT_CLIP = 'Selecciona un clip'
const needsClip = (c: ActionContext): Availability => (c.selectedClip ? true : SELECT_CLIP)
const needsCut = (c: ActionContext): Availability => {
  if (!c.selectedClip) return SELECT_CLIP
  const inside = c.playhead > c.selectedClip.start && c.playhead < clipTimelineEnd(c.selectedClip)
  return inside ? true : 'Pon el cabezal dentro del clip seleccionado'
}
const needsContent = (reason: string) => (c: ActionContext): Availability => (c.duration > 0 ? true : reason)

/** Q/W: the same rule and store call as the timeline toolbar and its shortcut. */
function trimToPlayhead(side: 'in' | 'out'): void {
  const s = st()
  const found = s.selectedClipId ? findClip(s.doc, s.selectedClipId) : undefined
  if (!found) return
  const clip = found.clip
  const end = clipTimelineEnd(clip)
  if (s.playhead <= clip.start || s.playhead >= end) return
  const assetDuration = 'assetId' in clip ? s.doc.assets.find((asset) => asset.id === clip.assetId)?.duration : undefined
  if (side === 'in') s.trim(clip.id, 'in', s.playhead - clip.start, assetDuration)
  else s.trim(clip.id, 'out', s.playhead - end, assetDuration)
}

/**
 * «Ajustar» needs the timeline's visible width, which only the timeline knows:
 * `Timeline` listens to `editor:action` with 'ajustar-zoom' and runs the same
 * code as its «Ajustar» button.
 */
function fitTimeline(): void {
  runAppAction('ajustar-zoom')
}

const tool = (id: TimelineTool, nombre: string, icono: LucideIcon, atajo: string, palabras: string[]): EditorAction => ({
  id: `herramienta-${id}`,
  nombre: `Herramienta ${nombre}`,
  grupo: 'Línea de tiempo',
  icono,
  atajo,
  palabras: ['herramienta', 'modo', ...palabras],
  estado: (c) => (c.timelineTool === id ? 'Activa' : undefined),
  ejecutar: () => st().setTimelineTool(id)
})

const panel = (id: PanelId, nombre: string, icono: LucideIcon, palabras: string[]): EditorAction => ({
  id: `panel-${id}`,
  nombre: `Ir al panel ${nombre}`,
  grupo: 'Paneles',
  icono,
  palabras: ['panel', 'abrir', 'mostrar', ...palabras],
  ejecutar: () => openPanel(id)
})

/** Every action of the search, in the order used for ties. */
export const ACTIONS: readonly EditorAction[] = [
  // Edición
  {
    id: 'dividir', nombre: 'Dividir', grupo: 'Edición', icono: IconDividir, atajo: 'S',
    palabras: ['cortar', 'partir', 'separar', 'split', 'cut', 'clip en el cabezal'],
    disponible: needsCut,
    ejecutar: () => { const id = st().selectedClipId; if (id) st().split(id) }
  },
  {
    id: 'duplicar', nombre: 'Duplicar', grupo: 'Edición', icono: IconDuplicar, atajo: 'Ctrl+D',
    palabras: ['clonar', 'repetir', 'copia', 'duplicate'],
    disponible: needsClip,
    ejecutar: () => { const id = st().selectedClipId; if (id) st().duplicate(id) }
  },
  {
    id: 'copiar', nombre: 'Copiar el clip', grupo: 'Edición', icono: IconCopiar, atajo: 'Ctrl+C',
    palabras: ['copy', 'portapapeles'],
    disponible: needsClip,
    ejecutar: () => { const id = st().selectedClipId; if (id) st().copy(id) }
  },
  {
    id: 'pegar', nombre: 'Pegar el clip', grupo: 'Edición', icono: IconPegar, atajo: 'Ctrl+V',
    palabras: ['paste', 'portapapeles'],
    disponible: (c) => (c.hasClipboard ? true : 'Copia un clip primero'),
    ejecutar: () => st().paste()
  },
  {
    id: 'pegar-atributos', nombre: 'Pegar atributos…', grupo: 'Edición', icono: IconPegar, atajo: 'Ctrl+Alt+V',
    palabras: ['copiar estilo', 'igualar color', 'encuadre', 'paste attributes', 'aplicar ajustes', 'copiar efectos'],
    disponible: c => c.hasClipboard ? needsClip(c) : 'Copia el clip de origen con Ctrl+C',
    ejecutar: () => runAppAction('pegar-atributos')
  },
  {
    id: 'borrar', nombre: 'Borrar', grupo: 'Edición', icono: IconBorrar, atajo: 'Supr',
    palabras: ['eliminar', 'suprimir', 'quitar clip', 'delete', 'remove'],
    disponible: needsClip,
    ejecutar: () => st().removeSelection(false)
  },
  {
    id: 'borrar-cerrar-hueco', nombre: 'Borrar y cerrar hueco', grupo: 'Edición', icono: IconBorrarCerrarHueco, atajo: 'Mayús+Supr',
    palabras: ['eliminar', 'suprimir', 'ripple', 'juntar', 'sin hueco'],
    disponible: needsClip,
    ejecutar: () => st().removeSelection(true)
  },
  {
    id: 'recortar-inicio', nombre: 'Recortar inicio hasta el cabezal', grupo: 'Edición', icono: IconRecortarInicio, atajo: 'Q',
    palabras: ['trim', 'cortar inicio', 'principio', 'acortar'],
    disponible: needsCut,
    ejecutar: () => trimToPlayhead('in')
  },
  {
    id: 'recortar-fin', nombre: 'Recortar fin hasta el cabezal', grupo: 'Edición', icono: IconRecortarFin, atajo: 'W',
    palabras: ['trim', 'cortar final', 'final', 'acortar'],
    disponible: needsCut,
    ejecutar: () => trimToPlayhead('out')
  },
  {
    id: 'agrupar', nombre: 'Agrupar clips', grupo: 'Edición', icono: IconAgrupar, atajo: 'Ctrl+G',
    palabras: ['grupo', 'group', 'unir'],
    disponible: (c) => (c.selectedClipIds.length > 1 ? true : 'Selecciona dos clips o más'),
    ejecutar: () => st().groupSelected()
  },
  {
    id: 'desagrupar', nombre: 'Desagrupar clips', grupo: 'Edición', icono: IconDesagrupar, atajo: 'Ctrl+Mayús+G',
    palabras: ['grupo', 'ungroup', 'separar'],
    disponible: (c) => (!c.selectedClip ? SELECT_CLIP : c.selectedClip.groupId ? true : 'El clip no está en un grupo'),
    ejecutar: () => st().ungroupSelected()
  },
  {
    id: 'deshacer', nombre: 'Deshacer', grupo: 'Edición', icono: IconDeshacer, atajo: 'Ctrl+Z',
    palabras: ['undo', 'atras', 'volver'],
    disponible: (c) => (c.canUndo ? true : 'No hay nada que deshacer'),
    ejecutar: () => st().undo()
  },
  {
    id: 'rehacer', nombre: 'Rehacer', grupo: 'Edición', icono: IconRehacer, atajo: 'Ctrl+Y',
    palabras: ['redo'],
    disponible: (c) => (c.canRedo ? true : 'No hay nada que rehacer'),
    ejecutar: () => st().redo()
  },
  {
    id: 'marcar-entrada', nombre: 'Marcar entrada', grupo: 'Edición', icono: IconEntrada, atajo: 'I',
    palabras: ['in', 'punto de entrada', 'rango', 'inicio del rango'],
    ejecutar: () => st().markIn()
  },
  {
    id: 'marcar-salida', nombre: 'Marcar salida', grupo: 'Edición', icono: IconSalida, atajo: 'O',
    palabras: ['out', 'punto de salida', 'rango', 'final del rango'],
    ejecutar: () => st().markOut()
  },

  // Reproducción
  {
    id: 'reproducir', nombre: 'Reproducir o pausar', grupo: 'Reproducción', icono: IconReproducir, atajo: 'Espacio',
    palabras: ['play', 'pause', 'pausa', 'parar', 'detener', 'ver'],
    estado: (c) => (c.isPlaying ? 'Reproduciendo' : undefined),
    ejecutar: () => st().setPlaying(!st().isPlaying)
  },
  {
    id: 'ir-inicio', nombre: 'Ir al inicio', grupo: 'Reproducción', icono: IconIrAlInicio, atajo: 'Inicio',
    palabras: ['principio', 'comienzo', 'home', 'cabezal'],
    ejecutar: () => st().setPlayhead(0)
  },
  {
    id: 'ir-final', nombre: 'Ir al final', grupo: 'Reproducción', icono: IconIrAlFinal, atajo: 'Fin',
    palabras: ['end', 'ultimo', 'cabezal'],
    ejecutar: () => st().setPlayhead(ctx().duration)
  },

  // Línea de tiempo
  tool('select', 'Seleccionar', IconSeleccionar, 'V', ['puntero', 'flecha', 'select']),
  tool('blade', 'Cuchilla', IconCuchilla, 'B', ['cortar', 'cuchillo', 'navaja', 'blade', 'razor']),
  tool('roll', 'Rodar corte', IconRodarCorte, 'R', ['roll', 'mover corte']),
  tool('slip', 'Deslizar contenido', IconDeslizarContenido, 'Y', ['slip']),
  tool('slide', 'Desplazar clip', IconDesplazarClip, 'U', ['slide']),
  {
    id: 'iman', nombre: 'Activar o desactivar el imán', grupo: 'Línea de tiempo', icono: IconIman,
    palabras: ['snap', 'magnet', 'pegar a los bordes', 'ajustar a bordes'],
    estado: (c) => ((c.doc.snap?.enabled ?? true) ? 'Activado' : 'Desactivado'),
    ejecutar: () => st().updateSnapSettings({ enabled: !(st().doc.snap?.enabled ?? true) })
  },
  {
    id: 'marcador', nombre: 'Añadir marcador', grupo: 'Línea de tiempo', icono: IconMarcador, atajo: 'M',
    palabras: ['marker', 'marca', 'nota', 'capitulo'],
    disponible: (c) => (c.activeSequenceId ? 'Los marcadores son de la secuencia principal' : true),
    ejecutar: () => st().addMarker()
  },
  {
    id: 'ajustar-zoom', nombre: 'Ajustar zoom a todo el proyecto', grupo: 'Línea de tiempo', icono: IconAjustar,
    palabras: ['zoom', 'ver todo', 'fit', 'encajar', 'acercar'],
    disponible: needsContent('El proyecto está vacío'),
    ejecutar: fitTimeline
  },
  {
    id: 'acercar', nombre: 'Acercar la línea de tiempo', grupo: 'Línea de tiempo', icono: IconAcercar, atajo: 'Ctrl+Rueda',
    palabras: ['zoom', 'ampliar', 'mas zoom'],
    ejecutar: () => st().setPixelsPerSecond(st().pixelsPerSecond * 1.25)
  },
  {
    id: 'alejar', nombre: 'Alejar la línea de tiempo', grupo: 'Línea de tiempo', icono: IconAlejar, atajo: 'Ctrl+Rueda',
    palabras: ['zoom', 'reducir', 'menos zoom'],
    ejecutar: () => st().setPixelsPerSecond(st().pixelsPerSecond * 0.8)
  },

  // Textos y audio
  {
    id: 'anadir-texto', nombre: 'Añadir texto en el cabezal', grupo: 'Textos y audio', icono: IconTexto,
    palabras: ['titulo', 'rotulo', 'escribir', 'letras', 'text', 'nuevo texto'],
    disponible: (c) => addTextDisabledReason(c.doc.tracks) ?? true,
    ejecutar: addTextAtPlayhead
  },
  ...TITLE_TEMPLATES.map((template): EditorAction => ({
    id: 'titulo-' + template.id, nombre: 'Añadir ' + template.name, grupo: 'Textos y audio', icono: IconTexto,
    palabras: ['plantilla', 'titulo', 'rotulo', template.id, template.description],
    disponible: (c) => addTextDisabledReason(c.doc.tracks) ?? true,
    ejecutar: () => addTitleAtPlayhead(template.id)
  })),
  {
    id: 'importar-subtitulos', nombre: 'Importar subtítulos', grupo: 'Textos y audio', icono: IconAbrir,
    palabras: ['abrir', 'cargar', 'archivo', 'srt', 'vtt', 'webvtt', 'captions'],
    ejecutar: () => runAppAction('importar-subtitulos')
  },
  {
    id: 'exportar-subtitulos', nombre: 'Exportar subtítulos', grupo: 'Textos y audio', icono: IconGuardar,
    palabras: ['guardar', 'archivo', 'srt', 'vtt', 'webvtt', 'captions'],
    ejecutar: () => runAppAction('exportar-subtitulos')
  },
  {
    id: 'subtitulos-automaticos', nombre: 'Subtítulos automáticos', grupo: 'Textos y audio', icono: IconSubtitulo,
    palabras: ['transcribir', 'transcripcion', 'captions', 'subtitular', 'whisper', 'generar subtitulos'],
    ejecutar: () => openTextTab('subtitulos')
  },
  {
    id: 'editar-transcripcion', nombre: 'Editar por transcripción', grupo: 'Edición', icono: IconSubtitulo,
    palabras: ['entrevista', 'cortar palabras', 'borrar frase', 'escuchar empalme', 'transcript'],
    ejecutar: openTranscriptEditor
  },
  {
    id: 'monitor-multicamara', nombre: 'Abrir monitor multicámara', grupo: 'Paneles', icono: IconEstructura,
    palabras: ['multicam', 'sincronizar cámaras por audio', 'ángulos', 'cambiar toma'],
    ejecutar: () => {
      openPanel('estructura')
      requestAnimationFrame(() => document.getElementById('multicam-monitor')?.focus())
    }
  },
  {
    id: 'seguir-sujeto', nombre: 'Seguir sujeto', grupo: 'Efectos', icono: IconEfectos,
    palabras: ['tracking', 'rastrear', 'seguir objeto', 'anclar texto', 'animar máscara', 'censura en movimiento'],
    disponible: c => {
      if (!c.selectedClip) return 'Selecciona un texto, una zona o un gráfico superpuesto'
      const target = trackingTarget(c.doc, c.selectedClip.id, c.activeSequenceId)
      return 'error' in target ? target.error : true
    },
    ejecutar: () => runAppAction('seguir-sujeto')
  },
  {
    id: 'probar-mp4', nombre: 'Probar MP4', grupo: 'Reproducción', icono: IconReproducir,
    palabras: ['prueba de exportación', 'vista previa real', 'LUT', 'estabilización', 'normalización de audio'],
    disponible: needsContent('Añade un clip para probar la exportación'),
    ejecutar: openReferencePreview
  },
  {
    id: 'lista-textos', nombre: 'Ver lista de textos', grupo: 'Textos y audio', icono: IconTextos,
    palabras: ['subtitulos', 'filtrar', 'edicion en lote', 'editar textos', 'buscar titulos'],
    ejecutar: () => openTextTab('lista')
  },
  {
    id: 'plantillas-titulos', nombre: 'Ver plantillas de títulos', grupo: 'Textos y audio', icono: IconTextos,
    palabras: ['rotulos', 'explorar', 'estilos', 'textos'],
    ejecutar: () => openTextTab('titulos')
  },
  {
    id: 'quitar-silencios', nombre: 'Quitar silencios', grupo: 'Textos y audio', icono: IconBorrarCerrarHueco,
    palabras: ['pausas', 'silencio', 'dead air', 'huecos', 'cortar silencios'],
    ejecutar: () => openAudioTab('silencios')
  },

  ...EFFECTS.map(({ type, label }): EditorAction => ({
    id: 'efecto-' + type, nombre: 'Añadir ' + label + ' (1 s)', grupo: 'Efectos', icono: IconEfectos,
    palabras: ['efecto', 'fx', type, effectMeta(type).keywords, effectMeta(type).description],
    ejecutar: () => {
      st().addEffect({ type }, st().playhead, 1)
      announce('Se añadió ' + label + ' durante un segundo. Ajusta la duración y la intensidad en Propiedades.')
    }
  })),

  // Archivo
  {
    id: 'abrir', nombre: 'Abrir proyecto', grupo: 'Archivo', icono: IconAbrir,
    palabras: ['open', 'cargar', 'archivo'],
    ejecutar: () => runAppAction('abrir')
  },
  {
    id: 'abrir-reel', nombre: 'Abrir reel MTZ', grupo: 'Archivo', icono: IconAbrirReel,
    palabras: ['importar reel', 'reel json', 'reel mtz', 'short'],
    ejecutar: () => runAppAction('abrir-reel')
  },
  {
    id: 'guardar', nombre: 'Guardar', grupo: 'Archivo', icono: IconGuardar, atajo: 'Ctrl+S',
    palabras: ['save', 'grabar'],
    ejecutar: () => runAppAction('guardar')
  },
  {
    id: 'guardar-como', nombre: 'Guardar como', grupo: 'Archivo', icono: IconGuardarComo, atajo: 'Ctrl+Mayús+S',
    palabras: ['save as', 'copia', 'otro archivo'],
    ejecutar: () => runAppAction('guardar-como')
  },
  {
    id: 'recuperar', nombre: 'Recuperar copias', grupo: 'Archivo', icono: IconRecuperar,
    palabras: ['recovery', 'restaurar', 'copia de seguridad', 'autoguardado', 'antes de abrir'],
    ejecutar: () => runAppAction('recuperar')
  },
  {
    id: 'exportar', nombre: 'Exportar', grupo: 'Archivo', icono: IconExportar,
    palabras: ['render', 'renderizar', 'mp4', 'export', 'sacar video', 'video final'],
    disponible: needsContent('Añade un clip a la línea de tiempo primero'),
    ejecutar: () => runAppAction('exportar')
  },
  {
    id: 'exportar-rapido', nombre: 'Exportar con los últimos ajustes', grupo: 'Archivo', icono: IconExportar, atajo: 'Ctrl+E',
    palabras: ['render', 'renderizar', 'mp4', 'export', 'rapido'],
    disponible: needsContent('Añade un clip a la línea de tiempo primero'),
    ejecutar: () => runAppAction('exportar-rapido')
  },

  // Ayuda
  {
    id: 'atajos', nombre: 'Atajos de teclado', grupo: 'Ayuda', icono: IconAtajos,
    palabras: ['teclas', 'shortcuts', 'ayuda', 'teclado'],
    ejecutar: () => runAppAction('atajos')
  },
  {
    id: 'ajustes', nombre: 'Ajustes', grupo: 'Ayuda', icono: IconAjustes,
    palabras: ['preferencias', 'configuracion', 'opciones', 'equipo', 'rendimiento', 'gpu', 'settings'],
    ejecutar: () => runAppAction('ajustes')
  },

  // Paneles
  panel('medios', 'Medios', IconMedios, ['biblioteca', 'importar', 'archivos', 'media', 'videos', 'imagenes']),
  panel('textos', 'Textos', IconTextos, ['subtitulos', 'titulos', 'rotulos']),
  panel('efectos', 'Efectos', IconEfectos, ['fx', 'censura', 'zoom', 'glitch', 'transiciones']),
  panel('audio', 'Audio', IconAudio, ['mezcla', 'mixer', 'sonido', 'musica', 'volumen', 'silencios']),
  panel('revision', 'Revisión', IconRevision, ['agente', 'ia', 'aceptar', 'revisar', 'pendientes']),
  panel('estructura', 'Estructura', IconEstructura, ['marcadores', 'historia', 'capitulos', 'bloques'])
]

/** Shown when the empty search has no history yet. */
export const SUGGESTED_ACTIONS = ['dividir', 'subtitulos-automaticos', 'quitar-silencios', 'exportar', 'atajos']
