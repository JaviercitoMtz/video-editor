import { spawn } from 'child_process'
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { ProjectDocument } from '@shared/types/document'
import type { TrackingSample, TrackingTarget } from '@shared/document/motion-tracking'
import { isPixelEffect } from '@shared/document/effects'
import { clipTimelineEnd } from '@shared/document/ops'
import { ffmpegBin } from './bin-paths'
import { compileExportPlan } from './compile'
import { stageLuts } from './stage-luts'

function trackingView(doc: ProjectDocument, target: TrackingTarget, first: number): ProjectDocument {
  // Keep timeline length even when an overlay outlasts the underlying footage.
  // The subject must come from the image underneath, before the applied mask.
  const layer = target.kind === 'overlay'
    ? doc.tracks.findIndex(t => t.clips.some(c => c.id === target.clip.id)) : doc.tracks.length
  const tracks = doc.tracks.map((track, i) => {
    if (track.kind === 'video' && i < layer) return { ...track, muted: true }
    if (track.kind === 'effect') {
      // An overlay is transformed with the underlying video by timeline
      // motion FX. Baking their movement here would apply it twice. Text and
      // regional masks are drawn after the composite has already moved.
      return { ...track, clips: track.clips.filter(c => !c.effect.region && c.effect.type !== 'program-fade' &&
        (target.kind !== 'overlay' || isPixelEffect(c.effect.type))) }
    }
    return { ...track, hidden: true }
  })
  if (!tracks.some(track => !track.hidden && track.kind === 'video' && track.clips.some(clip =>
    clip.multicam?.active !== false && clip.start <= first + 1e-7 && clipTimelineEnd(clip) > first + 1e-7
  ))) throw new Error('No hay video visible debajo al inicio del tramo. Cambia el inicio o revisa las pistas.')
  return { ...doc, tracks }
}

/** Stream exact frame indices from the export graph. No encoded video,
 * subtitle layer, path permission or frame cache is needed. */
export async function sampleProgram(
  doc: ProjectDocument, target: TrackingTarget, first: number, last: number,
  consume: (frame: TrackingSample, index: number, count: number) => boolean, signal: AbortSignal
): Promise<void> {
  if (!ffmpegBin) throw new Error('FFmpeg no está disponible.')
  const { fps, width: w, height: h } = doc.canvas
  if (w * h > 4096 * 2160 || Math.max(w, h) > 4096 || fps > 120) throw new Error('El seguimiento admite hasta 4K y 120 fps.')
  signal.throwIfAborted()
  const view = trackingView(doc, target, first / fps)
  const ratio = Math.min(1, 480 / Math.max(w, h))
  const width = Math.max(1, Math.round(w * ratio)), height = Math.max(1, Math.round(h * ratio))
  const stride = Math.max(1, Math.ceil(fps / 15))
  const count = Math.ceil((last - first) / stride) + 1
  const work = await fs.mkdtemp(join(tmpdir(), 've-follow-'))
  try {
    const plan = compileExportPlan(await stageLuts(view, work, signal), { outPath: '-', filterThreads: 4 })
    const [, video, , audio] = plan.argsAfterGraph
    const graph = [
      plan.filterGraph,
      `${audio}atrim=end_sample=1,anullsink`,
      `${video}trim=start_frame=${first}:end_frame=${last + 1},` +
        `select='not(mod(n,${stride}))+eq(n,${last - first})',scale=${width}:${height}:flags=area,format=rgb24[samples]`
    ].join(';')
    await fs.writeFile(join(work, 'samples.ffgraph'), graph, 'utf8')
    signal.throwIfAborted()
    const proc = spawn(ffmpegBin, [...plan.argsBeforeGraph, '-nostdin', '-loglevel', 'error',
      '-filter_complex_script', 'samples.ffgraph', '-map', '[samples]', '-frames:v', String(count),
      '-fps_mode', 'passthrough', '-threads', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'
    ], { cwd: work, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const abort = () => { proc.kill('SIGKILL') }
    const closed = new Promise<number | null>(resolve => {
      proc.once('error', () => resolve(null))
      proc.once('close', code => resolve(code))
    })
    signal.addEventListener('abort', abort, { once: true })
    const size = width * height * 3
    let pixels = new Uint8Array(size)
    let index = 0, filled = 0
    try {
      for await (const chunk of proc.stdout) {
        signal.throwIfAborted()
        let offset = 0
        while (offset < chunk.length) {
          const take = Math.min(size - filled, chunk.length - offset)
          pixels.set(chunk.subarray(offset, offset + take), filled)
          filled += take
          offset += take
          if (filled === size) {
            const t = Math.max(0, Math.min(last, first + index * stride) / fps - target.clip.start)
            if (!consume({ width, height, pixels, t }, index++, count)) return
            pixels = new Uint8Array(size)
            filled = 0
          }
        }
      }
      const code = await closed
      signal.throwIfAborted()
      if (code !== 0 || index !== count || filled) throw new Error('No se pudieron leer los cuadros. Revisa las fuentes y la LUT del montaje.')
    } finally {
      signal.removeEventListener('abort', abort)
      if (proc.exitCode === null) abort()
      await closed
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true, maxRetries: 4 })
  }
}
