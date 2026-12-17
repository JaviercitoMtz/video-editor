# Guía de la interfaz (rediseño 2026-11)

Base visual común para todos los carriles del rediseño. Si una pieza nueva no
encaja en lo que hay aquí, añade el token, el icono o la variante en su sitio
(`tailwind.config.js`, `src/renderer/src/ui/`) y apúntalo en esta guía; no
escribas colores, tamaños ni iconos sueltos en una pantalla.

Origen: la propuesta aprobada «Rediseño total de la interfaz» (noviembre de 2026).

## Regiones

Nombres en español, iguales en la interfaz, en los nombres accesibles y en las
pruebas. Orden de foco: Barra superior → Paneles → Visor → Propiedades → Línea
de tiempo.

| Región | Qué es |
|---|---|
| **Barra superior** | Archivo, deshacer/rehacer, proyecto y formato, búsqueda, atajos, ajustes y Exportar. |
| **Paneles** | Riel de la izquierda y su panel: Medios, Textos, Efectos, Audio, Revisión, Estructura. |
| **Visor** | Imagen del programa y transporte. |
| **Propiedades** | Clip seleccionado, con pestañas por tipo. |
| **Línea de tiempo** | Barra de herramientas, regla, cabeceras de pista y clips. |

## Tokens

Definidos en `tailwind.config.js` (`theme.extend`) y expuestos como variables
CSS en `src/renderer/src/index.css` (`var(--acc)`, `var(--bg1)`…). En clases:
`bg-bg1`, `text-tx2`, `border-line2`, `bg-acc/14`, `bg-kind-text`.

| Token | Valor | Cuándo usarlo |
|---|---|---|
| `bg0` | #0a0c0f | Fondo de la app, alrededor del visor, pozo de los campos. |
| `bg1` | #111419 | Paneles. |
| `bg2` | #181c22 | Tarjetas, cabeceras, popovers. |
| `bg3` | #222831 | Control en reposo. |
| `bg4` | #2d343e | Control en hover. |
| `line` / `line2` | #262c35 / #39424e | Divisores / bordes de campos y capas flotantes. |
| `tx1` | #eef1f5 | Texto principal (16.3:1 sobre bg1). |
| `tx2` | #b9c1cc | Secundario y etiquetas de campo (10.2:1). |
| `tx3` | #8f99a7 | Terciario. **El gris más claro permitido** (6.4:1 sobre bg1, 5.1:1 sobre bg3). |
| `acc` | #4cc2ff | Foco, selección, herramienta o conmutador activo. |
| `pri` | #1f6fe5 | **Solo** Exportar y la acción principal de un diálogo. |
| `pri-hover` | #1b63ce | Fondo del botón primario al pasar el puntero. Conserva el texto blanco. |
| `ia` / `ia-bg` | #c6a6ff / #33215a | Todo lo que puso el agente. |
| `ok` | #3ecf8e | Aceptado, guardado. |
| `warn` | #f5b13d | Retocado, cambios sin guardar. |
| `danger` | #ff7a7a | Borrar, quitar, error. |
| `kind-video` | #2b5cae (borde `kind-video-edge` #6a9cf5) | Clip de video. |
| `kind-image` | #23708c (borde #5cc4e6) | Clip de imagen. |
| `kind-audio` | #1c6b4b (borde #4fcf95) | Clip de audio. |
| `kind-text` | #93500f (borde #f2a54a) | Clip de texto o subtítulo. |
| `kind-effect` | #6b3a9e (borde #bb8cf2) | Clip de efecto. |

Los colores de clip llevan texto blanco (5.6:1 a 7.7:1). Se llaman `kind-*` y
no `clip-*` porque `bg-clip-text` ya es una utilidad de Tailwind.

Opacidades añadidas: `/12` y `/14` (fondos de peligro y de activo). Sombras:
`shadow-pop` para capas flotantes. Capas: `z-popover` (200), `z-dialog` (300),
`z-tooltip` (400).

### Tipografía

| Clase | Tamaño | Uso |
|---|---|---|
| `text-title` | 15 px, 650 | Título de panel o de diálogo. |
| `text-body` | 13 px | Base: botones, campos, listas. Es el tamaño del `body`. |
| `text-label` | 12 px | Etiquetas de campo, ayudas, tooltips. |
| `text-micro` | 11 px | Mínimo absoluto: códigos de pista, regla, marca IA. Solo en `font-mono` o en negrita. |

- `font-sans`: Segoe UI Variable / Segoe UI / system-ui. Es la del `body`.
- `font-mono`: Cascadia Mono / Consolas. Para tiempos, números y atajos, con
  `tabular-nums` (ya aplicado a `.font-mono`, `input[type=number]`, `kbd`,
  `time` y `output`).
- Montserrat y las demás familias de `@fontsource` son **solo para subtítulos**.
  El visor (jassub/ASS) y la exportación fijan su familia explícitamente; no
  dependen de la fuente de la interfaz.
- Nada por debajo de 11 px y nada de etiquetas en mayúsculas con tracking.

## Reglas

