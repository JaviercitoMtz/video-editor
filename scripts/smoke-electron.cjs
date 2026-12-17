// Real Electron smoke test. Never opens or edits the user's profile.
const { _electron } = require('playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { exportParity } = require('./smoke-export-parity.cjs')
const { renderCli } = require('./smoke-render-cli.cjs')
const { agentControls } = require('./smoke-agent-controls.cjs')
const { actionSearch } = require('./smoke-action-search.cjs')
const { viewerText } = require('./smoke-viewer-text.cjs')
const { keyboard } = require('./smoke-keyboard.cjs')
const { auditC } = require('./smoke-audit-c.cjs')
const { withSmokeProfile, smokePort } = require('./smoke-profile.cjs')
const { auditA } = require('./smoke-audit-a.cjs')
const { auditB } = require('./smoke-audit-b.cjs')
const { editing } = require('./smoke-editing.cjs')
const { transcriptEditing } = require('./smoke-transcript-editing.cjs')
const { motion } = require('./smoke-motion.cjs')
const { agentEditing } = require('./smoke-agent-editing.cjs')

async function smoke(profile) {
  const port = await smokePort()
  const env = { ...process.env, VIDEO_EDITOR_SMOKE_PROFILE: profile, VIDEO_EDITOR_AGENT_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_RENDERER_URL
  let app
  const errors = []
  const result = { profile }
  const api = async (route, body, status = 200, method = body ? 'POST' : 'GET') => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const json = await response.json()
    assert.equal(response.status, status, JSON.stringify(json))
    return json
  }
  try {
    app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, 'smoke-launch.cjs')], env })
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
    const page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.stack ?? String(error)))
    await page.locator('#timeline').waitFor()
    result.agentErrors = await testAgentErrors(api, profile, port)
    const projectPath = path.join(profile, 'quick-load.json')
    await api('/save-project', { path: projectPath })
    await api('/command', { op: 'addText', text: 'Edición antes de abrir', at: 0 })
    const conflict = await api('/load-project', { path: projectPath }, 409)
    assert.equal(conflict.code, 'unsaved_changes')
    assert.match(conflict.error, /request\.force.*save the current project/i)
    assert.equal(conflict.details.field, 'request.force')
    const sameProject = (await api('/doc')).doc
    const replaceConflict = await api('/command', { op: 'setDoc', doc: sameProject }, 409)
    assert.equal(replaceConflict.code, 'unsaved_changes')
    assert.equal((await api('/doc')).doc.tracks.find(t => t.kind === 'text').clips.length, 1)
    const loaded = await api('/load-project', { path: projectPath, force: true })
    assert.equal((await api('/doc')).doc.tracks.find(t => t.kind === 'text').clips.length, 0)
    await page.waitForTimeout(1200)
    const entries = await page.evaluate(() => window.api.listRecovery())
    const recovery = await page.evaluate(id => window.api.readRecovery(id), loaded.recoveryId)
    assert.ok(entries.some(item => item.id === loaded.recoveryId && /Antes de abrir/.test(item.name)))
    assert.equal(recovery.doc.tracks.find(t => t.kind === 'text').clips[0].text, 'Edición antes de abrir')
    await page.getByRole('button', { name: 'Archivo', exact: true }).click()
    await page.getByRole('menuitem', { name: /Recuperar copias/ }).click()
    const recoveryDialog = page.getByRole('dialog', { name: 'Recuperar copias' })
    await recoveryDialog.getByRole('button', { name: /Antes de abrir/ }).first().waitFor()
    await recoveryDialog.getByRole('button', { name: 'Cerrar', exact: true }).click()
    const recoveryRoot = path.join(profile, 'project-recovery')
    const movedRecovery = path.join(profile, 'project-recovery-held')
    await fs.rename(recoveryRoot, movedRecovery)
    try {
      await fs.writeFile(recoveryRoot, '')
      await api('/command', { op: 'addText', text: 'Respaldo fallido', at: 0 })
      const beforeFailure = await api('/doc')
      await api('/load-project', { path: projectPath, force: true }, 400)
      assert.equal((await api('/doc')).revision, beforeFailure.revision)
    } finally {
      await fs.unlink(recoveryRoot)
      await fs.rename(movedRecovery, recoveryRoot)
    }
    await api('/load-project', { path: projectPath, force: true })
    result.recovery = 'dirty conflict, durable copy, write failure'
    const locked = (await api('/doc')).doc
    locked.tracks.find(track => track.kind === 'text').locked = true
    await api('/command', { op: 'setDoc', doc: locked })
    const rejected = await api('/command', { commands: [
      { op: 'setProjectName', name: 'Discard on rollback' },
      { op: 'addText', text: 'Blocked', at: 0 }
    ] }, 400)
    assert.equal(rejected.code, 'command_not_applied')
    assert.equal(rejected.commandResults[0].reason, 'rolled_back')
    assert.match(rejected.commandResults[1].reason, /locked/i)
    assert.match(rejected.error, /addText\.trackId.*unlocked/)
    assert.equal(rejected.details.index, 1)
    assert.equal(rejected.details.field, 'addText.trackId')
    assert.equal((await api('/doc')).doc.name, locked.name)
    await api('/load-project', { path: projectPath, force: true })
    const sample = path.join(profile, 'sample.mp4')
    execFileSync(require('ffmpeg-static'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-shortest', '-pix_fmt', 'yuv420p', sample], { windowsHide: true })
    const imported = await api('/import', { path: sample, at: 0 })
    const analysisError = await api('/analyze', { assetId: imported.asset.id, scene: { threshold: 2 } }, 400)
    assert.equal(analysisError.code, 'invalid_request')
    assert.equal(analysisError.error, 'analyze.scene.threshold must be a finite number in the range [0, 1]. Received 2.')
    assert.deepEqual(analysisError.details, { field: 'analyze.scene.threshold', expected: 'a finite number in the range [0, 1]', received: 2 })
    let doc = (await api('/doc')).doc
    doc.canvas = { width: 1280, height: 720, fps: 30 }
    doc.assets[0].transcript = [{ start: 0.2, end: 1, text: 'Llamada importante' }]
    await api('/command', { force: true, commands: [{ op: 'setDoc', doc }] })
    await api('/command', { commands: [{ op: 'addText', text: 'Smoke test', at: 0, duration: 2 }, { op: 'setPlayhead', t: 0.5 }] })
    const title = (await api('/doc')).doc.tracks.find(track => track.kind === 'text').clips[0]
    const update = await api('/command', { op: 'update', clipId: title.id, patch: { style: { color: '#ff0000' } } })
    assert.deepEqual(update.doc.tracks.find(track => track.kind === 'text').clips[0].style, { ...title.style, color: '#ff0000' })
    await page.waitForFunction(() => document.querySelector('[data-subtitle-renderer]')?.dataset.ready === 'true')
    await page.locator('canvas').first().evaluate(c => c.getContext('2d').getImageData(0, 0, 1, 1))
    await page.getByRole('tab', { name: 'Medios', exact: true }).focus()
    const beforeKey = (await api('/doc')).playhead
    await page.keyboard.press('ArrowRight')
    assert.equal((await api('/doc')).playhead, beforeKey)
    await page.keyboard.press('Alt+1')
    await page.getByRole('tab', { name: 'Visor de origen', exact: true }).click()
    const sourceViewer = page.getByRole('group', { name: 'Visor de origen' })
    await sourceViewer.getByLabel('Archivo de origen').selectOption(doc.assets[0].id)
    await sourceViewer.getByLabel('Buscar una frase').fill('llamada')
    await sourceViewer.getByRole('button', { name: /Llamada importante/ }).click()
    assert.equal(await sourceViewer.getByLabel('Entrada', { exact: true }).inputValue(), '0.2')
    const beforeInsert = (await api('/doc')).duration
    await page.getByRole('button', { name: 'Insertar fragmento en el cabezal' }).click()
    assert.ok((await api('/doc')).duration > beforeInsert)
    await page.keyboard.press('Control+z')
    assert.equal((await api('/doc')).duration, beforeInsert)
    doc = (await api('/doc')).doc
    doc.markers = [{ id: 'a', label: 'A', time: 0 }, { id: 'b', label: 'B', time: 1 }]
    await api('/command', { force: true, commands: [{ op: 'setDoc', doc }] })
    await page.keyboard.press('Alt+6')
    assert.equal(await page.getByRole('tab', { name: 'Estructura', exact: true }).getAttribute('aria-selected'), 'true')
    await page.getByRole('button', { name: 'Subir B', exact: true }).click()
    assert.equal((await api('/doc')).doc.markers[0].label, 'B')
    await page.keyboard.press('Control+z')
    assert.equal((await api('/doc')).doc.markers[0].label, 'A')
    await page.evaluate(await fs.readFile(require.resolve('axe-core/axe.min.js'), 'utf8'))
    result.actionSearch = await actionSearch({ page, api })
    result.viewerText = await viewerText({ page, api })
    result.keyboard = await keyboard({ page, api })
    result.agentControls = await agentControls({ page, api, profile, project: doc })
    result.auditA = await auditA({ page, api })
    const stress = structuredClone(doc)
    for (const track of stress.tracks) track.clips = ['video', 'audio'].includes(track.kind) && track.clips.length
      ? Array.from({ length: 100 }, (_, i) => ({ ...track.clips[0], id: `${track.id}-${i}`, start: i * 2, inPoint: 0, outPoint: 2, linkId: `link-${i}` })) : []
    await api('/command', { force: true, commands: [{ op: 'setDoc', doc: stress }] })
    await api('/command', { commands: [{ op: 'setPlayhead', t: 150.5 }] })
    await page.waitForFunction(() => Number(document.querySelector('canvas')?.dataset.videoDecoders) > 0)
    result.pool = await page.locator('canvas').first().evaluate(c => ({ video: c.dataset.videoDecoders, audio: c.dataset.audioDecoders }))
    assert.ok(Number(result.pool.video) < 10)
    // Loading the populated timeline re-enables Export. Its opacity can still
    // be interpolating on the first frame that has a video decoder.
    const waitForTransitions = () => page.waitForFunction(() => !document.getAnimations().some(animation =>
      animation instanceof CSSTransition && (animation.pending || animation.playState === 'running')))
    await waitForTransitions()
    result.accessibility = await page.evaluate(async () => {
      const { violations } = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })
      return violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ html, target, failureSummary, any }) =>
        ({ html, target, failureSummary, checks: any.map(({ id, data }) => ({ id, data })) })) }))
    })
    assert.deepEqual(result.accessibility, [], JSON.stringify(result.accessibility, null, 2))
    const exportButton = page.getByRole('button', { name: 'Exportar', exact: true })
    await exportButton.hover()
    await waitForTransitions()
    const hover = await exportButton.evaluate(async node =>
      (await axe.run(node, { runOnly: ['color-contrast'] })).violations.flatMap(v => v.nodes.map(n => n.failureSummary)))
    assert.deepEqual(hover, [])
    assert.deepEqual(errors, [])
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2))
    await page.getByRole('button', { name: 'Ampliar visor', exact: true }).click()
    const preview = await page.locator('canvas').first().boundingBox()
    assert.ok(preview.height > 200, JSON.stringify(preview))
    result.zoomPreview = preview
    await page.getByRole('button', { name: 'Reducir visor', exact: true }).click()
    result.hardware = await page.evaluate(() => window.api.hardwareProfile())
    result.exportParity = await exportParity({ app, page, profile, api })
    result.renderCli = await renderCli({ app, page, profile, api })
    result.silenceJobs = await testSilenceJobs(api, profile, sameProject)
    result.reelImport = await testReelImport({ app, page, profile, api, sample })
    result.auditC = await auditC({ page, api, app })
    result.auditB = await auditB({ app, page, api, profile })
    result.editing = await editing({ app, page, api, profile })
    result.transcriptEditing = await transcriptEditing({ app, page, api, profile })
    result.motion = await motion({ app, page, api, profile })
    result.agentEditing = await agentEditing({ app, page, api, profile })
    assert.deepEqual(errors, [])
    await fs.writeFile(path.join(profile, 'results.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result, null, 2))
  } finally { await app?.close() }
}

