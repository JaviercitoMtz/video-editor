import { useState } from 'react'
import { Button, Dialog, IconButton, Kbd } from '@renderer/ui'
import { IconAtajos, IconBuscar } from '@renderer/ui/icons'
import { runAppAction, useAppAction } from './editor-events'

type Shortcut = { action: string; keys: string[] }
type Group = { title: string; items: Shortcut[] }

// Only shortcuts that exist today: useGlobalShortcuts, Player (Espacio),
// Timeline, TopBar (Ctrl+S), ExportButton (Ctrl+E) and ActionSearch (Ctrl+K).
// Each entry is one key combination; several entries are alternatives.
// «Paneles» and «Revisión» are ready for the shortcuts of those batches;
// a group without items is not shown.
export const SHORTCUT_GROUPS: Group[] = [
  {
    title: 'Reproducción',
    items: [
      { action: 'Reproducir o pausar', keys: ['Espacio'] },
      { action: 'Atrás sin audio, pausa y adelante', keys: ['J', 'K', 'L'] },
      { action: 'Más velocidad hacia atrás o adelante (hasta 4×)', keys: ['J J', 'L L'] },
      { action: 'Cuadro anterior o siguiente (en un clip, con Ctrl)', keys: ['←', '→'] },
      { action: 'Un segundo atrás o adelante', keys: ['Mayús+←', 'Mayús+→'] },
      { action: 'Ir al inicio o al final (en un clip, con Ctrl)', keys: ['Inicio', 'Fin'] }
    ]
  },
  {
    title: 'Línea de tiempo (con el foco en un clip)',
    items: [
      { action: 'Clip anterior o siguiente de la pista', keys: ['←', '→'] },
      { action: 'Clip más cercano de la pista de arriba o de abajo', keys: ['↑', '↓'] },
      { action: 'Primer o último clip de la pista', keys: ['Inicio', 'Fin'] },
      { action: 'Ir a Propiedades del clip', keys: ['Intro'] },
      { action: 'Mover el cabezal un cuadro', keys: ['Ctrl+←', 'Ctrl+→'] },
      { action: 'Cabezal al inicio o al final', keys: ['Ctrl+Inicio', 'Ctrl+Fin'] }
    ]
  },
  {
    title: 'Edición',
    items: [
      { action: 'Seleccionar o Cuchilla', keys: ['V', 'B'] },
      { action: 'Rodar corte, Deslizar contenido o Desplazar clip', keys: ['R', 'Y', 'U'] },
      { action: 'Marcar entrada, salida o quitar el rango', keys: ['I', 'O', 'X'] },
      { action: 'Dividir el clip seleccionado', keys: ['S'] },
      { action: 'Recortar inicio o fin hasta el cabezal', keys: ['Q', 'W'] },
      { action: 'Borrar el clip', keys: ['Supr', 'Retroceso'] },
      { action: 'Borrar y cerrar hueco', keys: ['Mayús+Supr'] },
      { action: 'Duplicar el clip', keys: ['Ctrl+D'] },
      { action: 'Copiar o pegar el clip', keys: ['Ctrl+C', 'Ctrl+V'] },
      { action: 'Pegar atributos del clip copiado', keys: ['Ctrl+Alt+V'] },
      { action: 'Agrupar o desagrupar clips', keys: ['Ctrl+G', 'Ctrl+Mayús+G'] },
      { action: 'Añadir un marcador', keys: ['M'] },
      { action: 'Deshacer', keys: ['Ctrl+Z'] },
      { action: 'Rehacer', keys: ['Ctrl+Y', 'Ctrl+Mayús+Z'] },
      { action: 'Acercar o alejar la línea de tiempo', keys: ['Ctrl+Rueda'] }
    ]
  },
  {
    title: 'Archivo',
    items: [
      { action: 'Guardar', keys: ['Ctrl+S'] },
      { action: 'Guardar como', keys: ['Ctrl+Mayús+S'] },
      { action: 'Exportar con los últimos ajustes', keys: ['Ctrl+E'] }
    ]
  },
  {
    title: 'Buscar',
    items: [
      { action: 'Buscar acción, clip o texto (también desde un campo de texto)', keys: ['Ctrl+K'] }
    ]
  },
  {
    title: 'Paneles',
    items: [
      { action: 'Medios, Textos, Efectos, Audio, Revisión o Estructura', keys: ['Alt+1', 'Alt+2', 'Alt+3', 'Alt+4', 'Alt+5', 'Alt+6'] },
      { action: 'Plegar o mostrar el panel izquierdo', keys: ['Ctrl+B'] },
      { action: 'Plegar o mostrar Propiedades', keys: ['Ctrl+Alt+B'] },
      { action: 'Ampliar o reducir el visor', keys: ['F'] },
      { action: 'Región siguiente o anterior (barra, paneles, visor, Propiedades, línea de tiempo)', keys: ['F6', 'Mayús+F6'] }
    ]
  },
  {
    title: 'Visor',
    items: [
      { action: 'Editar el texto seleccionado sobre la imagen (o doble clic en el texto)', keys: ['Intro'] },
      { action: 'Guardar el texto, cancelar o salto de línea', keys: ['Intro', 'Esc', 'Mayús+Intro'] },
      { action: 'Mover la zona de censura enfocada un 1 % (con Mayús, un 5 %)', keys: ['←', '→', '↑', '↓'] },
      { action: 'Cambiar el tamaño de la zona de censura enfocada', keys: ['Alt+←', 'Alt+→', 'Alt+↑', 'Alt+↓'] },
      { action: 'Salir del modo de dibujar zona', keys: ['Esc'] }
    ]
  },
  {
    title: 'Revisión (con el panel Revisión abierto)',
    items: [
      { action: 'Aceptar la pieza y pasar a la siguiente pendiente', keys: ['A'] },
      { action: 'Pieza siguiente o anterior', keys: ['Alt+↓', 'Alt+↑'] },
      { action: 'Repetir la pieza en bucle', keys: ['Mayús+Espacio'] },
      { action: 'Retocar la pieza en Propiedades', keys: ['Intro'] },
      { action: 'Quitar la pieza', keys: ['Supr'] }
    ]
  }
]

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
      {keys.map((combo, index) => (
        <span key={combo} className="flex items-center gap-1.5">
          {index > 0 && <span className="text-label text-tx3">o</span>}
          <Kbd className="h-6 px-2 text-label">{combo}</Kbd>
        </span>
      ))}
    </span>
  )
}