- **Blancos**: 24 px mínimo absoluto, 32 px por defecto (`h-8`), 28 px en barras
  densas (`h-7`). Rejilla de 4 px: 8 px entre controles, 12 px entre secciones,
  12 a 14 px de margen en los paneles.
- **Contraste**: ningún texto bajo 4.5:1. Ningún gris más claro que `tx3`. No
  uses `text-neutral-500` en piezas nuevas.
- **Iconos**: Lucide, trazo 2 px; 16 px en botones, 14 px en filas densas
  (`size="sm"`), 20 px en el riel. Un icono sin texto **siempre** con nombre
  accesible y tooltip «Nombre (Atajo)»: usa `IconButton`, que lo exige.
- **Estados** (los aplican los primitivos):

| Estado | Aspecto |
|---|---|
| Reposo | `bg3` |
| Hover | `bg4` |
| Pulsado o activo | fondo `acc` al 14 %, texto `acc`, borde `acc` al 40 % (`aria-pressed`) |
| Foco | anillo de 2 px `acc` con 2 px de separación (global, `:focus-visible`; no lo quites con `outline-none`) |
| Deshabilitado | opacidad 40 %, `cursor: not-allowed` y tooltip con el motivo |
| Peligro | `danger` al 12 % de fondo; solo en Quitar o Borrar |

- **Ventanas emergentes**: siempre con `Popover`, `Menu` o `Dialog` (portal en
  `document.body`). Un `absolute` dentro de una barra con `overflow` se recorta:
  ese era el fallo de Snap, Mixer, Auto Subtitles y Markers.
- **Movimiento**: se respeta `prefers-reduced-motion` (regla global en
  `index.css`). Esa regla da a todo una transición de 0.01 ms; por eso las capas
  flotantes no se esconden con `visibility` antes de colocarse.
- **Pruebas**: los smokes buscan por **rol y nombre accesible en español según el
  glosario**, sin `data-testid`. Si cambias un nombre visible o accesible,
  cambia el smoke en el mismo trabajo.

## Primitivos

Todo se importa de `@renderer/ui`; los iconos de `@renderer/ui/icons`.

### Button

Variantes `normal` (defecto), `primary`, `danger`, `ghost`; tamaños `md` (32 px)
y `sm` (28 px). `pressed` pone `aria-pressed` y el aspecto activo. Con
`disabledReason` el botón queda `aria-disabled` y enfocable, y el tooltip dice
por qué.

```tsx
<Button variant="primary" icon={IconExportar}>Exportar</Button>
<Button size="sm" pressed={snapOn} icon={IconIman} iconAfter={IconDesplegar}>Imán</Button>
<Button icon={IconDividir} shortcut="S" tooltip="Dividir" disabled={!clip} disabledReason="Selecciona un clip">Dividir</Button>
```

### IconButton

`label` es obligatorio por tipos: es el `aria-label` y el texto del tooltip.

```tsx
<IconButton icon={IconDeshacer} label="Deshacer" shortcut="Ctrl+Z" variant="ghost" />
```

### Tooltip

Aparece con hover (450 ms) y al instante con foco de teclado; no roba el foco;
se cierra con Esc. `describe` lo enlaza con `aria-describedby` (úsalo cuando
añade información, no cuando repite el nombre).

```tsx
<Tooltip content="Mueve el corte entre dos clips" shortcut="R"><button>Rodar corte</button></Tooltip>
```

### Toolbar

`role="toolbar"`, un solo punto de Tab, ←/→ e Inicio/Fin entre elementos; los
campos y deslizadores conservan sus flechas. `ToolbarSeparator` entre grupos.

```tsx
<Toolbar label="Herramientas de la línea de tiempo">
  <Segmented label="Herramienta" value={tool} onChange={setTool} options={[
    { value: 'select', label: 'Seleccionar', icon: IconSeleccionar, shortcut: 'V' },
    { value: 'blade', label: 'Cuchilla', icon: IconCuchilla, shortcut: 'B' }]} />
  <ToolbarSeparator />
  <Button size="sm" icon={IconDividir}>Dividir</Button>
</Toolbar>
```

### Tabs

`tablist`/`tab`/`tabpanel`, activación automática con ←/→, Inicio y Fin.
`keepMounted` conserva montados (y ocultos) los paneles inactivos.

```tsx
<Tabs label="Propiedades del subtítulo" keepMounted items={[
  { id: 'texto', label: 'Texto', content: <TextoTab /> },
  { id: 'estilo', label: 'Estilo', content: <EstiloTab /> }]} />
```

### Popover

Panel en portal anclado a su disparador, se recoloca si no cabe, se cierra con
Esc (devuelve el foco), con clic fuera y cuando el foco sale. Pone
`aria-expanded`, `aria-controls` y `aria-haspopup` en el disparador. Tab desde el
disparador abierto entra en el panel; Tab desde el último elemento sale al
control siguiente al disparador.

```tsx
<Popover label="Imán" placement="top-start" className="w-60"
  trigger={(props) => <Button {...props} size="sm" icon={IconIman}>Imán</Button>}>
  {({ close }) => <Ajustes onDone={() => close()} />}
</Popover>
```

### Menu

