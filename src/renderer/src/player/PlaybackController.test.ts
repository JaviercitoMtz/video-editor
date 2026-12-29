import { afterEach, expect, it, vi } from 'vitest'
import { createProject } from '@shared/document/ops'
import { PlaybackController, subscribeTrackLevels } from './PlaybackController'

afterEach(() => vi.unstubAllGlobals())

it('samples post-pan signals only while subscribed and clears the meters on pause', () => {
  let frame: FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('performance', { now: () => 0 })
  vi.stubGlobal('document', { createElement: () => ({ paused: true, dataset: {}, play: async () => {} }) })
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), frequency: {}, Q: {}, gain: {}, pan: {},
    threshold: {}, ratio: {}, attack: {}, release: {} })
  const read = vi.fn((data: Float32Array) => { data[0] = -0.5 })
  const createAnalyser = vi.fn(() => ({ ...node(), fftSize: 2048, getFloatTimeDomainData: read }))
  vi.stubGlobal('AudioContext', class {
    createMediaElementSource = node
    createBiquadFilter = node
    createDynamicsCompressor = node
    createGain = node
    createStereoPanner = node
    createAnalyser = createAnalyser
    async resume() {}
    async close() {}
  })
  const player = new PlaybackController({ onAdvance: vi.fn(), onEnded: vi.fn() })
  player.attach({ getContext: () => null, dataset: {} } as unknown as HTMLCanvasElement)
  const doc = createProject({ name: 'Meter', width: 480, height: 270, fps: 30 })
  doc.assets = [{ id: 'source', type: 'audio', path: 'C:/sample.wav', duration: 3 }]
  doc.tracks = [{ id: 'track', kind: 'audio', clips: [
    { id: 'voice', assetId: 'source', start: 0, inPoint: 0, outPoint: 3, volume: 1, muted: false }
  ] }]
  player.setDoc(doc)
  player.play()
  frame!(100)
  expect(createAnalyser).not.toHaveBeenCalled()
  const listen = vi.fn()
  const unsubscribe = subscribeTrackLevels(listen)
  try {
    frame!(200)
    expect(createAnalyser).toHaveBeenCalledTimes(2)
    expect(listen).toHaveBeenLastCalledWith({ tracks: { track: 0.5 }, master: 0.5 })
    player.pause()
    expect(listen).toHaveBeenLastCalledWith({ tracks: {}, master: 0 })
    player.play()
    frame!(300)
    unsubscribe()
    read.mockClear()
    frame!(400)
    expect(read).not.toHaveBeenCalled()
  } finally {
    unsubscribe()
    player.dispose()
  }
})

it('draws native filters in timeline order, ignoring hidden and expired FX even on a black gap', () => {
  const filters: string[] = []
  const canvas = () => {
    const ctx = {
      filter: 'none', save() {}, restore() { this.filter = 'none' }, fillRect() {},
      drawImage() { if (this.filter !== 'none') filters.push(this.filter) }
    }
    return { getContext: () => ctx, dataset: {} } as unknown as HTMLCanvasElement
  }
  vi.stubGlobal('document', { createElement: canvas })
  const player = new PlaybackController({ onAdvance: vi.fn(), onEnded: vi.fn() })
  player.attach(canvas())
  const doc = createProject({ name: 'Color', width: 480, height: 270, fps: 30 })
  doc.tracks = [
    { id: 'fx', kind: 'effect', clips: [
      { id: 'negative', start: 0.5, end: 1, effect: { type: 'invert', intensity: 1 } },
      { id: 'sepia', start: 0, end: 1, effect: { type: 'sepia',
        intensityKeyframes: [{ t: 0, value: 0 }, { t: 1, value: 1 }] } },
      { id: 'flash', start: 0.5, end: 1.5, effect: { type: 'flash', intensity: 0.8 } }
    ] },
    { id: 'hidden', kind: 'effect', hidden: true, clips: [
      { id: 'gray', start: 0, end: 2, effect: { type: 'grayscale', intensity: 1 } }
    ] }
  ]
  player.setDoc(doc)
  player.renderAt(0.5)
  expect(filters).toEqual(['sepia(0.5)', 'invert(1)', 'brightness(1.8)'])
  filters.length = 0
  player.renderAt(1)
  player.renderAt(1.5)
  expect(filters).toEqual([])
})

function playbackAt(playhead: number, rate: number) {
  let nextFrame: FrameRequestCallback
  vi.stubGlobal('performance', { now: () => 100 })
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => { nextFrame = frame; return 1 })
  const onAdvance = vi.fn()
  const onEnded = vi.fn()
  const player = new PlaybackController({ onAdvance, onEnded })
  const doc = createProject({ name: 'Reloj', width: 1080, height: 1920, fps: 30 })
  player.setDoc({ ...doc, tracks: [{ id: 'text', kind: 'text', clips: [
    { id: 'caption', start: 0, end: 60, text: 'Inicio', source: 'manual', style: {
      fontFamily: 'Roboto', fontSize: 80, x: 0.5, y: 0.5, color: '#ffffff', italic: false, align: 'center'
    } }
  ] }] })
  player.seek(playhead)
  player.setPlaybackRate(rate)
  player.play()
  return { onAdvance, onEnded, frame: (timestamp: number) => nextFrame(timestamp) }
}

it.each([1, 15])('plays from zero when the first animation frame is %i ms early', (early) => {
  const { frame, onAdvance, onEnded } = playbackAt(0, 1)
  frame(100 - early)
  expect(onAdvance).toHaveBeenLastCalledWith(0)
  frame(116)
  expect(onAdvance).toHaveBeenLastCalledWith(0.016)
  expect(onEnded).not.toHaveBeenCalled()
})

it('stops at zero when reverse playback reaches the start', () => {
  const { frame, onAdvance, onEnded } = playbackAt(0.02, -1)
  frame(85)
  expect(onEnded).not.toHaveBeenCalled()
  frame(120)
  expect(onAdvance).toHaveBeenLastCalledWith(0)
  expect(onEnded).toHaveBeenCalledOnce()
})

it('does not flatten the whole timeline for an already active source between pool refreshes', () => {
  const player = new PlaybackController({ onAdvance: vi.fn(), onEnded: vi.fn() })
  const doc = createProject({ name: 'Largo', width: 640, height: 360 })
  doc.assets = [{ id: 'solid', type: 'color', name: 'Solid', color: '#abcdef', duration: 0 }]
  doc.tracks = [{ id: 'video', kind: 'video', clips: [
    { id: 'clip', assetId: 'solid', start: 0, inPoint: 0, outPoint: 10 }
  ] }]
  player.setDoc(doc)
  const flatten = vi.spyOn(doc.tracks, 'flatMap')
  player.renderAt(1 / 30)
  expect(flatten).not.toHaveBeenCalled()
})
