import { PassThrough } from 'node:stream'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { addSubtitleTrack, createProject } from '@shared/document/ops'
import { fileSubtitleStyle } from '@shared/subtitles/files'
import { defaultEffectIntensity, DEFAULT_FREQ, EFFECTS } from '@shared/document/effects'
import { TEXT_PRESETS } from '@shared/subtitles/text-presets'
import { TITLE_TEMPLATES } from '@shared/subtitles/title-templates'
import type { DocumentTarget } from '@shared/types/document'
import { startAgentApi } from './agent-api'

// Drive the actual HTTP handler with deterministic stream boundaries, without
// opening a port or sending anything to a running editor.
const io = vi.hoisted(() => ({
  createServer: vi.fn((_handle: (req: PassThrough, res: object) => void) => ({ listen: vi.fn(), on: vi.fn() })),
  on: vi.fn(), send: vi.fn(), allowPath: vi.fn(), runExport: vi.fn()
}))
vi.mock('http', () => ({ createServer: io.createServer }))
vi.mock('electron', () => ({
  app: { on: vi.fn() },
  ipcMain: { handle: vi.fn(), on: io.on },
  BrowserWindow: { getAllWindows: () => [{ webContents: { id: 1, send: io.send } }] }
}))
vi.mock('../media-access', () => ({ allowPath: io.allowPath }))
vi.mock('../services/media', () => ({}))
vi.mock('../services/media-analysis', () => ({}))
vi.mock('../services/reel-import', () => ({ restoreReelOverlayPaths: vi.fn() }))
vi.mock('../services/render-verification', () => ({}))
vi.mock('../ffmpeg/runner', async importOriginal => ({
  ...await importOriginal<typeof import('../ffmpeg/runner')>(), runExport: io.runExport
}))

function editor(name: string) {
  const doc = createProject({ name, width: 1920, height: 1080, fps: 30 })
  const target: DocumentTarget & { rendererSession: string } = {
    documentId: doc.id, session: 1, revision: 1, sequenceId: null, rendererSession: 'first'
  }
  return { doc, target, playhead: 0, selectedClipId: null, dirty: false, duration: 0 }
}

let current = editor('A')
let edits = 0
beforeAll(() => {
  startAgentApi()
  const respond = io.on.mock.calls.find(([channel]) => channel === 'agent:response')![1]
  io.send.mockImplementation((_, { id, action, payload }) => {
    if (action === 'capturePreview') {
      expect(payload.expectedTarget).toEqual(current.target)
      const { request } = payload
      const approximations = ['lut-3d', 'stabilization']
      const result = {
        base64: 'iVBORw0KGgo=', width: 320, height: 180, approximations,
        ...(request.kind === 'frame' ? { time: request.t ?? current.playhead }
          : { columns: request.columns, frames: (request.times ?? [0]).map((time: number) => ({ time, approximations })) })
      }
      respond({ sender: { id: 1 } }, { id, ok: true, result })
      return
    }
    let result = current
    if (action !== 'getDoc') {
      expect(payload.expectedTarget).toEqual(current.target)
      const command = payload.commands[0]
      result = command.op === 'setDoc'
        ? { ...current, doc: command.doc, target: { ...current.target, documentId: command.doc.id, session: current.target.session + 1, sequenceId: null } }
        : { ...current, doc: { ...current.doc, name: command.name }, target: { ...current.target, revision: current.target.revision + 1 } }
      if (action === 'apply') {
        current = result
        edits++
      }
    }
    respond({ sender: { id: 1 } }, { id, ok: true, result: structuredClone(result) })
  })
})
beforeEach(() => {
  current = editor('A')
  edits = 0
  io.allowPath.mockClear()
  io.runExport.mockClear()
})