`role="menu"` sobre `Popover`: ↑/↓, Inicio/Fin, Intro o Espacio; ↓/↑ en el
disparador lo abren en el primer o el último elemento. Elementos con icono,
atajo a la derecha, `hint`, `danger`, `disabled` (enfocables) y separadores.

```tsx
<Menu label="Avanzado" trigger={(p) => <Button {...p} size="sm" icon={IconMas}>Avanzado</Button>} items={[
  { id: 'roll', label: 'Rodar corte', icon: IconRodarCorte, shortcut: 'R', onSelect: roll },
  { id: 'sep', type: 'separator' },
  { id: 'nest', label: 'Anidar', icon: IconAnidar, disabled: true, hint: 'Selecciona dos clips o más', onSelect: nest }]} />
```

### Dialog

Modal en portal: `role="dialog"`, `aria-modal`, título enlazado con
`aria-labelledby`, foco atrapado, Esc y clic en el fondo cierran (salvo
`dismissible={false}`), el foco vuelve a donde estaba.

```tsx
<Dialog open={open} onClose={() => setOpen(false)} title="Exportar"
  footer={<><Button variant="ghost" onClick={cancel}>Cancelar</Button><Button variant="primary">Exportar</Button></>}>
  …
</Dialog>
```

### Field, Input, Select

`Field` enlaza etiqueta, control, ayuda y error (`aria-describedby`,
`aria-invalid`). `Input` y `Select` (32 px, `size="sm"` 28 px) o `controlClass()`
para un control propio.

```tsx
<Field label="Inicio" aside="s" help="Flechas: ±1 cuadro" error={err}>
  {(p) => <Input {...p} type="number" value={start} onChange={onStart} />}
</Field>
```

### Kbd, Chip, Badge, Segmented

```tsx
<Kbd>Ctrl+K</Kbd>
<Chip pressed={filter === 'subs'} count={7} onClick={() => setFilter('subs')}>Subtítulos</Chip>
<Badge tone="ia" srLabel="Del agente">IA</Badge>   {/* tonos: neutral, acc, ia, ok, warn, danger */}
<Segmented label="Al insertar" value={mode} onChange={setMode} options={[
  { value: 'insert', label: 'Insertar' }, { value: 'overwrite', label: 'Sobrescribir' }]} />
```

## Iconos (`src/renderer/src/ui/icons.ts`)

Único sitio que importa `lucide-react`. Si falta uno, añádelo allí con su nombre
del dominio y ponlo en esta tabla.

| Zona | Nombre → icono de Lucide |
|---|---|
| Barra superior | `IconArchivo` File · `IconAbrir` FolderOpen · `IconAbrirReel` FolderInput · `IconGuardar` Save · `IconGuardarComo` SaveAll · `IconRecuperar` History · `IconDeshacer` Undo2 · `IconRehacer` Redo2 · `IconFormatoVertical` RectangleVertical · `IconFormatoHorizontal` RectangleHorizontal · `IconBuscar` Search · `IconAtajos` Keyboard · `IconAjustes` Settings · `IconExportar` Upload · `IconEquipo` Cpu · `IconAviso` TriangleAlert |
| Riel | `IconMedios` Folder · `IconTextos` Captions · `IconEfectos` Sparkles · `IconAudio` AudioLines · `IconRevision` ListChecks · `IconEstructura` Flag |
| Visor | `IconAmpliar` Maximize · `IconReducir` Minimize2 · `IconReproducir` Play · `IconPausa` Pause · `IconIrAlInicio` SkipBack · `IconIrAlFinal` SkipForward · `IconCuadroAnterior` ChevronLeft · `IconCuadroSiguiente` ChevronRight |
| Barra de la línea de tiempo | `IconSeleccionar` MousePointer2 · `IconCuchilla` Slice · `IconRodarCorte` ArrowLeftRight · `IconDeslizarContenido` MoveHorizontal · `IconDesplazarClip` ArrowRightLeft · `IconDividir` Scissors · `IconRecortarInicio` ArrowLeftToLine · `IconRecortarFin` ArrowRightToLine · `IconBorrar` Trash2 · `IconBorrarCerrarHueco` FoldHorizontal · `IconEntrada` LogIn · `IconSalida` LogOut · `IconIman` Magnet · `IconMarcador` Bookmark · `IconMas` Ellipsis · `IconAlejar` ZoomOut · `IconAcercar` ZoomIn · `IconAjustar` Scan · `IconAnidar` Layers · `IconMulticamara` Columns2 |
| Cabeceras de pista | `IconBloqueada` Lock · `IconDesbloqueada` LockOpen · `IconVisible` Eye · `IconOculta` EyeOff · `IconConSonido` Volume2 · `IconSilenciada` VolumeX · `IconAnadir` Plus · `IconQuitar` Minus |
| Propiedades y tipos | `IconVideo` Film · `IconImagen` Image · `IconClipAudio` AudioWaveform · `IconSubtitulo` Captions · `IconTexto` Type · `IconEfecto` Sparkles · `IconCensura` SquareDashed · `IconAgente` Bot · `IconAceptar` Check · `IconDuplicar` Copy · `IconTiempo` Clock · `IconAjustesRapidos` SlidersHorizontal · `IconMezcla` SlidersVertical · `IconPersona` User · `IconColor` Palette · `IconTransicion` Blend · `IconMovimiento` Move · `IconVelocidad` Gauge · `IconFotogramaClave` Diamond · `IconCongelarCuadro` Snowflake · `IconEncuadre` Crop · `IconSepararAudio` Unlink · `IconVincular` Link · `IconVoz` Mic · `IconRetocar` Pencil |
| Generales | `IconDesplegar` ChevronDown · `IconPlegar` ChevronUp · `IconCerrar` X · `IconInfo` Info · `IconCorrecto` CircleCheck · `IconError` CircleAlert · `IconFiltrar` ListFilter |
| Línea de tiempo (R1) | `IconAgrupar` Group · `IconDesagrupar` Ungroup · `IconTextosEnLote` TextSelect · `IconEdicionIA` WandSparkles |
| Distribución y paneles (R2) | `IconPlegarPaneles` PanelLeftClose · `IconMostrarPaneles` PanelLeftOpen · `IconPlegarPropiedades` PanelRightClose · `IconMostrarPropiedades` PanelRightOpen · `IconFavorito` Star · `IconSubir` ArrowUp · `IconBajar` ArrowDown |

