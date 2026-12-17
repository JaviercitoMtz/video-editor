import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProject } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { runAutoSubtitles, transcribeClips } from './auto'
import { transcribeAudio } from './transcribe'

vi.mock('./transcribe', () => ({ transcribeAudio: vi.fn() }))

const project = () => createProject({ name: 'Captions', width: 1920, height: 1080 })
const store = useEditorStore.getState

beforeEach(() => {
  store().setDoc(project())
  store().addAsset({ id: 'video', type: 'video', path: 'C:/test.mp4', duration: 4, hasAudio: true })
  store().addClip(store().doc.tracks[0].id, { id: 'v', assetId: 'video', start: 0, inPoint: 0, outPoint: 4 })
  vi.stubGlobal('window', { api: { extractAudioPcm: async () => new Uint8Array(16) } })
})

afterEach(() => vi.unstubAllGlobals())

describe('auto subtitles destination', () => {
  it('transcribes the chosen audio track in source time without spilling past a short fast clip', async () => {
    store().addAsset({ id: 'mic', type: 'audio', path: 'C:/mic.wav', duration: 9 })
    // The first audio lane already holds the detached camera sound.
    const track = { kind: 'audio' as const, id: 'external', clips: [
      { id: 'audio', assetId: 'mic', start: 4, inPoint: 3, outPoint: 5, speed: 2, muted: false, volume: 1 }
    ] }
    const doc = store().doc
    store().setDoc({ ...doc, tracks: [...doc.tracks, track] })
    const extract = vi.fn(async () => new Uint8Array(16))
    vi.stubGlobal('window', { api: { extractAudioPcm: extract } })
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      granularity: 'word', segments: [{ start: 1.8, end: 2.08, text: 'Fin.' }]
    })
    const result = await transcribeClips(undefined, undefined, { sourceTrackId: track.id, filterHallucinations: false })
    expect(extract).toHaveBeenCalledWith('C:/mic.wav', 3, 5)
    expect(result).toMatchObject([{ start: 4.9, end: 5, text: 'Fin.', words: [{ start: 4.9, end: 5, text: 'Fin.' }] }])
    await expect(transcribeClips('v', undefined, { sourceTrackId: track.id })).rejects.toThrow(/transcribe.clipId/)
    await expect(transcribeClips(undefined, undefined, { sourceTrackId: 'missing' })).rejects.toThrow(/sourceTrackId/)
  })

  it.each(['another project', 'the same project', 'cancellation'])('leaves the timeline alone after %s', async change => {
    let finish!: (result: Awaited<ReturnType<typeof transcribeAudio>>) => void
    vi.mocked(transcribeAudio).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const controller = new AbortController()
    const options = { filterHallucinations: false, signal: controller.signal }
    const result = runAutoSubtitles(options)
    await Promise.resolve()

    if (change === 'another project') store().setDoc(project())
    else if (change === 'the same project') store().setProjectName('New edit')
    else controller.abort()
    const before = store()
    finish({ granularity: 'sentence', segments: [{ start: 0.5, end: 1.5, text: 'Hola' }] })
    await expect(result).rejects.toThrow(change === 'cancellation' ? /abort|cancel/i : /changed/i)
    expect(store()).toBe(before)
  })
})
