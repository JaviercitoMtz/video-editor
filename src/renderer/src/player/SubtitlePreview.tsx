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
import type { SubtitleCapture } from './frame-capture'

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

// An OffscreenCanvas worker can finish before Chromium presents its first
// WebGL bitmap. Probe a small copy, never the transferred canvas's context.
function subtitlePixels(canvas: HTMLCanvasElement) {
  const probe = document.createElement('canvas')
  probe.width = 160
  probe.height = 90
  const ctx = probe.getContext('2d', { willReadFrequently: true })
  if (!ctx) return true
  ctx.drawImage(canvas, 0, 0, probe.width, probe.height)
  return ctx.getImageData(0, 0, probe.width, probe.height).data.some(value => value !== 0)
}

export function SubtitlePreview({
  doc,
  baseCanvasRef,
  captureRef,
  onReadyChange
}: {
  doc: ProjectDocument
  baseCanvasRef: RefObject<HTMLCanvasElement | null>
  captureRef: RefObject<SubtitleCapture | null>
  onReadyChange: (ready: boolean) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const fadeRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<JASSUB | null>(null)
  const installedTrack = useRef<string | undefined>(undefined)
  const trackUpdateRef = useRef<Promise<void>>(Promise.resolve())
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
      subContent: buildAss([], size),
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
    installedTrack.current = undefined
    host.dataset.ready = 'false'

    const render = (mediaTime: number): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!alive || host.dataset.ready !== 'true') return
        void renderer.manualRender({
          expectedDisplayTime: performance.now(),
          width: size.width,
          height: size.height,
          mediaTime
        }).catch(() => {
          if (alive) {
            host.dataset.ready = 'false'
            onReadyChange(false)
          }
        })
      })
    }

    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (state.playhead !== previous.playhead) render(state.playhead)
    })
    captureRef.current = {
      async draw(mediaTime, signal) {
        await trackUpdateRef.current
        signal.throwIfAborted()
        if (!alive || host.dataset.ready !== 'true') return null
        cancelAnimationFrame(frame)
        // manualRender coalesces requests while the worker is busy. Wait for
        // the previous seek before asking for this particular ASS image.
        while (alive && renderer.busy) {
          await new Promise(requestAnimationFrame)
          signal.throwIfAborted()
        }
        if (!alive) return null
        // A first seek can coincide with the worker's initial resize. Retry
        // a transparent bitmap once. A fade may legitimately be transparent.
        for (let attempt = 0; attempt < 2 && alive; attempt++) {
          signal.throwIfAborted()
          await renderer.manualRender({
            expectedDisplayTime: performance.now(), width: size.width, height: size.height, mediaTime
          }, true)
          await new Promise(requestAnimationFrame)
          await new Promise(requestAnimationFrame)
          if (attempt || subtitlePixels(canvas)) break
        }
        return alive ? canvas : null
      },
      restore: render
    }
    return () => {
      alive = false
      captureRef.current = null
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
    if (!renderer) return
    let current = true
    // Include font loading and wrapping in the same barrier as setTrack.
    // A capture immediately after an edit must never read the prior track.
    const prepared = Promise.all([prepareSubtitleAss(visibleSubtitles(doc), doc.canvas), renderer.ready])
      .catch(() => undefined)
    trackUpdateRef.current = trackUpdateRef.current
      .catch(() => undefined)
      .then(async () => {
        const result = await prepared
        if (!current) return
        if (!result) throw new Error('Subtitle preparation failed')
        const [content] = result
        if (rendererRef.current !== renderer || (installedTrack.current === content && hostRef.current?.dataset.ready === 'true')) return
        installedTrack.current = undefined
        await renderer.renderer.setTrack(content)
        if (!current || rendererRef.current !== renderer) return
        installedTrack.current = content
        if (hostRef.current) hostRef.current.dataset.ready = 'true'
        onReadyChange(true)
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
      .catch(() => {
        if (!current) return
        if (hostRef.current) hostRef.current.dataset.ready = 'false'
        onReadyChange(false)
      })
    return () => { current = false }
  }, [doc, onReadyChange, size.height, size.width])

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