Las cabeceras de pista enseñan el **estado** con el icono (candado cerrado =
bloqueada) y la **acción** con el nombre accesible y `aria-pressed`
(«Desbloquear Subtítulos»).

## Glosario congelado

Toda la interfaz, tooltips y nombres accesibles incluidos, pasa a **español**. Se
mantienen en inglés solo los nombres propios (LUT, NVENC, Whisper, MTZ)
y las unidades.

| Término de hoy | Propuesta | Nota |
|---|---|---|
| Timeline | **Línea de tiempo** | |
| Track | **Pista** | |
| Clip | **Clip** | Es de uso común en español. |
| Playhead | **Cabezal** | Ya se usa en varios textos. |
| Split | **Dividir** (S) | |
| Blade | **Cuchilla** (B) | |
| Delete | **Borrar** | |
| Ripple delete / Ripple | **Borrar y cerrar hueco** | Dice lo que hace. |
| Trim (handles) | **Recortar** | Solo para la duración. |
| Trim start/end to playhead | **Recortar inicio/fin hasta el cabezal** (Q/W) | |
| Crop / «Recorte de fuente» | **Encuadre** | Para no confundirlo con recortar. |
| «Recorte por tiempo de fuente» / Slip | **Deslizar contenido** (Y) | Mueve lo que se ve sin mover el clip. |
| Roll | **Rodar corte** (R) | Mueve el corte entre dos clips. |
| Slide | **Desplazar clip** (U) | Mueve el clip entre sus vecinos. |
| In / Out | **Entrada / Salida** (I/O) | |
| Insert / Overwrite | **Insertar / Sobrescribir** | |
| Move: Reject/Overwrite/Insert/Stack/Swap | **Al soltar encima: No permitir / Sobrescribir / Insertar / Apilar / Intercambiar** | |
| Snap | **Imán** | |
| Marker | **Marcador** | |
| Keyframe | **Fotograma clave** | |
| Transition | **Transición** | |
| Fade in/out | **Fundido de entrada/salida** | |
| Nest / Unnest | **Anidar / Desanidar** | |
| Sequence / Master sequence | **Secuencia / Secuencia principal** | |
| Multicam | **Multicámara** | |
| Link / Unlink A/V | **Vincular / Desvincular audio** | |
| Detach audio | **Separar audio** | |
| Freeze frame | **Congelar cuadro** | Ya existe. |
| Speed ramp | **Rampa de velocidad** | |
| Mute / Lock / Hide | **Silenciar / Bloquear / Ocultar** | |
| Mixer / Gain / Pan | **Mezcla / Ganancia / Paneo** | |
| Noise reduction | **Reducir ruido** | |
| Scopes | **Monitores de color** | |
| Proxy | **Copia ligera (proxy)** | |
| Preset | **Preajuste** | Ya se usa. |
| Outline / Shadow | **Contorno / Sombra** | |
| Media / Media bin | **Medios** | |
| Source viewer | **Visor de origen** | |
| Properties | **Propiedades** | |
| Export / Render | **Exportar** | |
| Canvas / aspect ratio | **Formato** | |
| Batch (lote) | **Lote** | |
| Agent clips | **Lo que puso el agente** / **Revisión** | |
| «Marcar como propio» | **Aceptar** | Mismo efecto: pasa a ser del dueño. |
| Undo / Redo | **Deshacer / Rehacer** | |
| Save / Save as | **Guardar / Guardar como** | |
| Shortcuts | **Atajos** | |
| Fit | **Ajustar** | |

## Búsqueda de acciones (Ctrl+K, tanda R2)

«Buscar acción, clip o texto» abre una paleta (`app/ActionSearch.tsx`) con
tres grupos: **Acciones**, **Textos del proyecto** y **Medios**. No es un
primitivo nuevo: es un diálogo propio (`role="dialog"`, `aria-modal`) con un
`combobox` y un `listbox` cableados con `aria-activedescendant`.

