import { useLayoutEffect, useRef, useState } from 'react'
import { cameraSourceTime, type Camera } from '@shared/document/multicam'
import { clipSpeed } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { toMediaUrl } from './media-url'

/** One silent decoder per angle, retained across cuts of the same source. */
export function MulticamSource({ camera }: { camera: Camera }) {
  const ref = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  const { path, proxyPath } = camera.asset
  const sync = useRef<() => void>(() => {})
  const latest = useRef(camera)
  useLayoutEffect(() => {
    latest.current = camera
    sync.current()
  }, [camera])

  useLayoutEffect(() => {
    const video = ref.current!
    let proxy = !!proxyPath && proxyPath !== path
    let disposed = false
    let pending = false
    setFailed(false)
    video.muted = true
    video.volume = 0
    const update = () => {
      if (disposed || video.readyState < 1 || video.error) return
      const { isPlaying, playbackRate, playhead } = useEditorStore.getState()
      const { video: clip } = latest.current
      const source = cameraSourceTime(latest.current, playhead)
      const target = Math.max(clip.inPoint, Math.min(source, clip.outPoint - 0.000001))
      const speed = clipSpeed(clip)
      const rate = speed * playbackRate
      const play = isPlaying && rate >= 0.0625 && rate <= 16 && source >= clip.inPoint && source < clip.outPoint
      if (!play && !video.paused) video.pause()
      // Chromium doesn't play backwards. Coalesce seeks on reverse and fast
      // scrubs, then finish on the exact requested frame in the seeked handler.
      const tolerance = play ? Math.min(0.2, 0.09 * speed) : 0.00001
      if (!video.seeking && Math.abs(video.currentTime - target) > tolerance) video.currentTime = target
      if (!play) return
      if (video.playbackRate !== rate) video.playbackRate = rate
      if (video.paused && !pending) {
        pending = true
        void video.play().catch(() => {
          // A pause, source replacement or panel close interrupts play().
          if (!disposed && video.error && !proxy) setFailed(true)
        }).finally(() => { pending = false })
      }
    }
    const onError = () => {
      if (proxy) {
        proxy = false
        video.src = toMediaUrl(path)
      } else setFailed(true)
    }
    sync.current = update
    video.addEventListener('loadedmetadata', update)
    video.addEventListener('seeked', update)
    video.addEventListener('error', onError)
    video.src = toMediaUrl(proxy ? proxyPath! : path)
    const unsubscribe = useEditorStore.subscribe((state, prev) => {
      if (state.playhead !== prev.playhead || state.isPlaying !== prev.isPlaying ||
          state.playbackRate !== prev.playbackRate) update()
    })
    return () => {
      disposed = true
      unsubscribe()
      sync.current = () => {}
      video.removeEventListener('loadedmetadata', update)
      video.removeEventListener('seeked', update)
      video.removeEventListener('error', onError)
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [path, proxyPath])

  return (
    <span className="relative block aspect-video bg-black">
      <video ref={ref} crossOrigin="anonymous" muted playsInline disablePictureInPicture aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
      {failed && <span className="absolute inset-0 grid place-items-center bg-bg2 text-label text-warn">Sin señal</span>}
    </span>
  )
}
