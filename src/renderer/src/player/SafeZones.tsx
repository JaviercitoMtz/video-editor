import type { CSSProperties } from 'react'
import { cx } from '@renderer/ui'

export type SafeZonePreset = 'none' | 'tiktok-reels' | 'shorts' | 'broadcast-16x9'

export const SAFE_ZONE_STORAGE_KEY = 'editor.safeZone'

export const SAFE_ZONE_OPTIONS: readonly { value: SafeZonePreset; label: string }[] = [
  { value: 'none', label: 'Sin guía' },
  { value: 'tiktok-reels', label: 'TikTok / Reels' },
  { value: 'shorts', label: 'Shorts' },
  { value: 'broadcast-16x9', label: 'Títulos 16:9' }
]

export interface SafeZoneBox {
  id: string
  label: string
  x: number
  y: number
  width: number
  height: number
  kind: 'blocked' | 'safe' | 'action' | 'title'
}

export interface SafeZoneLayout {
  preset: SafeZonePreset
  label: string
  blocked: readonly SafeZoneBox[]
  guides: readonly SafeZoneBox[]
}

const VALID_PRESETS = new Set<string>(SAFE_ZONE_OPTIONS.map((option) => option.value))

export function isSafeZonePreset(value: unknown): value is SafeZonePreset {
  return typeof value === 'string' && VALID_PRESETS.has(value)
}

export function readSafeZonePreset(storage?: Pick<Storage, 'getItem'> | null): SafeZonePreset {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage
    const raw = store?.getItem(SAFE_ZONE_STORAGE_KEY)
    return isSafeZonePreset(raw) ? raw : 'none'
  } catch {
    return 'none'
  }
}

export function writeSafeZonePreset(
  preset: SafeZonePreset,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage
    store?.setItem(SAFE_ZONE_STORAGE_KEY, preset)
  } catch {
    /* preference falls back to default on next session */
  }
}

// Normalized (0..1) overlays for common mobile vertical and 16:9 broadcast
// safe regions. Blocked areas mark platform UI chrome; guide boxes show the
// clear interior region without ever touching canvas pixels or exports.
const LAYOUTS: Record<SafeZonePreset, SafeZoneLayout> = {
  none: {
    preset: 'none',
    label: 'Sin guía',
    blocked: [],
    guides: []
  },
  'tiktok-reels': {
    preset: 'tiktok-reels',
    label: 'TikTok / Reels',
    blocked: [
      { id: 'top', label: 'Superior', x: 0, y: 0, width: 1, height: 0.12, kind: 'blocked' },
      { id: 'right', label: 'Botones', x: 0.84, y: 0.44, width: 0.16, height: 0.32, kind: 'blocked' },
      { id: 'bottom', label: 'Subtítulos / descripción', x: 0, y: 0.76, width: 1, height: 0.24, kind: 'blocked' }
    ],
    guides: [
      { id: 'safe', label: 'Zona segura', x: 0.04, y: 0.12, width: 0.8, height: 0.64, kind: 'safe' }
    ]
  },
  shorts: {
    preset: 'shorts',
    label: 'Shorts',
    blocked: [
      { id: 'top', label: 'Superior', x: 0, y: 0, width: 1, height: 0.11, kind: 'blocked' },
      { id: 'right', label: 'Botones', x: 0.85, y: 0.46, width: 0.15, height: 0.32, kind: 'blocked' },
      { id: 'bottom', label: 'Título / canal', x: 0, y: 0.78, width: 1, height: 0.22, kind: 'blocked' }
    ],
    guides: [
      { id: 'safe', label: 'Zona segura', x: 0.04, y: 0.11, width: 0.81, height: 0.67, kind: 'safe' }
    ]
  },
  'broadcast-16x9': {
    preset: 'broadcast-16x9',
    label: 'Títulos 16:9',
    blocked: [],
    guides: [
      { id: 'action', label: 'Acción segura 90 %', x: 0.05, y: 0.05, width: 0.9, height: 0.9, kind: 'action' },
      { id: 'title', label: 'Títulos seguros 80 %', x: 0.1, y: 0.1, width: 0.8, height: 0.8, kind: 'title' }
    ]
  }
}

export function getSafeZoneLayout(preset: SafeZonePreset): SafeZoneLayout {
  return LAYOUTS[preset]
}

function boxStyle(box: SafeZoneBox): CSSProperties {
  return {
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.width * 100}%`,
    height: `${box.height * 100}%`
  }
}

const GUIDE_BORDER: Record<Exclude<SafeZoneBox['kind'], 'blocked'>, string> = {
  safe: 'border-ok/80',
  action: 'border-tx1/70',
  title: 'border-warn/80'
}

const GUIDE_TEXT: Record<Exclude<SafeZoneBox['kind'], 'blocked'>, string> = {
  safe: 'text-ok',
  action: 'text-tx1',
  title: 'text-warn'
}

/**
 * Purely visual safe-zone guides rendered over the viewer canvas box.
 * Never intercepts pointer events and never modifies canvas output or exports.
 */
export function SafeZones({ preset }: { preset: SafeZonePreset }) {
  if (preset === 'none') return null
  const layout = getSafeZoneLayout(preset)

  return (
    <div
      aria-hidden="true"
      data-safe-zone={preset}
      className="pointer-events-none absolute inset-0 select-none overflow-hidden"
    >
      {layout.blocked.map((box) => (
        <div
          key={box.id}
          style={boxStyle(box)}
          className="absolute flex items-center justify-center overflow-hidden border border-danger/50 bg-danger/[0.16] p-1"
        >
          <span className="max-w-full truncate rounded bg-bg0/75 px-1.5 py-0.5 text-[10px] font-medium leading-none text-tx1">
            {box.label}
          </span>
        </div>
      ))}
      {layout.guides.map((box) => {
        const kind = box.kind === 'blocked' ? 'safe' : box.kind
        return (
          <div
            key={box.id}
            style={boxStyle(box)}
            className={cx(
              'absolute border border-dashed shadow-[0_0_0_1px_rgba(0,0,0,0.45)]',
              GUIDE_BORDER[kind]
            )}
          >
            <span
              className={cx(
                'absolute left-1.5 top-1.5 max-w-[calc(100%-12px)] truncate rounded bg-bg0/75 px-1.5 py-0.5 text-[10px] font-medium leading-none',
                GUIDE_TEXT[kind]
              )}
            >
              {box.label}
            </span>
          </div>
        )
      })}
    </div>
  )
}
