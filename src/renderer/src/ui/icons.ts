// The only place that imports icons from lucide-react. Each icon gets its
// domain name, so every lane uses the same drawing for the same action.
// Need a new one? Add it here (and to docs/interfaz.md), never import
// lucide-react directly from a screen.
export type { LucideIcon as Icon } from 'lucide-react'

export {
  // Barra superior
  File as IconArchivo,
  FolderOpen as IconAbrir,
  FolderInput as IconAbrirReel,
  Save as IconGuardar,
  SaveAll as IconGuardarComo,
  History as IconRecuperar,
  Undo2 as IconDeshacer,
  Redo2 as IconRehacer,
  RectangleVertical as IconFormatoVertical,
  RectangleHorizontal as IconFormatoHorizontal,
  Search as IconBuscar,
  Keyboard as IconAtajos,
  Settings as IconAjustes,
  Upload as IconExportar,
  Cpu as IconEquipo,
  TriangleAlert as IconAviso,

  // Riel de paneles
  Folder as IconMedios,
  Captions as IconTextos,
  Sparkles as IconEfectos,
  AudioLines as IconAudio,
  ListChecks as IconRevision,
  Flag as IconEstructura,

  // Visor y transporte
  Maximize as IconAmpliar,
  Minimize2 as IconReducir,
  Play as IconReproducir,
  Pause as IconPausa,
  SkipBack as IconIrAlInicio,
  SkipForward as IconIrAlFinal,
  ChevronLeft as IconCuadroAnterior,
  ChevronRight as IconCuadroSiguiente,

  // Barra de la línea de tiempo
  MousePointer2 as IconSeleccionar,
  Slice as IconCuchilla,
  ArrowLeftRight as IconRodarCorte,
  MoveHorizontal as IconDeslizarContenido,
  ArrowRightLeft as IconDesplazarClip,
  Scissors as IconDividir,
  ArrowLeftToLine as IconRecortarInicio,
  ArrowRightToLine as IconRecortarFin,
  Trash2 as IconBorrar,
  FoldHorizontal as IconBorrarCerrarHueco,
  LogIn as IconEntrada,
  LogOut as IconSalida,
  Magnet as IconIman,
  Bookmark as IconMarcador,
  Ellipsis as IconMas,
  ZoomOut as IconAlejar,
  ZoomIn as IconAcercar,
  Scan as IconAjustar,
  Layers as IconAnidar,
  Columns2 as IconMulticamara,

  // Cabeceras de pista
  Lock as IconBloqueada,
  LockOpen as IconDesbloqueada,
  Eye as IconVisible,
  EyeOff as IconOculta,
  Volume2 as IconConSonido,
  VolumeX as IconSilenciada,
  Plus as IconAnadir,
  Minus as IconQuitar,

  // Propiedades y tipos de clip
  Film as IconVideo,
  Image as IconImagen,
  AudioWaveform as IconClipAudio,
  Captions as IconSubtitulo,
  Type as IconTexto,
  Sparkles as IconEfecto,
  SquareDashed as IconCensura,
  Bot as IconAgente,
  Check as IconAceptar,
  Copy as IconDuplicar,
  Clock as IconTiempo,
  SlidersHorizontal as IconAjustesRapidos,
  SlidersVertical as IconMezcla,
  User as IconPersona,
  Palette as IconColor,
  Blend as IconTransicion,
  Move as IconMovimiento,
  Gauge as IconVelocidad,
  Diamond as IconFotogramaClave,
  Snowflake as IconCongelarCuadro,
  Crop as IconEncuadre,
  Unlink as IconSepararAudio,
  Link as IconVincular,
  Mic as IconVoz,
  Pencil as IconRetocar,

  // Generales
  ChevronDown as IconDesplegar,
  ChevronUp as IconPlegar,
  X as IconCerrar,
  Info as IconInfo,
  CircleCheck as IconCorrecto,
  CircleAlert as IconError,
  ListFilter as IconFiltrar,

  // Línea de tiempo (tanda R1): grupo, lote de textos y edición con IA
  Group as IconAgrupar,
  Ungroup as IconDesagrupar,
  TextSelect as IconTextosEnLote,
  WandSparkles as IconEdicionIA,

  // Búsqueda de acciones (tanda R2)
  ClipboardCopy as IconCopiar,
  ClipboardPaste as IconPegar,
  SearchX as IconSinResultados,

  // Revisión (tanda R2): navegar, repetir y devolver a pendiente
  ChevronUp as IconPiezaAnterior,
  ChevronDown as IconPiezaSiguiente,
  Repeat as IconRepetir,
  RotateCcw as IconVolverAPendiente,
  SquareCheckBig as IconAceptarTodas,
  SquareDashedMousePointer as IconSeleccionarLote,

  // Distribución y paneles izquierdos (tanda R2, carril A)
  Star as IconFavorito,
  ArrowUp as IconSubir,
  ArrowDown as IconBajar,
  PanelLeftClose as IconPlegarPaneles,
  PanelLeftOpen as IconMostrarPaneles,
  PanelRightClose as IconPlegarPropiedades,
  PanelRightOpen as IconMostrarPropiedades,

  // Edición directa en el visor (tanda R4)
  Crosshair as IconDibujarZona
} from 'lucide-react'
