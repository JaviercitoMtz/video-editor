const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { readFile } = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const ffmpeg = require('ffmpeg-static')

async function until(check, message) {
  const deadline = Date.now() + 10_000
  do {
    if (await check()) return
    await delay(30)
  } while (Date.now() < deadline)
  assert.fail(message)
}

// Retain a real preload invoke at the main-process handler, then deliver a
// deterministic result. Restore the handler even when an assertion fails.
async function holdIpc(app, channel, result, run) {
  await app.evaluate(({ ipcMain }, name) => {
    const original = ipcMain._invokeHandlers.get(name)
    if (!original) throw new Error(`No IPC handler registered for ${name}`)
    let resolve
    const gate = new Promise(done => { resolve = done })
    globalThis.auditCIpc = {
      calls: 0, resolve,
      restore() {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, original)
        delete globalThis.auditCIpc
      }
    }
    ipcMain.removeHandler(name)
    ipcMain.handle(name, () => {
      globalThis.auditCIpc.calls++
      return gate
    })
  }, channel)
  const calls = () => app.evaluate(() => globalThis.auditCIpc.calls)
  const release = () => app.evaluate((_electron, value) => {
    globalThis.auditCIpc.resolve(value?.pcmBase64 ? Uint8Array.from(Buffer.from(value.pcmBase64, 'base64')) : value)
  }, result)
  try {
    return await run({ calls, release })
  } finally {
    await release()
    await app.evaluate(() => globalThis.auditCIpc.restore())
  }
}

async function auditC({ page, api, app }) {
  const previous = await app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]
    const previous = { zoom: webContents.getZoomFactor(), throttle: webContents.getBackgroundThrottling() }
    webContents.setZoomFactor(1)
    // Other suites may take desktop focus while this one measures playback.
    webContents.setBackgroundThrottling(false)
    return previous
  })
  try {
    return await exerciseAudit({ page, api, app })
  } finally {
    await app.evaluate(({ BrowserWindow }, previous) => {
      const { webContents } = BrowserWindow.getAllWindows()[0]
      webContents.setZoomFactor(previous.zoom)
      webContents.setBackgroundThrottling(previous.throttle)
    }, previous)
  }
}