- **Registro** (`app/actions.ts`): cada acción es
  `{ id, nombre, grupo, icono, atajo?, palabras?, disponible?(ctx) → true | motivo, estado?(ctx), ejecutar() }`.
  Una acción nueva del editor se añade allí con el nombre del glosario, el
  mismo atajo que su botón y, si no siempre se puede, el motivo que da su
  tooltip deshabilitado. `ejecutar` llama al store o a un evento; nunca copia
  lógica de edición.
- **Búsqueda** (`app/action-search.ts`): sin acentos ni mayúsculas, por
  palabras y con los sinónimos de `palabras`. Con el campo vacío salen
  *Recientes* y *Más usadas* (historial en `localStorage`, por persona).
- **Eventos `window`** (`app/editor-events.ts`):

| Evento | `detail` | Quién lo escucha |
|---|---|---|
| `editor:panel` | `medios`, `textos`, `efectos`, `audio`, `revision`, `estructura` | `Layout` (abre ese panel del riel) |
| `editor:action` | `abrir`, `abrir-reel`, `guardar`, `guardar-como`, `recuperar`, `exportar`, `exportar-rapido`, `atajos`, `ajustes`, `buscar`, `ajustar-zoom`, `importar-subtitulos`, `exportar-subtitulos`, `pegar-atributos`, `seguir-sujeto` | Cada herramienta escucha su propia acción con `useAppAction`. |
| `editor:transcript` | Sin datos | `openTranscriptEditor` abre Textos y conserva la solicitud hasta que el panel esté montado. |
| `editor:reference-preview` | Sin datos | `openReferencePreview` pide al visor la prueba de MP4. |
| `editor:text-tab` | `titulos`, `subtitulos`, `lista` | `TextsPanel`. La función `openTextTab` abre el panel y lleva el foco a la herramienta. |
| `editor:source` | id del medio | `Layout` (visor de origen) |
| `editor:reveal-clip` | id del clip | `Timeline` (desplaza hasta el clip) |

- **Iconos añadidos**: `IconCopiar` ClipboardCopy · `IconPegar` ClipboardPaste ·
  `IconSinResultados` SearchX.

## Distribución de la ventana (tanda R2)

`app/Layout.tsx`. De arriba abajo: **Barra superior** (48 px) · fila central ·
**Línea de tiempo** a todo el ancho. La fila central es: **Paneles** (riel de
60 px y panel activo) · **Visor** · **Propiedades**.

| | 1920 | 1366 | Límites |
|---|---|---|---|
| Panel izquierdo | 320 px | 272 px | 220–480 px |
| Propiedades | 360 px | 312 px | 260–520 px |
| Línea de tiempo | 40 vh (44 vh en proyectos horizontales) | igual | Hasta 65 vh según altura disponible |

Al ampliar la interfaz, `timelineLimits` reserva espacio para la barra de
48 px, el separador y 158 px de herramientas. El mínimo de la línea de
tiempo se ajusta entre 22 y 31 vh. Volver al tamaño anterior recupera el
porcentaje guardado. Si Propiedades dispone de 300 px de alto o menos,
la cabecera y los controles se desplazan juntos.

- Los tamaños por defecto cambian a partir de 1700 px de ancho. El visor nunca
  baja de 320 px: los paneles ceden.
- Tres bordes se arrastran (`app/Splitter.tsx`, `role="separator"`, enfocables;
  flechas mueven 16 px o 2 vh, Mayús ×4, Inicio/Fin a los límites): «Ancho del
  panel», «Ancho de Propiedades» y «Altura de la línea de tiempo». Se recuerdan en
  `localStorage` (`editor.layout.*`; la altura, aparte para vertical y
  horizontal).
- Atajos (en `Layout`, no en `useGlobalShortcuts`): **Ctrl+B** pliega o muestra el
  panel, **Ctrl+Alt+B** Propiedades, **F** amplía el visor (oculta paneles y línea
  de tiempo; «Ampliar visor» / «Reducir visor» arriba a la derecha del visor) y
  **Alt+1…6** abre cada panel. No actúan en campos de texto, con un diálogo
  modal abierto ni dentro de `data-editor-shortcuts="off"`.
- Por debajo de 1000 px se abre un solo lateral a la vez.

### Riel y paneles

En `app/PanelRail.tsx` el «Riel de paneles» es un `tablist` vertical.
↑/↓, Inicio y Fin cambian de panel. Un clic en la pestaña abierta lo pliega.
Cada panel es un `tabpanel` con el nombre de su pestaña. Revisión muestra
cuántas piezas del agente quedan pendientes.

La altura libre determina el tamaño por pestaña. Con 52 o 40 px se ven el
icono y la etiqueta. Con 32 o 24 px se ve el icono y se conserva el nombre
para el lector de pantalla y la ayuda con el atajo. Si tampoco cabe la
opción de 24 px, el riel se desplaza para mantener visible el foco.