async function testAgentErrors(api, profile, port) {
  function check(result, code, field, expected, received) {
    assert.equal(result.code, code)
    assert.deepEqual({ field: result.details.field, expected: result.details.expected, received: result.details.received },
      { field, expected, received })
    assert.ok(result.error.includes(field), result.error)
    assert.ok(result.error.includes(expected), result.error)
    assert.ok(result.error.includes(JSON.stringify(received)), result.error)
  }

  const send = (route, headers, body) => fetch(`http://127.0.0.1:${port}${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers, body
  })
  const malformed = await send('/command', { 'Content-Type': 'application/json' }, '{')
  assert.equal(malformed.status, 400)
  check(await malformed.json(), 'invalid_request', 'request.body', 'valid JSON', '<invalid JSON, 1 characters>')
  const forbidden = await send('/ping', { Origin: 'null' })
  assert.equal(forbidden.status, 403)
  check(await forbidden.json(), undefined, 'request.headers.origin', 'a non-opaque local origin or an absent header', 'null')

  const { doc, revision } = await api('/doc')
  check(await api('/command', { commands: [{ op: 5 }] }, 400), 'invalid_request',
    'commands[0].op', 'a command name string', 5)
  check(await api('/command', { op: 'addAsset', asset: { id: 'asset', type: 'document' } }, 400), 'invalid_request',
    'addAsset.asset.type', 'one of video, audio, image', 'document')

  const invalidRange = await api('/command/preview', { op: 'addEffect', type: 'blur', intensity: 2 }, 400)
  check(invalidRange, 'command_not_applied', 'addEffect.intensity', 'in the range [0, 1]', 2)
  assert.equal(invalidRange.details.index, 0)
  assert.equal(invalidRange.details.op, 'addEffect')
  assert.equal(invalidRange.commandResults[0].applied, false)

  const text = { op: 'addText', text: 'Test', at: 0, style: { fontSize: 0 } }
  check(await api('/command', text, 400), 'command_not_applied', 'addText.style.fontSize', 'a finite number > 0', 0)
  const noClip = await api('/command', { op: 'move', clipId: 'missing', start: 1 }, 400)
  check(noClip, 'command_not_applied', 'move.clipId', 'an existing clip ID', 'missing')
  assert.equal(noClip.commandResults[0].reason, 'clip-not-found')

  const textTrack = doc.tracks.findIndex(track => track.kind === 'text')
  const invalid = structuredClone(doc)
  invalid.tracks[textTrack].clips.push({ id: 'bad', start: 3, end: 2 })
  const field = `tracks[${textTrack}].clips[0].end`
  for (const op of ['setDoc', 'replaceDoc']) {
    check(await api('/command', { op, doc: invalid }, 400), 'invalid_request',
      `${op}.doc.${field}`, 'a finite number > 3', 2)
  }
  const invalidFile = path.join(profile, 'invalid-project.json')
  await fs.writeFile(invalidFile, JSON.stringify(invalid))
  check(await api('/load-project', { path: invalidFile }, 400), 'invalid_request',
    `/load-project.doc.${field}`, 'a finite number > 3', 2)
  check(await api('/export', { path: 'private-relative-filename' }, 400), 'invalid_request',
    '/export.path', 'an absolute file path', '<redacted string>')
  check(await api('/export', { path: path.join(profile, 'invalid-export.mp4'), settings: { crf: 52 } }, 400),
    'invalid_request', 'export.settings.crf', 'a finite number in the range [0, 51]', 52)
  check(await api('/transcribe', { clipId: 'missing' }, 400), 'invalid_request',
    'transcribe.clipId', 'a video or audio clip ID in the active sequence', 'missing')
  check(await api('/transcribe', { sourceTrackId: 'missing' }, 400), 'invalid_request',
    'transcribe.sourceTrackId', 'a video or audio track in the current project', 'missing')

  const conflict = await api('/command', { op: 'setPlayhead', t: 0, expectedRevision: 'outdated' }, 409)
  check(conflict, 'revision_conflict', '/command.expectedRevision', `the current document revision (${revision})`, 'outdated')
  assert.equal(conflict.details.currentRevision, revision)
  const request = { idempotencyKey: 'smoke-test-key', commands: [{ op: 'setPlayhead', t: 0 }] }
  await api('/command', request)
  const replay = await api('/command', { ...request, commands: [{ op: 'setPlayhead', t: 1 }] }, 409)
  check(replay, 'idempotency_conflict', 'command.idempotencyKey', 'unused or previously used with the same request', '<redacted string>')
  assert.ok(!replay.error.includes(request.idempotencyKey))

  check(await api('/artifacts/missing', undefined, 404), 'artifact_not_found', 'artifacts.id', 'an existing artifact ID', 'missing')
  const edit = { artifactId: 'missing', variantId: 'balanced' }
  check(await api('/edit/apply-variant', edit, 404), 'edit_plan_not_found',
    '/edit/apply-variant.artifactId', 'an existing edit-plan artifact ID', 'missing')
  const { artifact } = await api('/edit/variants', { candidates: [] })
  await api('/command', { op: 'setProjectName', name: 'Stale plan fixture' })
  const current = (await api('/doc')).revision
  const stale = await api('/edit/apply-variant', { ...edit, artifactId: artifact.id }, 409)
  check(stale, 'stale_edit_plan', '/edit/apply-variant.artifactId',
    `an edit plan for the current revision (${current})`, artifact.id)
  assert.equal(stale.details.planRevision, revision)
  await api('/command', { op: 'undo' })

  const { job } = await api('/jobs', { type: 'export', payload: { path: 'relative.mp4' } })
  let failed
  for (let i = 0; i < 40; i++) {
    failed = (await api('/jobs/' + job.id)).job
    if (failed.state === 'failed') break
    await delay(50)
  }
  assert.equal(failed.state, 'failed')
  check(failed, undefined, 'export.payload.path', 'an absolute .mp4 file path', '<redacted string>')
  assert.equal((await api('/doc')).revision, revision)
  return 'transport, batch validation, document, redaction, conflicts, references and failed job'
}

async function testReelImport({ app, page, profile, api, sample }) {
  const folder = path.join(profile, 'reel-import')
  await fs.mkdir(folder)
  const spec = path.join(folder, 'reel.json')
  const write = (first, second) => fs.writeFile(spec, JSON.stringify({
    fuente: sample, tramos: [[0, 1.8]], titulo: { de: 0, a: 0.3, texto: 'Inicio' },
    vinetas: [{ de: 0.6, a: 1 }], subs: [[0.4, first, 'j'], [1.1, second, 'o']]
  }))
  const captions = state => state.doc.tracks.find(track => track.id === 'reel-subtitles').clips
  await api('/command', { op: 'setProjectName', name: 'Edición antes del reel' })
  const before = await api('/doc')
  await fs.writeFile(spec, '{')
  assert.match((await api('/import-reel', { path: folder, force: true }, 400)).error, /reel\.json/)
  await fs.writeFile(spec, JSON.stringify({ fuente: 'no-existe.mp4', tramos: [[0, 1]] }))
  assert.match((await api('/import-reel', { path: folder, force: true }, 400)).error, /no-existe\.mp4/)
  await fs.writeFile(spec, JSON.stringify({ fuente: sample, tramos: [[0, 1]],
    imagenes: [{ de: 0, a: 1, archivo: 'no-existe.png' }] }))
  assert.match((await api('/import-reel', { path: folder, force: true }, 400)).error, /no-existe\.png/)
  assert.equal((await api('/doc')).revision, before.revision)
  await write('primero', 'segundo')
  const conflict = await api('/import-reel', { path: folder }, 409)
  assert.equal(conflict.code, 'unsaved_changes')
  const fresh = await api('/import-reel', { path: folder, force: true })
  assert.equal(fresh.doc.schemaVersion, 3)
  assert.equal(fresh.regenerated, false)
  assert.ok(fresh.recoveryId)
  assert.equal((await api('/verify', {})).report.valid, true)
  const recovered = await page.evaluate(id => window.api.readRecovery(id), fresh.recoveryId)
  assert.equal(recovered.doc.name, 'Edición antes del reel')

  const legacy = structuredClone(fresh.doc)
  const oldFolder = 'clip-studio' // Compatibility fixture for v0.1.0 resources and batch IDs.
  assert.ok(legacy.reelImport.batch.startsWith('mtz-reel:'))
  legacy.id = legacy.reelImport.batch = legacy.reelImport.batch.replace('mtz-reel:', oldFolder + ':')
  for (const track of legacy.tracks) for (const clip of track.clips) clip.origin.batch = legacy.reelImport.batch
  const overlays = legacy.assets.filter(a => a.type === 'image')
  assert.equal(overlays.length, 4)
  for (const asset of overlays) {
    asset.path = path.join(profile, 'old-install', 'resources', oldFolder, path.basename(asset.path))
  }
  const saved = path.join(profile, 'legacy-reel.json')
  await fs.writeFile(saved, JSON.stringify(legacy))
  await api('/load-project', { path: saved, force: true })
  const opened = (await api('/doc')).doc
  for (const asset of overlays) {
    const restored = opened.assets.find(a => a.id === asset.id)
    assert.equal(restored.path, fresh.doc.assets.find(a => a.id === asset.id).path)
    await fs.access(restored.path)
  }
  assert.deepEqual(opened.tracks, legacy.tracks)
  assert.equal((await api('/verify', {})).report.valid, true)

  await api('/command', { op: 'select', clipId: captions(fresh)[0].id })
  await page.locator('#timeline').focus()
  await page.keyboard.press('Delete')
  const edited = await api('/doc')
  assert.equal(captions(edited).length, 1)
  await write('no reaparece', 'actualizado')
  const stale = await api('/import-reel', { path: folder, force: true, expectedRevision: fresh.revision }, 409)
  assert.equal(stale.code, 'revision_conflict')
  const regenerated = await api('/import-reel', { path: folder, force: true, expectedRevision: edited.revision })
  assert.equal(regenerated.regenerated, true)
  assert.equal(regenerated.doc.reelImport.batch, legacy.reelImport.batch)
  assert.equal(regenerated.report[0].reason, 'owner-deleted')
  assert.equal(regenerated.report[0].proposed.clip.text, 'no reaparece')
  assert.deepEqual(captions(regenerated).map(clip => clip.text), ['actualizado'])
  await api('/command', { op: 'undo' })
  assert.equal((await api('/doc')).revision, edited.revision)

  // The owner accepts the remaining caption in the Agent panel. Regeneration
  // keeps it as is and reports it as accepted.
  // Earlier steps zoom the window, which can leave the project tools closed.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('editor:panel', { detail: 'revision' })))
  const agentPanel = page.getByRole('tabpanel', { name: 'Revisión' })
  await agentPanel.getByRole('button', { name: /segundo/ }).click()
  await agentPanel.getByRole('group', { name: 'Pieza actual' }).getByRole('button', { name: 'Aceptar', exact: true }).click()
  const accepted = await api('/doc')
  assert.equal(captions(accepted)[0].origin.accepted, true)
  assert.equal(captions(accepted)[0].origin.touchedByUser, undefined)
  await write('no reaparece', 'cambiado')
  const kept = await api('/import-reel', { path: folder, force: true, expectedRevision: accepted.revision })
  assert.equal(kept.doc.reelImport.batch, legacy.reelImport.batch)
  assert.deepEqual(captions(kept).map(clip => clip.text), ['segundo'])
  const acceptedEntry = kept.report.find(entry => entry.reason === 'owner-accepted')
  assert.equal(acceptedEntry.ref, captions(accepted)[0].origin.ref)
  assert.equal(acceptedEntry.proposed.clip.text, 'cambiado')
  await api('/command', { op: 'undo' })
  await api('/command', { op: 'undo' })
  assert.equal((await api('/doc')).revision, edited.revision)
  await write('no reaparece', 'actualizado')

  await app.evaluate(({ dialog }, directory) => {
    globalThis.originalReelDialogs = [dialog.showOpenDialog, dialog.showMessageBox]
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] })
    dialog.showMessageBox = async () => ({ response: 1 })
  }, folder)
  try {
    await page.getByRole('button', { name: 'Archivo', exact: true }).click()
    await page.getByRole('menuitem', { name: /Abrir reel MTZ/ }).click()
    await page.getByRole('button', { name: /avisos? del reel/ }).waitFor()
    await page.getByRole('button', { name: 'Archivo', exact: true }).click()
    await page.getByRole('menuitem', { name: /Avisos del reel/ }).click()
    const reelNotices = page.getByRole('dialog', { name: 'Avisos del reel' })
    await reelNotices.getByRole('heading', { level: 3 }).first().waitFor()
    await reelNotices.getByRole('button', { name: 'Cerrar', exact: true }).click()
    assert.deepEqual(captions(await api('/doc')).map(clip => clip.text), ['actualizado'])
  } finally {
    await app.evaluate(({ dialog }) => {
      ;[dialog.showOpenDialog, dialog.showMessageBox] = globalThis.originalReelDialogs
      delete globalThis.originalReelDialogs
    })
  }
  return 'legacy overlays and provenance, HTTP conflict, recovery, undo and folder dialog'
}

async function testSilenceJobs(api, profile, template) {
  const source = path.join(profile, 'silence.flac')
  // Enough samples to leave the real FFmpeg worker busy during the next HTTP edit.
  execFileSync(require('ffmpeg-static'), ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=192000:cl=stereo',
    '-t', '360', '-c:a', 'flac', source])
  const empty = { ...template, tracks: template.tracks.map(track => ({ ...track, clips: [] })) }
  await api('/command', { op: 'setDoc', doc: empty, force: true })
  await api('/import', { path: source, at: 0 })
  const quiet = (await api('/doc')).doc
  const start = async (sound = true) => (await api('/jobs', { type: 'removeSilences', payload: { transition: true, sound } })).job.id
  const finish = async id => {
    for (let i = 0; i < 150; i++) {
      const { job } = await api(`/jobs/${id}`)
      if (['failed', 'cancelled', 'completed'].includes(job.state)) return job
      await delay(50)
    }
    throw new Error(`Silence job ${id} did not finish`)
  }
  const verifyUnchanged = async (jobId, expected, state, code) => {
    const job = await finish(jobId)
    assert.equal(job.state, state, JSON.stringify(job))
    if (code) assert.equal(job.code, code, JSON.stringify(job))
    assert.equal((await api('/doc')).revision, expected.revision)
  }

  const changedProject = await start()
  const other = { ...empty, id: 'silence-destination' }
  await api('/command', { op: 'setDoc', doc: other, force: true })
  const unrelated = await api('/command', { op: 'addText', text: 'Keep me', at: 1, duration: 5 })
  await verifyUnchanged(changedProject, unrelated, 'failed', 'revision_conflict')

  await api('/command', { op: 'setDoc', doc: quiet, force: true })
  const editedProject = await start()
  const edited = await api('/command', { op: 'addText', text: 'Keep this too', at: 1, duration: 5 })
  await verifyUnchanged(editedProject, edited, 'failed', 'revision_conflict')

  const beforeCancel = await api('/doc')
  const cancelled = await start()
  await api(`/jobs/${cancelled}`, undefined, 200, 'DELETE')
  await verifyUnchanged(cancelled, beforeCancel, 'cancelled')

  const completed = await finish(await start())
  assert.equal(completed.state, 'completed', JSON.stringify(completed))
  assert.ok(completed.result.durationAfter < completed.result.durationBefore)
  const prepared = (await api('/doc')).doc
  const soundAsset = prepared.assets.find(asset => asset.path !== source)
  assert.ok(soundAsset)
  assert.ok(prepared.tracks.some(track => track.clips.some(clip => clip.assetId === soundAsset.id)))
  const undo = await api('/command', { op: 'undo' })
  assert.ok(!undo.doc.tracks.some(track => track.clips.some(clip => clip.assetId === soundAsset.id)))
  assert.ok(undo.duration < beforeCancel.duration)
  return 'project conflict, revision conflict, cancellation, separate dressing undo'
}
withSmokeProfile('video-editor-smoke-', smoke).catch(error => { console.error(error); process.exitCode = 1 })
