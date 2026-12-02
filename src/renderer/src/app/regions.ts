// The five regions of the window, in focus order (docs/interfaz.md, «Regiones»).
// F6 / Mayús+F6 move between them; `focusRegion` puts the focus in one.

export type RegionId = 'barra' | 'paneles' | 'visor' | 'propiedades' | 'linea'

export const REGION_ORDER: RegionId[] = ['barra', 'paneles', 'visor', 'propiedades', 'linea']

/** Accessible name of each region's landmark. */
export const REGION_NAMES: Record<RegionId, string> = {
  barra: 'Barra superior',
  paneles: 'Paneles',
  visor: 'Visor',
  propiedades: 'Propiedades',
  linea: 'Línea de tiempo'
}

/** Asks `Layout` to focus a region, opening it first when it is folded. */
export const FOCUS_REGION_EVENT = 'editor:focus-region'

export interface FocusRegionRequest {
  region: RegionId
  /** Focus the first control of the visible tab panel rather than the first Tab stop. */
  content?: boolean
}

export function requestRegionFocus(region: RegionId, content = false): void {
  window.dispatchEvent(new CustomEvent<FocusRegionRequest>(FOCUS_REGION_EVENT, { detail: { region, content } }))
}

export function regionElement(region: RegionId): HTMLElement | null {
  const name = REGION_NAMES[region]
  return (
    [...document.querySelectorAll<HTMLElement>('[aria-label]')].find(
      (element) =>
        element.getAttribute('aria-label') === name &&
        ['HEADER', 'ASIDE', 'MAIN', 'SECTION'].includes(element.tagName) &&
        !element.hidden &&
        element.getClientRects().length > 0
    ) ?? null
  )
}

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]'

function tabbable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) => element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest('[hidden], [inert]')
  )
}

/**
 * First useful control of a region: its first Tab stop or, with `content`,
 * the first control of the visible tab panel (Intro from a clip goes straight
 * to the fields of Propiedades). Without one, the region itself (tabindex -1).
 */
export function focusRegion(region: RegionId, content = false): boolean {
  const root = regionElement(region)
  if (!root) return false
  let target: HTMLElement | undefined
  if (content) {
    const panel = root.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')
    if (panel) {
      const controls = tabbable(panel)
      target = controls.find((control) => control.matches('input:not([readonly]), textarea:not([readonly]), select')) ?? controls[0]
    }
  }
  target ??= tabbable(root)[0]
  if (!target) {
    if (!root.hasAttribute('tabindex')) root.tabIndex = -1
    target = root
  }
  target.focus()
  return document.activeElement === target
}

/** The region that holds `element`, if any. */
export function regionOf(element: Element | null): RegionId | null {
  if (!element) return null
  for (const region of REGION_ORDER) {
    if (regionElement(region)?.contains(element)) return region
  }
  return null
}

/** Next region for F6 (`step` 1) or Mayús+F6 (`step` -1), skipping folded ones. */
export function nextRegion(from: RegionId | null, step: 1 | -1, available: (region: RegionId) => boolean): RegionId | null {
  const count = REGION_ORDER.length
  const start = from ? REGION_ORDER.indexOf(from) : step === 1 ? -1 : count
  for (let i = 1; i <= count; i++) {
    const region = REGION_ORDER[(((start + step * i) % count) + count) % count]
    if (available(region)) return region
  }
  return null
}
