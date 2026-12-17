import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { multicamSyncOffsets, multicamSyncSources, planMulticamGroup } from '@shared/document/multicam'
import { createMulticamGroup, createProject } from '@shared/document/ops'
import type { SyncSource } from '@shared/types/multicam-sync'
import { ffmpegBin } from '../ffmpeg/bin-paths'
import { allowPath } from '../media-access'
import { syncMulticam } from './multicam-sync'

const directory = mkdtempSync(join(tmpdir(), 'multicam-sync-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const sound = 'aevalsrc=sin(2*PI*410*t)*(0.2+0.14*sin(3*t*t)+0.05*cos(17*t)):s=16000:d=8'
function makeSource(name: string, input = sound, filter = 'anull'): SyncSource {
  const path = join(directory, name + '.wav')
  execFileSync(ffmpegBin!, ['-v', 'error', '-f', 'lavfi', '-i', input, '-af', filter, path], { windowsHide: true })
  allowPath(path)
  return { path, inPoint: 0, outPoint: 8, speed: 1 }
}

const compare = (sources: SyncSource[], signal = new AbortController().signal) =>
  syncMulticam({ id: 'test', sources }, signal)

describe('multicam sound synchronization', () => {
  it('finds either sign through gain, source trims and an actual delay', async () => {
    const one = { ...makeSource('original'), inPoint: 0.3 }
    const two = { ...makeSource('delayed', sound, 'adelay=620,volume=0.3'), inPoint: 0.5 }
    for (const [a, b, lag] of [[one, two, 0.42], [two, one, -0.42]] as const) {
      const result = await compare([a, b])
      expect(result).toMatchObject({ matches: [{ lag }] })
      if ('matches' in result) expect(result.matches[0].confidence).toBeGreaterThan(0.95)
    }
  })

  it('can match the same recorded broadband noise without mistaking unrelated noise for a match', async () => {
    const noise = 'anoisesrc=color=white:sample_rate=8000:duration=8:seed='
    const one = makeSource('noise', noise + '123')
    const delayed = makeSource('noise-delay', noise + '123', 'adelay=320')
    const other = makeSource('other-noise', noise + '456')
    expect(await compare([one, delayed])).toMatchObject({ matches: [{ lag: 0.32 }] })
    expect(await compare([one, other])).toHaveProperty('error')
  })

  it('converts the linked microphone lag to the camera source clock, preserving the manual anchor', async () => {
    const a = makeSource('camera')
    const b = makeSource('microphone', sound, 'adelay=700,asetrate=8000')
    const doc = createProject({ name: 'Sync', width: 320, height: 180, fps: 30 })
    doc.sequences = [{ id: 'inside', name: 'Interior' }]
    doc.assets = [
      { id: 'a', type: 'video', path: a.path, duration: 8 },
      { id: 'b', type: 'video', path: 'unused.mp4', duration: 4, hasAudio: false },
      { id: 'mic', type: 'audio', path: b.path, duration: 17.4 }
    ]
    const pair = { sequenceId: 'inside', linkId: 'pair', start: 1.2 }
    doc.tracks = [
      { id: 'v1', kind: 'video', clips: [{ sequenceId: 'inside', id: 'a', assetId: 'a', start: 1, inPoint: 0, outPoint: 8 }] },
      { id: 'v2', kind: 'video', clips: [{ ...pair, id: 'b', assetId: 'b', inPoint: 0, outPoint: 4, speed: 0.5 }] },
      { id: 'a2', kind: 'audio', clips: [{ ...pair, id: 'mic', assetId: 'mic', inPoint: 0.4, outPoint: 16.4, speed: 2, muted: false, volume: 1 }] }
    ]
    const ids = ['a', 'b']
    expect(planMulticamGroup(doc, ids, {}, null).error).toMatch(/secuencia/)
    const cameras = planMulticamGroup(doc, ids, {}, 'inside').cameras!
    const sources = multicamSyncSources(doc, cameras)
    expect(sources[1]).toEqual({ path: b.path, inPoint: 0.4, outPoint: 16.4, speed: 2 })
    const result = await compare(sources)
    if ('error' in result) throw new Error(result.error)
    const offsets = multicamSyncOffsets(cameras, sources, result.matches, 0.1)
    expect(offsets).toEqual({ a: 0.1, b: 0.4 })
    expect(doc.tracks[1].clips[0]).not.toHaveProperty('multicam')
    const grouped = createMulticamGroup(doc, ids, offsets, 'inside')
    expect(grouped.tracks[1].clips[0]).toMatchObject({ inPoint: 0.4 })
    expect(grouped.tracks[2].clips[0]).toMatchObject({ inPoint: 2 })
  })

  it('does not suggest offsets for silence, short footage, flat tone or repeating patterns', async () => {
    const source = makeSource('speech')
    const silence = makeSource('silent', 'anullsrc=r=16000:cl=mono:d=8')
    const tone = makeSource('tone', 'sine=frequency=400:duration=8')
    const repeat = makeSource('repeat', 'aevalsrc=sin(2*PI*400*t)*(0.2+0.18*sin(4*PI*t)):s=16000:d=8')
    expect(await compare([source, silence])).toMatchObject({ error: expect.stringMatching(/silencio/) })
    expect(await compare([{ ...source, outPoint: 0.5 }, source])).toHaveProperty('error')
    expect(await compare([tone, tone])).toHaveProperty('error')
    expect(await compare([repeat, repeat])).toMatchObject({ error: expect.stringMatching(/ambiguo/) })
  })

  it('validates every path and range before starting and cancels running FFmpeg', async () => {
    const source = makeSource('cancel')
    const denied = { ...source, path: join(directory, 'denied.wav') }
    expect(await compare([source, denied])).toMatchObject({ error: expect.stringMatching(/autorizados/) })
    expect(await compare([source, { ...source, speed: NaN }])).toHaveProperty('error')
    expect(await compare(Array(10).fill(source))).toHaveProperty('error')
    const controller = new AbortController()
    const pending = compare([source, source], controller.signal)
    controller.abort()
    expect(await pending).toMatchObject({ error: 'Análisis cancelado.' })
  })
})