async function exerciseAudit({ page, api, app }) {
  const profile = await app.evaluate(({ app }) => app.getPath('userData'))
  const sample = path.join(profile, 'audit-c-tone.mp4')
  const still = path.join(profile, 'audit-c-still.png')
  const silent = path.join(profile, 'audit-c-silent.mp4')
  const video = ['-f', 'lavfi', '-i', 'color=c=blue:size=320x240:duration=6:rate=30']
  for (const [output, audio] of [[sample, 'sine=frequency=440:duration=6'], [silent, 'anullsrc=r=16000:cl=mono']]) {
    execFileSync(ffmpeg, ['-v', 'error', ...video, '-f', 'lavfi', '-i', audio, '-shortest',
      '-pix_fmt', 'yuv420p', '-threads', '1', output], { windowsHide: true })
  }
  execFileSync(ffmpeg, ['-v', 'error', ...video, '-frames:v', '1', '-threads', '1', still], { windowsHide: true })

  const media = await api('/import', { path: sample })
  const image = await api('/import', { path: still })
  const silence = await api('/import', { path: silent })
  const command = (op, fields) => api('/command', { op, ...fields })
  const seek = t => command('setPlayhead', { t })
  const load = doc => command('setDoc', { doc, force: true })
  const read = () => api('/doc')
  const button = (name, root = page) => root.getByRole('button', { name, exact: typeof name === 'string' })
  const tab = (name, root = page) => root.getByRole('tab', { name, exact: true })
  const rail = page.getByRole('tablist', { name: 'Riel de paneles' })
  const openPanel = async name => {
    const item = tab(name, rail)
    if (await item.getAttribute('aria-selected') !== 'true') await item.click()
    await page.getByRole('tabpanel', { name, exact: true }).waitFor()
  }
  const openAudio = async name => {
    await openPanel('Audio')
    await tab(name, page.getByRole('tablist', { name: 'Secciones de Audio' })).click()
  }
  const group = name => page.getByRole('group', { name, exact: true })
  const disabled = control => control.getAttribute('aria-disabled').then(value => value === 'true')
  const transport = group('Transporte')
  const review = group('Quitar silencios')
  const search = button('Buscar silencios', review)
  const useRange = button('Usar el rango I–O', review)
  const removeOne = button(/^Quitar 1 silencio/, review)
  const listen = button('Escuchar corte 1', review)

  const primary = { id: 'aud-c-video', assetId: media.asset.id, start: 0, inPoint: 0, outPoint: 6, muted: true, linkId: 'aud-c-link' }
  const primaryAudio = { id: 'aud-c-audio', assetId: media.asset.id, start: 0, inPoint: 0, outPoint: 6,
    volume: 1, muted: false, linkId: 'aud-c-link' }
  const nested = { ...primary, id: 'aud-c-nested', linkId: 'aud-c-nested-link', sequenceId: 'aud-c-sequence' }
  const nestedAudio = { ...primaryAudio, id: 'aud-c-nested-audio', linkId: nested.linkId, sequenceId: nested.sequenceId }
  const fixture = {
    schemaVersion: 3, id: 'audit-c', name: 'Auditoría C',
    canvas: { width: 320, height: 240, fps: 30 }, assets: [media.asset],
    sequences: [{ id: nested.sequenceId, name: 'Secuencia anidada' }],
    tracks: [
      { id: 'aud-c-video-track', kind: 'video', clips: [primary, nested] },
      { id: 'aud-c-audio-track', kind: 'audio', clips: [primaryAudio, nestedAudio] },
      { id: 'aud-c-text-track', kind: 'text', clips: [] }
    ]
  }
  const setSequence = async sequence => {
    await button('Avanzado').click()
    await page.getByRole('combobox', { name: 'Secuencia que se ve' }).selectOption(sequence)
    await page.keyboard.press('Escape')
  }
  const markRange = async () => {
    await seek(1)
    await button('Entrada', group('Entrada y salida')).click()
    await seek(2)
    await button('Salida', group('Entrada y salida')).click()
    await useRange.click()
    assert.equal(await disabled(removeOne), false)
  }
  const unchanged = async before => {
    const after = await read()
    assert.equal(after.revision, before.revision)
    assert.deepEqual(after.doc, before.doc)
  }
  const invalidated = async (control, before) => {
    await review.getByRole('alert').filter({ hasText: 'Cambió el proyecto o la secuencia' }).waitFor()
    assert.equal(await disabled(control), true)
    // A direct DOM click bypasses Playwright's aria-disabled actionability
    // check but still exercises the editor's handling of the button.
    await control.evaluate(node => node.click())
    await unchanged(before)
  }

  await openAudio('Silencios')
  for (const [from, to] of [['', nested.sequenceId], [nested.sequenceId, '']]) {
    const selectClip = sequence => command('select', { clipId: sequence ? nested.id : primary.id })
    await load(fixture)
    if (from) await setSequence(from)
    await markRange()
    const before = await read()
    await listen.click()
    await button('Pausar', transport).waitFor()
    await setSequence(to)
    await button('Reproducir', transport).waitFor()
    await invalidated(removeOne, before)
    assert.equal(await disabled(listen), true)
    await setSequence(from)
    await invalidated(removeOne, before)
    await markRange()
    // A dry run restores the document synchronously and is not an edit.
    await api('/command/preview', { op: 'setProjectName', name: 'Solo vista previa' })
    assert.equal(await disabled(removeOne), false)
    await removeOne.click()
    const actual = await read()
    const otherClips = doc => doc.tracks.flatMap(track => track.clips).filter(clip => (clip.sequenceId ?? '') === to)
    assert.notEqual(actual.revision, before.revision)
    assert.deepEqual(otherClips(actual.doc), otherClips(before.doc))
    await command('undo')
    await unchanged(before)

    for (const pending of [false, true]) {
      await setSequence(from)
      await selectClip(from)
      await holdIpc(app, 'media:detectSilences', [{ start: 1, end: 2 }], async ({ calls, release }) => {
        await search.click()
        await until(async () => await calls() === 1, 'Silence detection did not reach IPC')
        if (!pending) {
          await release()
          await removeOne.waitFor()
          assert.equal(await disabled(removeOne), false)
        }
        await setSequence(to)
        await release()
        await selectClip(to)
        await until(async () => !await disabled(search), 'Silence detection did not finish')
        await invalidated(pending ? button('Quitar silencios', review) : removeOne, before)
        if (pending) assert.equal(await review.getByRole('list', { name: 'Cortes propuestos' }).count(), 0)
      })
    }
  }

  const silentFixture = {
    ...fixture, assets: [silence.asset],
    tracks: fixture.tracks.map(track => ({
      ...track, clips: track.clips.map(clip => ({ ...clip, assetId: silence.asset.id }))
    }))
  }
  await load(silentFixture)
  const beforeApiCut = await read()
  const rejected = await api('/remove-silences', { clipId: nested.id }, 400)
  assert.equal(rejected.code, 'invalid_request')
  await unchanged(beforeApiCut)
  await setSequence(nested.sequenceId)
  const apiCut = await api('/remove-silences', { clipId: nestedAudio.id, transition: true })
  assert.ok(apiCut.removed.length > 0)
  const mainClips = doc => doc.tracks.flatMap(track => track.clips).filter(clip => !clip.sequenceId)
  assert.deepEqual(mainClips((await read()).doc), mainClips(beforeApiCut.doc))

  // The program keeps playing across the rail while CutReview is idle.
  await load(fixture)
  await openAudio('Mezcla')
  await transport.getByRole('combobox', { name: 'Velocidad de escucha' }).selectOption('1')
  await seek(0.5)
  await button('Reproducir', transport).click()
  try {
    await until(async () => (await read()).playhead > 0.55, 'Program clock did not start in Audio')
  } catch (error) {
    const { playhead, duration } = await read()
    throw new Error(`${error.message} (playhead ${playhead}, duration ${duration}, playing ${await button('Pausar', transport).count() > 0})`)
  }
  const beforeRail = (await read()).playhead
  await openPanel('Medios')
  await button('Pausar', transport).waitFor()
  await until(async () => (await read()).playhead > beforeRail + 0.09, 'Changing rail panels paused the program')
  await openAudio('Mezcla')
  const resumedAt = (await read()).playhead
  await until(async () => (await read()).playhead > resumedAt + 0.09, 'Returning to Audio paused the program')
  await button('Pausar', transport).click()
  await openAudio('Silencios')
  await markRange()
  await listen.click()
  await button('Pausar', transport).waitFor()
  await openAudio('Mezcla')
  await button('Reproducir', transport).waitFor()
  const stoppedAt = (await read()).playhead
  await delay(180)
  assert.equal((await read()).playhead, stoppedAt)
  await openAudio('Silencios')
  await listen.click()
  await button('Pausar', transport).waitFor()
  await openPanel('Medios')
  await button('Reproducir', transport).waitFor()
  await tab('Visor de origen').click()
  const source = group('Visor de origen')
  await source.getByRole('combobox', { name: 'Archivo de origen' }).selectOption(media.asset.id)
  const sourceVideo = source.locator('video[aria-label^="Visor de origen"]')
  await sourceVideo.evaluate(video => video.play())
  await until(() => sourceVideo.evaluate(video => !video.paused && video.currentTime > 0.1), 'Source audio did not play')
  const sourceHandle = await sourceVideo.elementHandle()
  await tab('Proyecto').click()
  await until(() => sourceHandle.evaluate(video => video.paused), 'Hidden source audio kept playing')
  const sourceTime = await sourceHandle.evaluate(video => video.currentTime)
  await delay(180)
  assert.equal(await sourceHandle.evaluate(video => video.currentTime), sourceTime)
  await sourceHandle.dispose()
  await seek(0.5)
  await button('Reproducir', transport).click()
  await until(async () => (await read()).playhead > 0.62, 'The program did not play after leaving the source viewer')
  await button('Pausar', transport).click()

  await subtitleChecks({ page, api, app, command, load, read, openPanel, disabled, unchanged, fixture,
    primary, media: media.asset, image: image.asset, silence: silence.asset })

  const guide = await readFile(path.join(__dirname, '../AGENTS.md'), 'utf8')
  const example = JSON.parse(guide.match(/\*\*Program fade\*\*\. Use `([^`]+)`/)[1])
  const beforePreview = await read()
  const preview = await api('/command/preview', example)
  assert.equal(preview.commandResults[0].applied, true)
  const effect = preview.doc.tracks.flatMap(track => track.clips).find(clip => clip.id === preview.commandResults[0].clipId)
  assert.equal(effect.effect.type, 'program-fade')
  await unchanged(beforePreview)
  return {
    silenceRanges: 'manual, completed and pending detection in both sequence directions',
    audioLifecycle: 'program and source clocks, tab hide and panel unmount',
    subtitles: 'silent jobs and UI, protected overlaps, append, one undo and retained IPC',
    programFade: 'documented command previews successfully'
  }
}

async function subtitleChecks({ page, api, app, command, load, read, openPanel, disabled, unchanged,
  fixture, primary, media, image, silence }) {
  const color = { id: 'aud-c-solid', type: 'color', color: '#000000', name: 'Color sólido', duration: 0, width: 320, height: 240 }
  const style = { fontFamily: 'Montserrat', fontSize: 36, color: '#ffffff', x: 0.5, y: 0.8, italic: false, align: 'center' }
  const caption = (id, start, end, source, origin) => ({ id, start, end, text: id, source, style, origin })
  const accepted = caption('Aceptado', 0.1, 1, 'transcription', { by: 'agent', accepted: true })
  const edited = caption('Retocado', 1.1, 2, 'transcription', { by: 'user', touchedByUser: true })
  const pending = caption('Pendiente', 3, 4, 'transcription', { by: 'agent' })
  const manual = caption('Manual', 4, 5, 'manual', { by: 'user' })
  const captions = [accepted, edited, pending, manual]
  const subtitleFixture = asset => ({
    ...fixture, id: 'audit-c-subtitles', assets: [asset], sequences: [],
    tracks: [
      { ...fixture.tracks[0], clips: [{ ...primary, assetId: asset.id, linkId: undefined }] },
      { ...fixture.tracks[2], clips: captions }
    ]
  })
  const segments = [
    { text: 'Chocaría con aceptado', start: 0.25, end: 0.9 },
    { text: 'Chocaría con retocado', start: 1.25, end: 1.9 },
    { text: 'Subtítulo nuevo', start: 3.2, end: 3.85 }
  ]
  const onScreen = () => page.getByRole('region', { name: 'Subtítulos automáticos' })
  const status = text => onScreen().getByRole('status').filter({ hasText: text })
  const generate = () => onScreen().getByRole('button', { name: 'Generar de nuevo', exact: true })
  const undo = page.getByRole('button', { name: 'Deshacer', exact: true })
  const redo = page.getByRole('button', { name: 'Rehacer', exact: true })
  const waitJob = async payload => {
    const { job: started } = await api('/jobs', { type: 'autoSubtitles', payload })
    let job
    await until(async () => {
      ;({ job } = await api(`/jobs/${started.id}`))
      return ['failed', 'cancelled', 'completed'].includes(job.state)
    }, 'Subtitle job did not finish')
    assert.equal(job.state, 'completed', JSON.stringify(job))
    return job.result
  }
  await openPanel('Textos')
  // Only the Whisper response is synthetic. Audio extraction, grouping, the
  // controller and the commit still run through the built renderer.
  await page.evaluate(segments => {
    globalThis.auditCWhisper = { original: window.Worker, requests: [], chunks: [] }
    window.Worker = new Proxy(window.Worker, {
      construct(Worker, args) {
        if (!String(args[0]).includes('whisper.worker')) return Reflect.construct(Worker, args)
        const worker = new EventTarget()
        worker.postMessage = ({ requestId, language }) => {
          const audit = globalThis.auditCWhisper
          audit.requests.push(language)
          queueMicrotask(() => worker.dispatchEvent(new MessageEvent('message', {
            data: { requestId, type: 'done', granularity: 'sentence', chunks: audit.chunks.map(index => ({
              text: segments[index].text, timestamp: [segments[index].start, segments[index].end]
            })) }
          })))
        }
        worker.terminate = () => {}
        return worker
      }
    })
  }, segments)
  try {
    const legacyPreset = 'clip-studio' // Compatibility with pre-0.1.1 API clients.
    assert.ok(!JSON.stringify(await api('/capabilities')).includes(legacyPreset))
    for (const asset of [color, image, silence]) {
      await load(subtitleFixture(asset))
      await command('setProjectName', { name: 'Nombre anterior' })
      await command('undo')
      const before = await read()
      assert.equal(await disabled(undo), true)
      assert.equal(await disabled(redo), false)
      await generate().click()
      await status('No se detectó voz').waitFor()
      await unchanged(before)
      const result = await waitJob({})
      assert.equal((await api('/auto-subtitles', { preset: legacyPreset })).added, 0)
      assert.deepEqual({ added: result.added, segments: result.segments, preserved: result.preserved },
        { added: 0, segments: [], preserved: 2 })
      await unchanged(before)
      assert.equal(await disabled(undo), true)
      assert.equal(await disabled(redo), false)
    }

    const readCaptions = doc => doc.tracks.find(track => track.kind === 'text').clips
    const assertReplaced = doc => {
      const after = readCaptions(doc)
      for (const kept of [accepted, edited, manual]) assert.deepEqual(after.find(clip => clip.id === kept.id), kept)
      assert.equal(after.length, 4)
      assert.equal(after.some(clip => clip.id === pending.id), false)
      assert.equal(after.filter(clip => clip.text === 'Subtítulo nuevo').length, 1)
    }
    await load(subtitleFixture(color))
    const beforeApi = await read()
    // Inject only the plan segments at the main-to-renderer commit boundary,
    // exercising the actual job, IPC result, guarded apply and undo paths.
    await app.evaluate(({ BrowserWindow }, segments) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      const original = contents.send
      globalThis.auditCUnpatch = () => { contents.send = original; delete globalThis.auditCUnpatch }
      contents.send = function (channel, request, ...rest) {
        if (channel === 'agent:request' && request.action === 'applyAutoSubtitles') {
          return original.call(this, channel, { ...request, payload: { ...request.payload, segments } }, ...rest)
        }
        return original.call(this, channel, request, ...rest)
      }
    }, segments)
    try {
      const replaced = await waitJob({ preset: legacyPreset })
      assert.equal(replaced.preserved, 2)
      assert.equal(replaced.added, 1)
      assert.deepEqual(replaced.segments, segments)
      assertReplaced(replaced.doc)
      const generated = readCaptions(replaced.doc).find(clip => clip.text === 'Subtítulo nuevo')
      assert.equal(generated.style.fontWeight, 900)
      assert.equal(generated.style.fontFamily, 'Montserrat')
      await command('undo')
      await unchanged(beforeApi)
      assert.equal(await disabled(undo), true)
      const appended = await waitJob({ replace: false })
      assert.equal(appended.added, 1)
      assert.equal(appended.preserved, 2)
      assert.equal(readCaptions(appended.doc).length, captions.length + 1)
      for (const clip of captions) assert.deepEqual(readCaptions(appended.doc).find(item => item.id === clip.id), clip)
      await command('undo')
      await unchanged(beforeApi)
    } finally {
      await app.evaluate(() => globalThis.auditCUnpatch())
    }

    await load(subtitleFixture(media))
    const beforeUi = await read()
    const options = onScreen().getByRole('button', { name: 'Opciones de los subtítulos automáticos' })
    await options.click()
    await page.getByRole('combobox', { name: 'Idioma', exact: true }).fill('fr')
    await page.keyboard.press('Escape')
    await page.evaluate(() => { globalThis.auditCWhisper.chunks = [0, 1, 2] })
    // Model-free audio fixture with 4.1 s above the detector's noise floor.
    const samples = new Float32Array(6 * 16000)
    samples.fill(0.25, 0, Math.floor(4.1 * 16000))
    const pcmBase64 = Buffer.from(samples.buffer).toString('base64')
    await holdIpc(app, 'transcribe:extractAudio', { pcmBase64 }, async ({ calls, release }) => {
      await generate().click()
      await until(async () => await calls() === 1, 'Audio extraction did not reach IPC')
      for (const name of ['Medios', 'Audio', 'Medios']) {
        await openPanel(name)
        await openPanel('Textos')
        assert.equal(await generate().getAttribute('aria-busy'), 'true')
        assert.equal(await disabled(generate()), true)
        await status('Extrayendo el audio').waitFor()
        await onScreen().getByText('Francés', { exact: true }).waitFor()
        await generate().evaluate(node => node.click())
        assert.equal(await calls(), 1)
      }
      await release()
      await status('Se conservaron 2 subtítulos fijos, bloqueados, aceptados o retocados.').waitFor()
      assert.equal(await generate().getAttribute('aria-busy'), 'false')
      assert.equal(await calls(), 1)
      assert.deepEqual(await page.evaluate(() => globalThis.auditCWhisper.requests.filter(language => language === 'fr')), ['fr'])
    })
    assertReplaced((await read()).doc)
    await command('undo')
    await unchanged(beforeUi)
    assert.equal(await disabled(undo), true)
  } finally {
    await page.evaluate(() => { window.Worker = globalThis.auditCWhisper.original })
  }
}

module.exports = { auditC }
