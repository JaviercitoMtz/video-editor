import { cpus, totalmem, freemem } from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { ffmpegBin } from '../ffmpeg/bin-paths'

const run = promisify(execFile)
export type ResourceMode = 'balanced' | 'performance'
import type { HardwareProfile } from '@shared/types/resources'
let detected: Promise<Omit<HardwareProfile, 'availableGiB' | 'threads' | 'filterThreads'>> | undefined
export function resourceBudget(cores: number, memoryGiB: number, mode: ResourceMode): { threads: number; filterThreads: number } {
  const reserve = mode === 'performance' ? 2 : Math.max(2, Math.ceil(cores / 4))
  const threads = Math.max(1, cores - reserve)
  return { threads, filterThreads: Math.max(1, Math.min(threads, Math.floor(memoryGiB / 2), mode === 'performance' ? 12 : 8)) }
}
export async function hardwareProfile(mode: ResourceMode = 'balanced'): Promise<HardwareProfile> {
  detected ??= (async () => {
    let gpu = 'GPU no identificada'
    try {
      const result = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'], { timeout: 5000, windowsHide: true })
      gpu = result.stdout.trim()
    } catch { /* Other vendors still use OS-accelerated video decoding. */ }
    let nvenc = false
    let encoderDetail = 'Codificación por CPU (x264); NVENC no disponible.'
    try {
      if (!ffmpegBin) throw new Error('FFmpeg unavailable')
      // Listing an encoder is insufficient: verify the driver can create a session.
      await run(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=1280x720:r=30', '-frames:v', '4', '-c:v', 'h264_nvenc', '-preset', 'p5', '-f', 'null', '-'], { timeout: 12000, windowsHide: true })
      nvenc = true; encoderDetail = 'NVENC verificado con una codificación real.'
    } catch { /* Safe automatic fallback on machines without a working NVENC driver. */ }
    return { cpu: cpus()[0]?.model.trim() ?? 'CPU', logicalCores: cpus().length, memoryGiB: totalmem() / 2 ** 30, gpu, nvenc, encoderDetail }
  })()
  const profile = await detected
  const availableGiB = freemem() / 2 ** 30
  return { ...profile, availableGiB, ...resourceBudget(profile.logicalCores, Math.max(2, Math.min(profile.memoryGiB, availableGiB * 2)), mode) }
}

/** Bound heavyweight work; cancellation is checked again before allocating resources. */
export class WorkQueue {
  private active = 0
  private waiting: (() => void)[] = []
  constructor(private readonly limit: number) {}
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>(resolve => this.waiting.push(resolve))
    else this.active++
    try { return await work() } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.active--
    }
  }
}
export const exportQueue = new WorkQueue(1)
export const proxyQueue = new WorkQueue(1)
export const analysisQueue = new WorkQueue(2)