| Id | Pestaña | Contenido |
|---|---|---|
| `medios` | Medios (Alt+1) | Subpestañas Proyecto (importar, búsqueda, chips de tipo, cuadrícula; menú ⋯ por medio) y Visor de origen. |
| `textos` | Textos (Alt+2) | Títulos, Subtítulos y Lista. El botón «+ Texto» crea un texto sencillo desde las tres pestañas. |
| `efectos` | Efectos (Alt+3) | Búsqueda sin tildes, duración, favoritos, preajustes, Movimiento, Imagen y Censura. |
| `audio` | Audio (Alt+4) | Mezcla por pista, Quitar silencios, Música y sonidos. |
| `revision` | Revisión (Alt+5) | `AgentClipsPanel`. |
| `estructura` | Estructura (Alt+6) | Monitor multicámara, bloques de historia y marcadores. |

Cada panel usa `panels/PanelShell.tsx` (`PanelShell`, `PanelCard`,
`PanelSection`): título de 15 px con un dato corto al lado y acciones a la
derecha, contenido que se desplaza por dentro, sin desplazamiento lateral.

### Crear y reutilizar ajustes

- **Textos ▸ Títulos** ofrece Título de apertura, Nombre y cargo, Capítulo y
  Aviso. Cada tarjeta ofrece una vista previa estática (`.title-sample`). Al
  pulsarla, el clip queda seleccionado en el cabezal para editarlo en
  Propiedades. Si todas las pistas de texto están bloqueadas, se explica
  cómo habilitar la acción.
- **Textos ▸ Subtítulos** abre las herramientas de transcripción y de
  intercambio. Importar permite contar desde cero o desde el cabezal.
  Crea una pista nueva y Ctrl+Z deshace la importación. Los subtítulos
  importados son fijos y se conservan al transcribir de nuevo. Exportar
  guarda texto y tiempos de las pistas visibles de la secuencia activa en
  SRT o WebVTT. Se puede elegir una pista o incluir también títulos. La
  tipografía, los colores y las animaciones se conservan en el proyecto.
- **Textos ▸ Lista** reúne los filtros y la edición en lote. El filtro
  Subtítulos incluye tanto fijos como transcritos. Dentro de una secuencia
  anidada, la lista y los cambios de estilo se limitan a esa secuencia.
- **Pegar atributos** se abre con Ctrl+Alt+V, desde el menú del clip o con
  Ctrl+K. Con el foco en la línea de tiempo, copia un clip con Ctrl+C,
  selecciona los destinos y pulsa Ctrl+Alt+V. Al escribir en un campo,
  los atajos de montaje se suspenden. El diálogo indica cuántos clips
  se cambiarán y deja elegir grupos de ajustes.
  Excluye el origen, otros tipos, pistas bloqueadas y zonas de censura.
  Los puntos y fotogramas clave se adaptan a la duración del destino. Un
  Ctrl+Z deshace el pegado en todos los destinos.
- **Efectos ▸ Imagen** incluye Blanco y negro, Sepia y Negativo con
  intensidad animable. Actúan antes de los textos. Fundido a negro también
  cambia títulos y subtítulos. Ctrl+K inserta un efecto de un segundo por
  nombre. El panel permite elegir otra duración antes de colocarlo.
- **Proponer edición con IA** calcula la duración de la secuencia abierta.
  Si una propuesta dejaría el montaje sin medios, se explica por qué no
  puede aplicarse. Para cambiar el formato del lienzo hay que volver a la
  línea de tiempo principal.

### Editar por transcripción

Abre **Textos ▸ Subtítulos ▸ Editar por transcripción**. El diálogo usa
los subtítulos y las frases guardadas del visor de origen para la secuencia
abierta. **Transcribir con Whisper** permite trabajar sin crear subtítulos.
En **Origen de la voz**, Automático sigue la cámara activa y su micrófono
vinculado. Escoge una pista concreta para aislar una voz. El primer uso del
modelo de palabras puede requerir descargarlo.

Busca una frase y usa Intro o Mayús+Intro para recorrer coincidencias.
Arrastra sobre las palabras o amplía la selección con Mayús y las flechas.
La etiqueta distingue **Por palabra** de **Segmento completo** cuando faltan
tiempos fiables. **Oír original** y **Escuchar empalme** permiten comparar
el audio. **Cortar y cerrar hueco** recorta todas las pistas de la secuencia,
incluidas las pausas intermedias. Ctrl+Z recupera el montaje. El diálogo
explica si el corte afectaría a pistas bloqueadas, clips aceptados o palabras
parciales. Si cambia el proyecto, vuelve a abrir la transcripción.

### Sincronizar y cortar entre cámaras

Selecciona tomas de vídeo en pistas distintas y abre **Estructura ▸
Multicámara**. Si ya coinciden en el tiempo, pulsa **Crear multicámara**.
Para ajustar la sincronía, marca **Recortar al tramo común y sincronizar**.
Los desfases se expresan en segundos de cada fuente. **Sincronizar por
sonido** propone valores editables para 2–9 cámaras comparando el audio
con la cámara 1. Analiza hasta 45 s del montaje y 90 s de cada fuente, con
pasos de 10 ms. La confianza expresa la correlación del sonido. Ante
silencio o coincidencias ambiguas, ajusta a mano.

