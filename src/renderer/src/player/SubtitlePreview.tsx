import { useEffect, useRef, useState, type RefObject } from 'react'
import JASSUB from 'jassub'
import workerUrl from '../../../../node_modules/jassub/dist/worker/worker.js?worker&url'
import wasmUrl from '../../../../node_modules/jassub/dist/wasm/jassub-worker.wasm?url'
import modernWasmUrl from '../../../../node_modules/jassub/dist/wasm/jassub-worker-modern.wasm?url'
import bebasUrl from '@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff2?url'
import antonUrl from '@fontsource/anton/files/anton-latin-400-normal.woff2?url'
import oswaldRegularUrl from '@fontsource/oswald/files/oswald-latin-400-normal.woff2?url'
import oswaldBoldUrl from '@fontsource/oswald/files/oswald-latin-700-normal.woff2?url'
import montserratRegularUrl from '@fontsource/montserrat/files/montserrat-latin-400-normal.woff2?url'
import montserratBoldUrl from '@fontsource/montserrat/files/montserrat-latin-700-normal.woff2?url'
import poppinsRegularUrl from '@fontsource/poppins/files/poppins-latin-400-normal.woff2?url'
import poppinsBoldUrl from '@fontsource/poppins/files/poppins-latin-700-normal.woff2?url'
import robotoRegularUrl from '@fontsource/roboto/files/roboto-latin-400-normal.woff2?url'
import robotoBoldUrl from '@fontsource/roboto/files/roboto-latin-700-normal.woff2?url'
import type { ProjectDocument } from '@shared/types/document'
import { buildAss, visibleSubtitles } from '@shared/subtitles/ass'
import { programFadeOpacity, programFades } from '@shared/document/effects'
import { BUNDLED_FACES } from '@shared/subtitles/text-style'
import { useEditorStore } from '@renderer/store/editor-store'
import { prepareSubtitleAss } from '@renderer/subtitles/wrap-for-export'

class ReadySubtitleRenderer extends JASSUB {
  private closing = false
  override async resize(...args: Parameters<JASSUB['resize']>): Promise<void> {
    if (this.closing) return
    try {
      await this.ready
      if (!this.closing) await super.resize(...args)
    } catch (error) { if (!this.closing) throw error }
  }
  override async destroy(): Promise<void> {
    this.closing = true
    await this.ready
    await super.destroy()
  }
}

const bundledUrls = import.meta.glob<string>('../../../../resources/fonts/ve-*.ttf', {
  eager: true, import: 'default', query: '?url'
})

const FONTS = [
  bebasUrl,
  antonUrl,
  oswaldRegularUrl,
  oswaldBoldUrl,
  montserratRegularUrl,
  montserratBoldUrl,
  poppinsRegularUrl,
  poppinsBoldUrl,
  robotoRegularUrl,
  robotoBoldUrl,
  ...BUNDLED_FACES.map(face => bundledUrls[`../../../../resources/fonts/${face.file}`])
]

export function SubtitlePreview({
  doc,
  baseCanvasRef,
  onReadyChange
}: {
  doc: ProjectDocument
  baseCanvasRef: RefObject<HTMLCanvasElement | null>
  onReadyChange: (ready: boolean) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const fadeRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<JASSUB | null>(null)
  const trackUpdateRef = useRef<Promise<void>>(Promise.resolve())
  const [content, setContent] = useState<string>()
  const size = doc.canvas
  const [rect, setRect] = useState({ left: 0, top: 0, width: 0, height: 0 })

  useEffect(() => {
    const fades = programFades(doc)
    const overlay = fadeRef.current
    if (!overlay) return
    const sync = (time: number) => { overlay.style.opacity = String(programFadeOpacity(fades, time)) }
    sync(useEditorStore.getState().playhead)
    return useEditorStore.subscribe((state, previous) => {
      if (state.playhead !== previous.playhead) sync(state.playhead)
    })
  }, [doc])

  useEffect(() => {
    let current = true
    void prepareSubtitleAss(visibleSubtitles(doc), doc.canvas).then(ass => {
      if (current) setContent(ass)
    }).catch(() => {
      if (current) onReadyChange(false)
    })
    return () => { current = false }
  }, [doc, onReadyChange])

  useEffect(() => {
    const sync = (): void => {
      const base = baseCanvasRef.current
      const parent = hostRef.current?.parentElement
      if (!base || !parent) return
      const canvasRect = base.getBoundingClientRect()
      const parentRect = parent.getBoundingClientRect()
      setRect({
        left: canvasRect.left - parentRect.left,
        top: canvasRect.top - parentRect.top,
        width: canvasRect.width,
        height: canvasRect.height
      })
    }
    sync()
    const observer = new ResizeObserver(sync)
    if (baseCanvasRef.current) observer.observe(baseCanvasRef.current)
    if (hostRef.current?.parentElement) observer.observe(hostRef.current.parentElement)
    window.addEventListener('resize', sync)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [baseCanvasRef, size.height, size.width])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    // React StrictMode mounts effects twice in development. A canvas that has
    // transferred control to OffscreenCanvas can never transfer again, so each
    // renderer lifetime gets a fresh DOM canvas owned by this effect.
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    host.replaceChildren(canvas)
    let alive = true
    let frame = 0
    const renderer = new ReadySubtitleRenderer({
      canvas,
      subContent: content ?? buildAss([], size),
      // Always provide the worker explicitly. Vite's optimized JASSUB module
      // cannot resolve the package's internal relative worker URL in dev.
      workerUrl,
      wasmUrl,
      modernWasmUrl,
      fonts: FONTS,
      defaultFont: 'Roboto',
      queryFonts: false
    })
    rendererRef.current = renderer

    const render = (mediaTime: number): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!alive || host.dataset.ready !== 'true') return
        void renderer.manualRender({
          expectedDisplayTime: performance.now(),
          width: size.width,
          height: size.height,
          mediaTime
        }).catch(() => { if (alive) onReadyChange(false) })
      })
    }

    void renderer.ready
      .then(() => {
        if (!alive) return
        host.dataset.ready = 'true'
        onReadyChange(true)
        render(useEditorStore.getState().playhead)
      })
      .catch(() => {
        if (alive) {
          host.dataset.ready = 'false'
          onReadyChange(false)
        }
      })

    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (state.playhead !== previous.playhead) render(state.playhead)
    })
    return () => {
      alive = false
      cancelAnimationFrame(frame)
      unsubscribe()
      rendererRef.current = null
      onReadyChange(false)
      void renderer.destroy().catch(() => undefined)
      canvas.remove()
    }
    // Recreate only when canvas dimensions change; track content updates below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.width, size.height])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer || content === undefined) return
    trackUpdateRef.current = trackUpdateRef.current
      .catch(() => undefined)
      .then(async () => {
        await renderer.ready
        if (rendererRef.current !== renderer) return
        await renderer.renderer.setTrack(content)
        if (rendererRef.current !== renderer) return
        await renderer.manualRender(
          {
            expectedDisplayTime: performance.now(),
            width: size.width,
            height: size.height,
            mediaTime: useEditorStore.getState().playhead
          },
          true
        )
      })
      .catch(() => undefined)
  }, [content, size.height, size.width])

  return (
    <>
      <div
        ref={hostRef}
        style={rect}
        aria-hidden="true"
        data-subtitle-renderer="jassub"
        className="pointer-events-none absolute z-[5]"
      />
      <div
        ref={fadeRef}
        style={rect}
        aria-hidden="true"
        data-program-fade=""
        className="pointer-events-none absolute z-[6] bg-black opacity-0"
      />
    </>
  )
}
