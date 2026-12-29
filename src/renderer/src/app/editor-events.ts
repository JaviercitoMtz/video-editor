import { useEffect, useRef } from 'react'

// Window events shared between the regions of the editor, so one region can
// ask another to do something without importing its files.

/**
 * Left panels of the rail. Public contract: other parts of the editor (the
 * action search, the agent) open a panel with
 *   window.dispatchEvent(new CustomEvent('editor:panel', { detail: 'textos' }))
 * and `Layout` listens and opens the one asked for.
 */
export const PANEL_IDS = ['medios', 'textos', 'efectos', 'audio', 'revision', 'estructura'] as const
export type PanelId = (typeof PANEL_IDS)[number]
export const PANEL_EVENT = 'editor:panel'
/** Opens a medium in Medios ▸ Visor de origen; `detail` is the medium id. */
export const SOURCE_EVENT = 'editor:source'

export function isPanelId(value: unknown): value is PanelId {
  return typeof value === 'string' && (PANEL_IDS as readonly string[]).includes(value)
}

export function openPanel(panel: PanelId): void {
  window.dispatchEvent(new CustomEvent<PanelId>(PANEL_EVENT, { detail: panel }))
}

export type TextTab = 'titulos' | 'subtitulos' | 'lista'
export const TEXT_TAB_EVENT = 'editor:text-tab'
let pendingTextTab: TextTab | undefined

export function openTextTab(tab: TextTab): void {
  pendingTextTab = tab
  openPanel('textos')
  window.dispatchEvent(new CustomEvent<TextTab>(TEXT_TAB_EVENT, { detail: tab }))
}

export function takeTextTabRequest(): TextTab | undefined {
  const tab = pendingTextTab
  pendingTextTab = undefined
  return tab
}

export type AudioTab = 'mezcla' | 'silencios' | 'muletillas' | 'musica'
export const AUDIO_TAB_EVENT = 'editor:audio-tab'
let pendingAudioTab: AudioTab | undefined

/** Route to an Audio tool even when Audio must mount first. */
export function openAudioTab(tab: AudioTab): void {
  pendingAudioTab = tab
  openPanel('audio')
  window.dispatchEvent(new CustomEvent<AudioTab>(AUDIO_TAB_EVENT, { detail: tab }))
}

export function takeAudioTabRequest(): AudioTab | undefined {
  const tab = pendingAudioTab
  pendingAudioTab = undefined
  return tab
}

/**
 * Actions that today only live as buttons of the top bar. Whoever owns the
 * button listens with `useAppAction` and runs exactly what the button runs.
 */
export type AppActionId =
  | 'abrir'
  | 'abrir-reel'
  | 'guardar'
  | 'guardar-como'
  | 'recuperar'
  | 'exportar'
  | 'exportar-rapido'
  | 'importar-subtitulos'
  | 'exportar-subtitulos'
  | 'pegar-atributos'
  | 'seguir-sujeto'
  | 'atajos'
  | 'ajustes'
  | 'buscar'
  | 'ajustar-zoom'
export const APP_ACTION_EVENT = 'editor:action'

export function runAppAction(id: AppActionId): void {
  window.dispatchEvent(new CustomEvent<AppActionId>(APP_ACTION_EVENT, { detail: id }))
}

/** Runs `handler` when `editor:action` arrives with this id. The latest handler always runs. */
export function useAppAction(id: AppActionId, handler: () => void): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const listener = (event: Event): void => {
      if ((event as CustomEvent<AppActionId>).detail === id) ref.current()
    }
    window.addEventListener(APP_ACTION_EVENT, listener)
    return () => window.removeEventListener(APP_ACTION_EVENT, listener)
  }, [id])
}

/** Opens a media item in the source viewer (listened by `Layout`). */
export function openSource(assetId: string): void {
  window.dispatchEvent(new CustomEvent<string>(SOURCE_EVENT, { detail: assetId }))
}

/** Scrolls the timeline to a clip (listened by `Timeline`). */
export function revealClip(clipId: string): void {
  window.dispatchEvent(new CustomEvent<string>('editor:reveal-clip', { detail: clipId }))
}
