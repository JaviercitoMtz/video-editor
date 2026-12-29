import { useEffect, useState, useRef } from 'react'
import { GripVertical } from 'lucide-react'

type Pane = 'visor' | 'paneles' | 'propiedades' | 'linea'
type Dock = 'left' | 'center' | 'right'
type Settings = { dock?: Dock; flipped?: boolean; above?: boolean; width?: number; split?: number }
const labels = { visor: 'Visor', paneles: 'Paneles', propiedades: 'Propiedades', linea: 'Línea de tiempo' }
const positions = {
  visor: ['Izquierda', 'Centro', 'Derecha'],
  paneles: ['Izquierda', 'Derecha'],
  propiedades: ['Izquierda', 'Derecha'],
  linea: ['Arriba', 'Abajo']
}
const docks: Dock[] = ['left', 'center', 'right']

function read(key: string): Settings {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}') || {}
  } catch {
    return {}
  }
}

export function useDock(vertical: boolean) {
  const format = vertical ? 'vertical' : 'normal'
  const [layouts, set] = useState(() => ({
    vertical: read('editor.dock.vertical'),
    normal: read('editor.dock.normal')
  }))
  const settings = layouts[format]
  const [drag, start] = useState<Pane | null>(null)
  const [target, highlight] = useState(-1)
  const update = (change: Settings, reset = false) => {
    const next = reset ? {} : { ...settings, ...change }
    set((all) => ({ ...all, [format]: next }))
    try {
      localStorage.setItem('editor.dock.' + format, JSON.stringify(next))
    } catch {
      /* session only */
    }
  }
  const origin = useRef<{ x: number; y: number } | null>(null)
  const stop = () => {
    origin.current = null
    start(null)
    highlight(-1)
  }
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stop()
    }
    window.addEventListener('keydown', cancel)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('keydown', cancel)
      window.removeEventListener('blur', stop)
    }
  }, [])

  const grip = (id: Pane, caption = false) => (
    <button
      type="button"
      aria-label={'Mover ' + labels[id]}
      title={'Arrastra para mover ' + labels[id] + ' · Doble clic para restablecer el espacio'}
      className="flex touch-none cursor-grab shrink-0 items-center gap-1 rounded px-1 py-1 text-label font-semibold text-tx2 hover:bg-bg2 hover:text-acc"
      onDoubleClick={() => update({}, true)}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        origin.current = { x: e.clientX, y: e.clientY }
      }}
      onPointerMove={(e) => {
        if (!origin.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        if (Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) < 5 && !drag) return
        start(id)
        const rect = e.currentTarget.closest('[data-workspace]')!.getBoundingClientRect()
        const fraction =
          id === 'linea' ? (e.clientY - rect.top) / rect.height : (e.clientX - rect.left) / rect.width
        const n = positions[id].length
        highlight(Math.max(0, Math.min(n - 1, Math.floor(fraction * n))))
      }}
      onPointerUp={() => {
        if (drag === id && target >= 0) {
          if (id === 'visor') update({ dock: docks[target] })
          else if (id === 'linea') update({ above: target === 0 })
          else update({ flipped: id === 'paneles' ? target === 1 : target === 0 })
        }
        stop()
      }}
      onLostPointerCapture={stop}
      onPointerCancel={stop}
    >
      <GripVertical size={15} />
      {caption && labels[id]}
    </button>
  )

  const overlay = drag && (
    <div
      className={
        'pointer-events-none absolute inset-0 z-[200] flex gap-2 bg-black/40 p-3 ' +
        (drag === 'linea' ? 'flex-col' : '')
      }
    >
      {positions[drag].map((label, i) => (
        <div
          key={label}
          className={
            'flex flex-1 items-center justify-center rounded-lg border-2 ' +
            (i === target ? 'border-acc bg-acc/20' : 'border-line2 bg-bg1/50')
          }
        >
          <span className="pointer-events-none rounded-md border border-line2 bg-bg1 px-4 py-2 font-semibold">
            {labels[drag]} · {label}
          </span>
        </div>
      ))}
    </div>
  )

  return { settings, update, grip, overlay }
}