/** «Atajos» button of the top bar and the grouped shortcut sheet. */
export function ShortcutHelp() {
  const [open, setOpen] = useState(false)
  useAppAction('atajos', () => setOpen(true))
  const search = (): void => {
    setOpen(false)
    // After the sheet has given the focus back, so the search returns it there.
    window.setTimeout(() => runAppAction('buscar'), 0)
  }
  return (
    <>
      <IconButton icon={IconAtajos} label="Atajos de teclado" variant="ghost" onClick={() => setOpen(true)} />
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Atajos de teclado"
        description="Funcionan cuando el foco no está en un campo de texto, salvo Ctrl+K. Tab recorre los controles y entra en los clips en un solo paso (las flechas pasan de clip a clip); Ctrl o Mayús con clic, o arrastrar en un hueco, selecciona varios clips."
        size="lg"
      >
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg2 px-3 py-2.5">
          <span className="min-w-0 flex-1 text-body text-tx2">¿No sabes dónde está algo? Búscalo por su nombre: cada acción sale con su atajo.</span>
          <Button icon={IconBuscar} onClick={search} aria-keyshortcuts="Control+K">
            Buscar una acción…
            <Kbd>Ctrl+K</Kbd>
          </Button>
        </div>
        <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
          {SHORTCUT_GROUPS.filter((group) => group.items.length > 0).map((group) => (
            <section key={group.title} aria-labelledby={`atajos-${group.title}`} className={group.title === 'Edición' ? 'md:row-span-2' : undefined}>
              <h3 id={`atajos-${group.title}`} className="mb-2 text-body font-semibold text-tx1">{group.title}</h3>
              <dl className="divide-y divide-line">
                {group.items.map((item) => (
                  <div key={item.action} className="flex min-h-8 items-center justify-between gap-3 py-1">
                    <dt className="text-body text-tx2">{item.action}</dt>
                    <dd><Keys keys={item.keys} /></dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </Dialog>
    </>
  )
}
