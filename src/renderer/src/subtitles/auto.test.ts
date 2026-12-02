import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProject } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { runAutoSubtitles } from './auto'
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