function request(url: string, body?: object, splitAt?: number) {
  const req = Object.assign(new PassThrough(), {
    url, method: body ? 'POST' : 'GET',
    headers: { host: `127.0.0.1:${Number(process.env.VIDEO_EDITOR_AGENT_PORT) || 7899}` }
  })
  return new Promise<{ status: number; body: ReturnType<typeof JSON.parse> }>(resolve => {
    let status = 0
    let headers: Record<string, string>
    const [handle] = io.createServer.mock.calls[0]
    handle(req, {
      writeHead(code: number, values: Record<string, string>) { status = code; headers = values },
      end(data: string | Buffer) {
        resolve({ status, body: typeof data === 'string' ? JSON.parse(data) : { headers, data } })
      }
    })
    const data = Buffer.from(JSON.stringify(body ?? {}))
    if (splitAt !== undefined) req.write(data.subarray(0, splitAt))
    req.end(data.subarray(splitAt))
  })
}

describe('Agent API v2 HTTP contract', () => {
  it.each(['/command', '/command/preview'])('keeps request controls separate from strict marker fields on %s', async path => {
    const marker = { op: 'addMarker', time: 0, label: 'Intro', color: '#aa0022' }
    const { body: { revision } } = await request('/doc')
    const response = await request(path, { ...marker, expectedRevision: revision, expectedSequenceId: null,
      dryRun: false, origin: { label: 'Example' }, idempotencyKey: 'marker-' + path })
    expect(response.status).toBe(200)
    expect(io.send.mock.calls.at(-1)![1]).toMatchObject({
      action: path === '/command' ? 'apply' : 'preview', payload: { origin: { label: 'Example' } }
    })
    expect(io.send.mock.calls.at(-1)![1].payload.commands).toEqual([marker])
  })

  it('reports non-clip edits in the preview diff without applying them', async () => {
    const doc = structuredClone(current.doc)
    doc.markers = [{ id: 'm', label: 'Intro', time: 1 }]
    doc.tracks[0].locked = true
    doc.canvas.fps = 24
    expect(await request('/command/preview', { op: 'setDoc', doc })).toMatchObject({
      status: 200, body: { diff: { markersChanged: true, trackStatesChanged: true, canvasChanged: true, clipsChanged: [] } }
    })
    expect(edits).toBe(0)
  })

  it('migrates legacy dissolves only when loading a file, never in document commands', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'legacy-api-'))
    try {
      const path = resolve(dir, 'legacy.json')
      const doc = { ...current.doc,
        assets: [{ id: 'a', type: 'color', color: '#ffffff', duration: 0 }],
        tracks: [{ id: 'v', kind: 'video', clips: [{ id: 'c', assetId: 'a', start: 0, inPoint: 0,
          outPoint: 2, transitionOut: { type: 'dissolve', duration: 0.25 } }] }]
      }
      for (const op of ['setDoc', 'replaceDoc']) {
        expect(await request('/command', { op, doc })).toMatchObject({ status: 400,
          body: { code: 'invalid_request', details: { field: op + '.doc.tracks[0].clips[0].transitionOut.type' } } })
      }
      expect(edits).toBe(0)
      await writeFile(path, JSON.stringify(doc))
      expect(await request('/load-project', { path })).toMatchObject({ status: 200, body: { ok: true } })
      expect(current.doc.tracks[0].clips[0]).toMatchObject({ id: 'c' })
      expect(current.doc.tracks[0].clips[0]).not.toHaveProperty('transitionOut')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects invalid export ranges before accepting a job or dispatching a render', async () => {
    const path = resolve('test.mp4')
    for (const range of [null, [], '1', {}, { start: -1, end: 1 }, { start: '0', end: 1 },
      { start: 2, end: 2 }, { start: 2, end: 1 }, { start: 0, end: '3' }]) {
      const invalid = { status: 400, body: { code: 'invalid_request' } }
      expect(await request('/export', { path, range })).toMatchObject(invalid)
      expect(await request('/jobs', { type: 'export', payload: { path, range } })).toMatchObject(invalid)
    }
    expect(io.runExport).not.toHaveBeenCalled()
  })

  it('forwards optional ranges independently of settings for direct and queued export', async () => {
    current.doc = addSubtitleTrack(current.doc, [{ start: 0, end: 3, text: 'Main' }], fileSubtitleStyle(current.doc.canvas), 0, null)
    const path = resolve('test.mp4')
    const settings = { crf: 18 }
    const range = { start: 0, end: 2.5 }
    expect(await request('/export', { path, settings })).toMatchObject({ status: 200 })
    expect(io.runExport.mock.calls[0].slice(4)).toEqual([settings, undefined])
    expect(await request('/export', { path, settings, range })).toMatchObject({ status: 200 })
    expect(io.runExport.mock.calls[1].slice(4)).toEqual([settings, range])
    const result = await request('/jobs', { type: 'export', payload: { path, settings, range } })
    expect(result.status).toBe(200)
    await vi.waitFor(() => expect(io.runExport).toHaveBeenCalledTimes(3))
    expect(io.runExport.mock.calls[2].slice(4)).toEqual([{ ...settings, masterLimiter: true }, range])
    expect(edits).toBe(0)
  })

  describe.each(['/export', '/jobs'])('export sequence contract on %s', endpoint => {
    const render = (args: object) => {
      const payload = { path: resolve('test.mp4'), ...args }
      return request(endpoint, endpoint === '/jobs' ? { type: 'export', payload } : payload)
    }
    beforeEach(() => {
      current.target.sequenceId = 'nested'
      current.doc.sequences = [{ id: 'nested', name: 'White' }]
      current.doc.assets.push({ id: 'black', type: 'color', color: '#000000', duration: 0 },
        { id: 'white', type: 'color', color: '#ffffff', duration: 0 })
      current.doc.tracks.push(
        { id: 'overlay', kind: 'video', clips: [{ id: 'main', assetId: 'black', start: 0, inPoint: 0, outPoint: 6 }] },
        { id: 'base', kind: 'video', clips: [{ id: 'nested-clip', assetId: 'white', start: 0, inPoint: 0, outPoint: 2, sequenceId: 'nested' }] }
      )
      current.duration = 6
    })

    it('uses the active sequence by default and supports main and explicit sequence exports', async () => {
      const { revision, activeSequenceId } = (await request('/doc')).body
      const preconditions = { expectedRevision: revision, expectedSequenceId: activeSequenceId }
      const clips = (index: number) => io.runExport.mock.calls[index][0].tracks.flatMap(
        (track: { clips: { assetId: string }[] }) => track.clips.map(clip => clip.assetId))
      expect((await render({})).status).toBe(200)
      expect((await render({ ...preconditions, scope: 'active', range: { start: 0, end: 2 } })).status).toBe(200)
      expect((await render({ ...preconditions, scope: 'main', range: { start: 2, end: 6 } })).status).toBe(200)
      current.target.sequenceId = null
      expect((await render({ scope: 'sequence', sequenceId: 'nested', expectedSequenceId: null })).status).toBe(200)
      expect((await render({ sequenceId: 'nested' })).status).toBe(200)
      expect((await render({})).status).toBe(200)
      await vi.waitFor(() => expect(io.runExport).toHaveBeenCalledTimes(6))
      expect([0, 1, 2, 3, 4, 5].map(clips)).toEqual([
        ['white'], ['white'], ['black', 'white'], ['white'], ['white'], ['black', 'white']
      ])
      expect(edits).toBe(0)
    })

    it('rejects stale state, ambiguous targets and ranges beyond the selected view before dispatch', async () => {
      for (const options of [{ expectedRevision: 'old' }, { expectedSequenceId: null, scope: 'main' }]) {
        expect(await render(options)).toMatchObject({ status: 409, body: { code: 'revision_conflict' } })
      }
      for (const options of [
        { scope: 'other' }, { scope: 'sequence' }, { sequenceId: 'unknown' }, { sequenceId: '' },
        { scope: 'main', sequenceId: 'nested' }, { scope: 'active', sequenceId: 'nested' },
        { range: { start: 0, end: 3 } }, { scope: 'main', range: { start: 0, end: 7 } },
        { scope: 'sequence', sequenceId: 'nested', range: { start: 2, end: 3 } }
      ]) expect(await render(options)).toMatchObject({ status: 400, body: { code: 'invalid_request' } })
      expect(io.runExport).not.toHaveBeenCalled()
    })
  })

  const commands = [{ op: 'setProjectName', name: 'España' }]

  it('advertises composed captures and returns PNG bytes or revision-bound JSON', async () => {
    current.target.sequenceId = 'nested'
    current.playhead = 1.25
    const revision = (await request('/doc')).body.revision
    expect((await request('/capabilities')).body.preview).toMatchObject({
      frame: { endpoint: '/frame', formats: ['json', 'png'] },
      contactSheet: { endpoint: '/contact-sheet', maxFrames: { max: 24 } }
    })
    const json = { ok: true, base64: 'iVBORw0KGgo=', dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      mimeType: 'image/png', width: 320, height: 180, revision, activeSequenceId: 'nested' }
    expect(await request('/frame')).toMatchObject({ status: 200, body: { ...json, time: 1.25 } })
    expect(await request('/frame?t=0&maxWidth=320&format=png')).toMatchObject({
      status: 200, body: { data: Buffer.from('89504e470d0a1a0a', 'hex'), headers: {
        'Content-Type': 'image/png', 'X-Preview-Approximations': 'lut-3d, stabilization'
      } }
    })
    expect(io.send.mock.calls.at(-1)![1].payload.request).toEqual({ kind: 'frame', t: 0, maxWidth: 320 })
    expect(await request('/contact-sheet', { times: [2, 1.5, 3], maxFrames: 2 })).toMatchObject({
      status: 200, body: { ...json, frames: [{ time: 2 }, { time: 1.5 }] }
    })
    await request('/contact-sheet', { times: [9], cuts: true })
    expect(io.send.mock.calls.at(-1)![1].payload.request).toMatchObject({
      kind: 'contactSheet', times: undefined, maxFrames: 9, columns: 3, thumbWidth: 320
    })
    expect(edits).toBe(0)
  })

  it('rejects invalid capture parameters before requesting any renderer work', async () => {
    const calls = io.send.mock.calls.length
    for (const query of ['t=', 't=Infinity', 't=1e999', 't=-1', 't=1&t=2', 't=0x10', 'format=jpg',
      'maxWidth=319', 'maxWidth=320.5', 'maxWidth=1921', 'unknown=1']) {
      expect(await request('/frame?' + query)).toMatchObject({ status: 400, body: { code: 'invalid_request' } })
    }
    for (const body of [{ times: [] }, { times: null }, { times: ['2'] }, { times: [1, -1] }, { times: Array(25).fill(1) },
      { cuts: 1 }, { maxFrames: 25 }, { maxFrames: 0 }, { columns: 0 }, { columns: 1.5 }, { thumbWidth: 9999 }, { time: 1 }]) {
      expect(await request('/contact-sheet', body)).toMatchObject({ status: 400, body: { code: 'invalid_request' } })
    }
    expect(io.send.mock.calls.length).toBe(calls)
  })

  it('never commits a malformed, misplaced or unsupported dry run', async () => {
    for (const path of ['/command', '/command/preview', '/macros/apply', '/edit/apply-variant']) {
      for (const dryRun of ['true', 'false', 1, null]) {
        expect(await request(path, { commands, dryRun })).toMatchObject({
          status: 400, body: { code: 'invalid_request', details: { field: path + '.dryRun' } }
        })
      }
    }
    for (const nested of ['dryRun', 'force', 'origin', 'expectedRevision', 'expectedSequenceId', 'idempotencyKey']) {
      expect(await request('/command', { commands: [{ ...commands[0], [nested]: true }] })).toMatchObject({
        status: 400, body: { details: { field: 'commands[0].' + nested } }
      })
    }
    expect(await request('/remove-silences', { dryRun: true })).toMatchObject({ status: 400, body: { code: 'invalid_request' } })
    expect(await request('/command', { ...commands[0], dryRun: true })).toMatchObject({ status: 200, body: { dryRun: true } })
    expect(edits).toBe(0)
  })

  it('rejects unusable highlights, malformed macro inputs and generated changes to locked tracks', async () => {
    current.doc = addSubtitleTrack(current.doc, [{ start: 3, end: 9, text: 'Locked' }], fileSubtitleStyle(current.doc.canvas), 0, null)
    const id = current.doc.tracks.filter(t => t.kind === 'text').at(-1)!.id
    current.doc = { ...current.doc, tracks: current.doc.tracks.map(t => t.id === id ? { ...t, locked: true } : t) }
    for (const dryRun of [true, false]) {
      const hook = { name: 'createHook', input: { range: { start: 3, end: 4 } }, dryRun }
      expect(await request('/macros/apply', hook)).toMatchObject({ status: 409,
        body: { code: 'locked_track', details: { trackId: id } } })
      expect(await request('/macros/apply', { name: 'makeHighlightCut', input: { highlights: [] }, dryRun }))
        .toMatchObject({ status: 400, body: { code: 'empty_edit_plan', details: { field: 'macros.input.highlights' } } })
    }
    for (const [name, input, field] of [
      ['createHook', {}, 'range'], ['makeHighlightCut', { highlights: {} }, 'highlights'],
      ['removeDeadAir', { silences: [null] }, 'silences[0]'],
      ['captionSpeech', { segments: [{ start: 0, end: 1 }] }, 'segments[0].text']
    ]) {
      expect(await request('/macros/plan', { name, input })).toMatchObject({
        status: 400, body: { code: 'invalid_request', details: { field: 'macros.input.' + field } }
      })
    }
    expect(edits).toBe(0)
  })

  it('returns visible captions in the active sequence as plain text without editing', async () => {
    const style = fileSubtitleStyle(current.doc.canvas)
    const cues = [{ start: 1, end: 2, text: 'España 🎬' }]
    current.doc = addSubtitleTrack(current.doc, cues, style, 0, null)
    const id = current.doc.tracks.filter(t => t.kind === 'text').at(-1)!.id
    current.doc = addSubtitleTrack(current.doc, cues, style, 3, 'other')
    const revision = (await request('/doc')).body.revision
    expect(await request('/subtitles')).toMatchObject({
      status: 200, body: { count: 1, content: '1\n00:00:01,000 --> 00:00:02,000\nEspaña 🎬\n', revision, activeSequenceId: null }
    })
    current.target.sequenceId = 'other'
    expect(await request('/subtitles?format=vtt&includeTitles=true')).toMatchObject({
      status: 200, body: { count: 1, content: 'WEBVTT\n\n00:00:04.000 --> 00:00:05.000\nEspaña 🎬\n', revision, activeSequenceId: 'other' }
    })
    expect(await request('/subtitles?trackId=' + id)).toMatchObject({ status: 200, body: { count: 0, content: '' } })
    for (const param of ['format=ass', 'includeTitles=1', 'trackId=missing', 'trackId=' + current.doc.tracks[0].id]) {
      expect(await request('/subtitles?' + param)).toMatchObject({ status: 400, body: { code: 'invalid_request' } })
    }
    expect(edits).toBe(0)
  })

  it('decodes a multibyte character split across buffers', async () => {
    const bytes = Buffer.from(JSON.stringify({ commands }))
    const split = bytes.indexOf('ñ') + 1
    expect(bytes[split]).toBe(0xb1)
    expect(await request('/command', { commands }, split)).toMatchObject({ status: 200, body: { doc: { name: 'España' } } })
  })

  it.each(['/command', '/command/preview'])('guards sequence ID including null on %s, preserving legacy calls', async path => {
    const main = (await request('/doc')).body
    expect(main).toMatchObject({ activeSequenceId: null })
    expect(main).not.toHaveProperty('target')
    current.target.sequenceId = 'nested'
    expect((await request('/doc')).body).toMatchObject({ activeSequenceId: 'nested', revision: main.revision })
    expect(await request(path, { commands, expectedSequenceId: null })).toMatchObject({
      status: 409, body: { code: 'revision_conflict', details: { field: path + '.expectedSequenceId', currentSequenceId: 'nested' } }
    })
    expect(await request(path, { commands, expectedSequenceId: 0 })).toMatchObject({ status: 400, body: { code: 'invalid_request' } })
    expect(edits).toBe(0)
    expect((await request(path, { commands, expectedSequenceId: 'nested' })).status).toBe(200)
    expect((await request(path, { commands })).status).toBe(200)
    current.target.sequenceId = null
    expect((await request(path, { commands, expectedSequenceId: null })).status).toBe(200)
  })

  it('serializes concurrent retries and includes both original preconditions in the key', async () => {
    const expectedRevision = (await request('/doc')).body.revision
    const body = { commands, idempotencyKey: 'same', expectedRevision, expectedSequenceId: null }
    const [first, replay] = await Promise.all([request('/command', body), request('/command', body)])
    expect(first.status).toBe(200)
    expect(first.body.revision).not.toBe(expectedRevision)
    expect(replay).toEqual({ status: 200, body: { ...first.body, idempotentReplay: true } })
    for (const patch of [{ expectedRevision: first.body.revision }, { expectedSequenceId: undefined }, { commands: [{ ...commands[0], name: 'X' }] }]) {
      expect(await request('/command', { ...body, ...patch })).toMatchObject({ status: 409, body: { code: 'idempotency_conflict' } })
    }
    expect(await request('/command', { commands, expectedRevision })).toMatchObject({ status: 409, body: { code: 'revision_conflict' } })
    expect(edits).toBe(1)
  })

  it('grants no file access for a conflicting destination', async () => {
    const asset = { id: 'still', type: 'image', path: '/media/still.png', duration: 0 }
    const result = await request('/command', { commands: [{ op: 'addAsset', asset }], expectedSequenceId: 'elsewhere' })
    expect(result).toMatchObject({ status: 409, body: { code: 'revision_conflict' } })
    expect(io.allowPath).not.toHaveBeenCalled()
  })

  it('never returns A or reapplies a key after switching projects, reopening, reloading or switching sequence', async () => {
    const body = { commands, idempotencyKey: 'destination' }
    const first = await request('/command', body)
    expect(first.status).toBe(200)
    const original = structuredClone(current)
    for (const patch of [{ session: 2 }, { sequenceId: 'nested' }, { rendererSession: 'another' }, { revision: 3 }]) {
      current = { ...original, target: { ...original.target, ...patch } }
      expect(await request('/command', body)).toMatchObject({ status: 409, body: { code: 'idempotency_conflict' } })
    }
    current = editor('B')
    const expectedRevision = (await request('/doc')).body.revision
    for (const requestBody of [body, { ...body, expectedRevision }]) {
      const conflict = await request('/command', requestBody)
      expect(conflict).toMatchObject({ status: 409, body: { code: 'idempotency_conflict' } })
      expect(conflict.body).not.toHaveProperty('doc')
    }
    expect(current.doc.name).toBe('B')
    expect(edits).toBe(1)
  })

  it.each(['/command', '/command/preview'])('binds a replacement retry to the actual live destination of %s', async path => {
    current.target.sequenceId = 'nested'
    const body = {
      commands: [{ op: 'setDoc', doc: editor('Replacement').doc }], idempotencyKey: path,
      expectedRevision: (await request('/doc')).body.revision, expectedSequenceId: 'nested'
    }
    const first = await request(path, body)
    expect(first.status).toBe(200)
    expect(await request(path, body)).toEqual({ status: 200, body: { ...first.body, idempotentReplay: true } })
    expect(edits).toBe(path === '/command' ? 1 : 0)
  })

  it('returns transcript units for the active sequence with revision and true segment precision', async () => {
    current.doc = addSubtitleTrack(current.doc, [{ start: 0.5, end: 2, text: 'Hola mundo' }], fileSubtitleStyle(current.doc.canvas), 0, null)
    current.doc = addSubtitleTrack(current.doc, [{ start: 1, end: 2, text: 'Otra' }], fileSubtitleStyle(current.doc.canvas), 0, 'inside')
    const revision = (await request('/doc')).body.revision
    expect(await request('/transcript')).toMatchObject({ status: 200, body: {
      count: 1, revision, activeSequenceId: null, units: [{ text: 'Hola mundo', start: 0.5, end: 2, precision: 'segment' }]
    } })
    current.target.sequenceId = 'inside'
    expect((await request('/transcript')).body).toMatchObject({
      count: 1, revision, activeSequenceId: 'inside', units: [{ text: 'Otra' }]
    })
  })

  it('rejects stale analysis and range previews before scheduling even when the project content matches another sequence', async () => {
    const jobs = (await request('/jobs')).body.jobs
    for (const payload of [{ expectedRevision: 'old' }, { expectedSequenceId: 'other' }]) {
      for (const type of ['syncMulticam', 'trackMotion', 'renderPreview', 'transcribe', 'autoSubtitles', 'removeSilences']) {
        expect(await request('/jobs', { type, payload })).toMatchObject({ status: 409, body: { code: 'revision_conflict' } })
      }
      for (const path of ['/preview-render', '/transcribe', '/auto-subtitles', '/remove-silences']) {
        expect(await request(path, payload)).toMatchObject({ status: 409, body: { code: 'revision_conflict' } })
      }
    }
    expect((await request('/jobs')).body.jobs).toEqual(jobs)
  })

  it('advertises public commands and live effect and typography catalogs alongside legacy flags', async () => {
    const { body } = await request('/capabilities')
    expect(body.commands).toMatchObject({
      transactionalBatch: true, expectedRevision: true, expectedSequenceId: true, idempotency: true,
      dryRun: true, structuredMoveResult: true, addColor: true, freezeFrame: true, clipCrop: true, vignette: true,
      operations: { addText: { text: 'required', trackId: 'optional' }, addEffect: { intensityKeyframes: 'optional' },
        addMarker: { time: 'required', label: 'optional', color: 'optional' },
        updateMarker: { markerId: 'required', patch: 'required' }, removeMarker: { markerId: 'required' },
        updateTrack: { trackId: 'required', patch: 'required' }, groupClips: { clipIds: 'required' },
        ungroupClips: { clipIds: 'optional', groupId: 'optional' },
        setCanvas: { width: 'required', height: 'required', fps: 'optional' },
        cutTranscript: { anchor: 'optional', focus: 'optional', range: 'optional' }, createMulticam: { clipIds: 'required', offsets: 'optional' },
        cutMulticam: { groupId: 'optional', clipId: 'optional', at: 'required', angle: 'required' },
        importSubtitles: { format: 'required', content: 'required', at: 'optional', preset: 'optional' } },
      subtitles: { formats: ['srt', 'vtt'], exportEndpoint: '/subtitles', maxCues: 10000, includeTitlesByDefault: false },
      transcript: { rejectionReasons: expect.arrayContaining(['locked_track', 'partial_word', 'accepted_clip']) },
      batch: { minCommands: 1, maxCommands: 1000, standalone: ['setDoc', 'replaceDoc'], historyOnly: ['undo', 'redo'] }
    })
    expect(body.commands.operations).not.toHaveProperty('markSaved')
    expect(body.commands.operations.setDoc).toEqual({ doc: 'required' })
    expect(body.commands.effects.map(({ type }: { type: string }) => type).sort()).toEqual(Object.keys(DEFAULT_FREQ).sort())
    expect(body.commands.effects).toEqual(EFFECTS.map(({ type, label, pixel }) => ({
      type, label, timeline: true, perClip: !pixel, region: type === 'blur', defaultIntensity: defaultEffectIntensity(type)
    })))
    expect(body.commands.text.presets).toEqual(TEXT_PRESETS.map(({ id, name }) => ({ id, name })))
    expect(body.commands.text.templates).toEqual(TITLE_TEMPLATES)
    expect(body.jobs.types).toEqual(expect.arrayContaining(['trackMotion', 'syncMulticam']))
    expect(body.commands.tracking).toMatchObject({ maxSeconds: 60, targets: ['text', 'region', 'overlay'] })
  })
})