Revisa la duración común antes de pulsar **Recortar y agrupar**. Un clic
en otra toma o las teclas 1–9 con foco en el monitor cortan en el cabezal,
también durante la reproducción. El sonido vinculado cambia con la cámara.
Una voz o música independiente continúa. Cada corte se puede deshacer.

### Seguir un sujeto

Selecciona un texto, una zona de censura o un gráfico en una pista superior.
Abre **Seguir sujeto** desde Propiedades o Ctrl+K. Elige inicio del clip o
cabezal y un tramo de hasta 60 s. Dibuja un marco alrededor de un detalle
con contraste. Mayús y arrastre dibujan otro marco. El teclado permite mover
con flechas y redimensionar con Mayús y flechas. También hay campos en
porcentaje. La muestra mide como máximo 480 px de lado y el detalle debe
ocupar al menos 8 px por eje.

Revisa la ruta y prueba la posición encima, centrada o a la distancia
inicial. El análisis local compara hasta 15 muestras por segundo. Si pierde
el sujeto, indica el instante y pide confirmar el uso de los puntos
parciales. Revisa **todo** el tramo de una censura. Corrige sus puntos o
vuelve a analizar desde el cabezal si aparece un hueco. El montaje solo
cambia al aplicar. Ctrl+Z restaura la trayectoria anterior.

En **Animación ▸ Posición**, **Fijar punto de texto** guarda la posición en
el cabezal. Ajusta X e Y de cada punto y salta al anterior o siguiente. Los
controles de posición base desplazan el recorrido completo. **Pegar
atributos ▸ Trayectoria del texto** adapta los tiempos a otro título.

### Probar el resultado de exportación

**Probar MP4** está en el visor, en los avisos de imagen y audio y en Ctrl+K.
Usa los últimos ajustes de exportación en la secuencia abierta. Genera seis
segundos alrededor del cabezal o hasta quince segundos desde I si las marcas
I y O delimitan un intervalo válido. Admite hasta 4K, 60 fps, 64 MiB y tres
minutos de preparación. Se puede cancelar, pausar, buscar y volver a generar.
Al cerrar se descarta la prueba.

El visor rápido aproxima las LUT 3D regulares de hasta 65³ y 8 MiB con
WebGL2. Para comprobar el color, el movimiento estabilizado y la mezcla con
normalización, ecualizador o compresor, reproduce el MP4 de prueba. Para
valorar el nivel sonoro del programa completo, escucha la exportación final.

### Eventos públicos

```ts
// Abre un panel (búsqueda Ctrl+K, agente…): detail = id de la tabla anterior.
window.dispatchEvent(new CustomEvent('editor:panel', { detail: 'textos' }))
// Abre Medios ▸ Visor de origen con ese medio: detail = id del medio.
window.dispatchEvent(new CustomEvent('editor:source', { detail: assetId }))
```

Constantes y ayuda en `app/editor-events.ts` (`PANEL_IDS`, `PANEL_EVENT`, `SOURCE_EVENT`, `openPanel(id)`); `app/panel-ids.ts` solo las reexporta.

## Edición en el visor (tanda R4)

`player/CanvasOverlay.tsx` («Edición en el visor», `role="group"`, enfocable con
`tabIndex=-1`) dibuja encima de la imagen, sin tocar el render.

- **Censura** permite elegir rectángulo o elipse en Propiedades ▸ Zona.
  Los puntos de posición y tamaño se interpolan linealmente. Al editar una
  trayectoria se actualiza el punto del cabezal. Con una censura
  seleccionada y el cabezal en su tramo, su marco se mueve
  arrastrando dentro y cambia de tamaño con 8 tiradores (10 px visibles, 24 px
  de zona activa). Es un `group` enfocable con `aria-roledescription="zona de
  censura"` y nombre «Zona de censura: izquierda 20 %, arriba 30 %…»; flechas
  mueven 1 % (Mayús 5 %) y Alt+flechas cambian ancho y alto. Las demás censuras
  del cuadro salen con borde discontinuo y se eligen con clic. Fuera del tramo,
  aviso con «Ir al inicio de la censura»; en pista bloqueada, borde discontinuo
  `tx3` y aviso.
- **Modo dibujo** (`player/region-draw.ts`): «Dibujar zona en el visor» en
  Propiedades ▸ Zona, y automático al crear una censura desde Efectos. Cursor de
  cruz, arrastrar traza el rectángulo, Esc cancela.
- **Texto**: doble clic sobre un texto, o Intro con el texto seleccionado y el
  foco en el visor, abre «Texto del subtítulo» en el sitio (Intro guarda, Esc
  cancela, Mayús+Intro salto de línea; perder el foco guarda). Solo cambia
  `text`, como Propiedades ▸ Texto.
- Cada arrastre es un paso de deshacer (`beginGesture`/`endGesture`); las
  flechas se agrupan como los campos (`updateClipCoalesced`).
- La geometría pura está en `player/region-geometry.ts` (con pruebas).
- **Icono añadido**: `IconDibujarZona` Crosshair.

