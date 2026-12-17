import { create } from 'zustand'
import { EditorConflict, getDocumentTarget } from '@renderer/store/document-target'
import { runAutoSubtitles } from './auto'

interface SubtitleSettings {
  language: string
  model: string
  speakers: number
  diarization: 'acoustic' | 'neural'
  karaoke: boolean
  maxChars: number
  preset: string
}

interface SubtitleController {
  settings: SubtitleSettings
  busy: boolean
  status: string | null
  failed: boolean
  configure: (patch: Partial<SubtitleSettings>) => void
  run: () => Promise<void>
}

export const useAutoSubtitleController = create<SubtitleController>((set, get) => ({
  settings: {
    language: 'es', model: 'tiny', speakers: 1, diarization: 'acoustic',
    karaoke: true, maxChars: 32, preset: 'youtube-bold'
  },
  busy: false,
  status: null,
  failed: false,
  configure: patch => set(({ settings }) => ({ settings: { ...settings, ...patch } })),
  run: async () => {
    const { settings, busy } = get()
    if (busy) return
    const expectedTarget = getDocumentTarget()
    set({ busy: true, status: 'Empezando…', failed: false })
    try {
      const { preserved, segments } = await runAutoSubtitles({
        ...settings,
        expectedTarget,
        language: settings.language.trim() || undefined,
        onStatus: status => set({ status })
      })
      set({ status: segments.length === 0 ? 'No se detectó voz' : preserved > 0
        ? `Se conservaron ${preserved} subtítulos fijos, bloqueados, aceptados o retocados.`
        : null })
    } catch (error) {
      // The shared builder reports errors in English for the API.
      const message = error instanceof Error ? error.message : String(error)
      const status = error instanceof EditorConflict
        ? 'Cambió el proyecto o la secuencia. Vuelve a generar los subtítulos.'
        : /No video (track|clips)|Clip not found/.test(message)
          ? 'No hay vídeo o audio para transcribir en esta secuencia.'
          : `No se pudieron generar los subtítulos. Detalle técnico: ${message}`
      set({ status, failed: true })
    } finally {
      set({ busy: false })
    }
  }
}))