## Teclado de la línea de tiempo y regiones (tanda R3, carril A)

- **Un solo punto de Tab para los clips** (*roving tabindex*, `timeline/Timeline.tsx`
  y `timeline/clip-navigation.ts`): lo tiene el clip seleccionado o, sin selección,
  el primero que se ve. Ese clip queda siempre montado aunque la virtualización lo
  deje fuera. Mover el foco selecciona el clip y lo trae a la vista.
- **Regla de teclas**: con el foco **en un clip**, ←/→ van al clip anterior o
  siguiente de la pista, ↑/↓ al más cercano en el tiempo de la pista de arriba o
  de abajo (salta las vacías), Inicio/Fin al primero o al último de la pista e
  Intro a Propiedades (la abre si está plegada). S, Q/W, Supr y Mayús+Supr
  siguen igual; tras borrar, el foco pasa al clip vecino. **En cualquier otro
  sitio** ←/→ e Inicio/Fin mueven el cabezal como antes. **Ctrl+←/→** y
  **Ctrl+Inicio/Fin** mueven el cabezal desde cualquier sitio, también desde un
  clip; Mayús+←/→ (un segundo) también funciona en un clip. En modo Revisión
  mandan sus teclas (A, Alt+↑/↓, Mayús+Espacio, Intro, Supr).
- Los **tiradores de recorte** se ven al seleccionar el clip o pasar el ratón.
  Ocupan hasta un tercio de cada lado (máximo de 24 px). En clips de menos
  de 22 px se arrastra la zona superior para cambiar el inicio y la inferior
  para cambiar el fin. El editor indica qué limita el recorte. Con teclado
  se recorta con Q/W y con los campos de Propiedades.
- Al añadir medios, **Pista libre** conserva el tiempo elegido y busca espacio
  en otra pista si hace falta. El código subrayado en la cabecera identifica la
  pista destino de cada tipo. En **Avanzado** se puede elegir Insertar o Sobrescribir.
- **Cabeceras de pista**: los conmutadores (bloquear, ocultar, silenciar) son una
  barra (`Toolbar` «Estado de <pista>»): una parada, ←/→ entre ellos.
- **F6 / Mayús+F6** (`app/regions.ts`, escuchado en `Layout`): Barra superior →
  Paneles → Visor → Propiedades → Línea de tiempo, saltando las plegadas, al
  primer control de cada una. Funciona también desde un campo de texto; no con un
  diálogo modal abierto.
- **Anuncios** (`app/announcements.ts` + `app/Announcer.tsx`): una sola región
  `role="status"` `aria-live="polite"`, montada en `Layout`. Cualquier pieza
  llama a `announce('texto corto')`. Ya dicen: dividir, borrar, mover (y el
  motivo si no se pudo), deshacer, rehacer y el cambio de herramienta. El panel
  Revisión y el estado de guardado conservan sus propias regiones.
- **Eventos añadidos**:

| Evento | `detail` | Quién lo escucha |
|---|---|---|
| `editor:action` | `ajustar-zoom` | `Timeline` (lo emite la acción «Ajustar zoom» de la búsqueda) |
| `editor:focus-region` | `{ region: 'barra' \| 'paneles' \| 'visor' \| 'propiedades' \| 'linea', content?: boolean }` | `Layout` (abre la región si está plegada y la enfoca) |

## Repaso de conjunto (tanda R3, carril B)

- **Nombres de efectos**: una sola lista, `EFFECTS` en `src/shared/document/effects.ts`
  (`label` en español) y `EFFECT_LABELS` por identificador. `timeline/effect-names.ts`
  y `panels/properties-kit.tsx` solo la reexportan. Los identificadores (`shake`,
  `zoom-in`…) no se traducen: son de la API y de los proyectos guardados.
- **Preajustes de texto**. Los nombres se muestran en español. **Reel MTZ**
  usa el identificador `mtz-reel` en la API. **Archivo ▸ Abrir reel MTZ…**
  importa la carpeta que contiene `reel.json`.
- **Estado vacío** (`EmptyState` en `panels/PanelShell.tsx`): marco discontinuo
  `line2`, icono de 24 px en `tx3`, título opcional en `text-body` semibold, una línea
  en `text-label tx2` y como mucho una acción. Lo usan Medios, Textos, Efectos, Audio
  y Mezcla; Revisión usa el mismo marco con su guía.
- **Secciones plegables de Propiedades** (`Section` con `collapsible="<id>"` y
  `defaultOpen`): la cabecera pasa a ser un botón con `aria-expanded` y chevron; el
  estado se recuerda por sección en `localStorage` (`editor.properties.sections`).
  En Básico del video: Tiempo y Transiciones abiertas; Velocidad y volumen, Posición y
  tamaño y Encuadre plegadas.
- **Miniaturas de efectos** (`.effect-preview--<tipo>` en `index.css`): cada efecto
  tiene una pose fija distinta (se ve con movimiento reducido y en capturas) y un
  bucle corto solo con `prefers-reduced-motion: no-preference`. Las tarjetas
  de color (`.effect-preview--color`) son estáticas y comparan la imagen
  original a la izquierda con el resultado a la derecha.
