// Regression checks for the editor, using the isolated Electron smoke profile.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')

const SRT = '1\n00:00:00,125 --> 00:00:00,720\nEspaña 🎬\nPan & café · 1 < 2, 3 > 2\n\n2\n00:00:00,800 --> 00:00:01,200\nAdiós\n'
const template = {
  schemaVersion: 3, id: 'smoke-editing', name: 'Prueba de edición', canvas: { width: 480, height: 270, fps: 30 },
  assets: [], tracks: ['video', 'audio', 'text'].map(kind => ({ id: kind, kind, clips: [] }))
}
const clips = result => result.doc.tracks.flatMap(track => track.clips)
const button = (root, name) => root.getByRole('button', { name, exact: true })
const open = (page, id) => page.evaluate(detail => window.dispatchEvent(new CustomEvent('editor:panel', { detail })), id)
const replace = (api, doc = template) => api('/command', { op: 'setDoc', doc, force: true })
const command = (api, ...commands) => api('/command', { commands })

async function checkAccessibility(page, root) {
  if (!await page.evaluate(() => Boolean(window.axe))) await page.evaluate(require('axe-core').source)
  await page.waitForFunction(() => !document.getAnimations().some(animation =>
    animation instanceof CSSTransition && (animation.pending || animation.playState === 'running')))
  const failures = await root.evaluate(async node => {
    const { violations } = await window.axe.run(node, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }
    })
    return violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])])
  })
  assert.deepEqual(failures, [])
}

async function apiChecks(api) {
  const { commands } = await api('/capabilities')
  assert.equal(commands.operations.importSubtitles.content, 'required')
  assert.equal(commands.subtitles.exportEndpoint, '/subtitles')
  assert.equal(commands.effects.find(e => e.type === 'invert').defaultIntensity, 1)
  assert.ok(commands.text.templates.some(t => t.id === 'lower-third'))
  const initial = await replace(api)
  const cut = { op: 'removeTimeRanges', ranges: [{ start: 2, end: 3 }] }
  const title = { op: 'addText', text: 'Un cuadro', at: 0, duration: 1 / 30 }
  for (const malformed of [{ ...title, dryRun: 'true' }, { commands: [{ ...title, dryRun: true }] }]) {
    assert.equal((await api('/command', malformed, 400)).code, 'invalid_request')
  }
  assert.equal((await api('/doc')).revision, initial.revision)
  const before = await command(api, title, { op: 'addColor', color: '#505050', duration: 4, at: 0 })
  before.doc.tracks.find(t => t.kind === 'text').locked = true
  await replace(api, before.doc)
  const cutResult = await command(api, cut)
  assert.equal(clips(cutResult).find(c => c.text)?.end, 1 / 30)
  assert.equal(cutResult.duration, 3)
  assert.equal((await api('/command', { ...cut, ranges: [{ start: 20, end: 21 }] }, 400)).code, 'command_not_applied')
  assert.equal((await api('/doc')).revision, cutResult.revision)
  assert.equal((await command(api, { op: 'undo' })).duration, 4)

  const start = await replace(api)
  const batch = {
    expectedRevision: start.revision, expectedSequenceId: null,
    commands: [
      { op: 'importSubtitles', content: SRT, format: 'srt' },
      { op: 'addText', text: 'Cabecera', template: 'lower-third', trackId: 'text', at: 1.25 }
    ]
  }
  const preview = await api('/command/preview', batch)
  assert.equal(preview.commandResults[0].createdClips.length, 2)
  assert.equal((await api('/doc')).revision, start.revision)
  assert.equal((await api('/command', { ...batch, expectedSequenceId: 'elsewhere' }, 409)).code, 'revision_conflict')
  const request = { ...batch, idempotencyKey: 'import-smoke' }
  const done = await api('/command', request)
  const report = (await api('/verify', {})).report
  assert.ok(!report.issues.some(issue => issue.code === 'subtitle.outside_canvas'))
  assert.equal((await api('/command', request)).idempotentReplay, true)
  const { content } = await api('/subtitles')
  assert.equal(content, SRT)
  // Decode with a different reader. An internal round trip would hide
  // a literal "&amp;" in a player's rendering of a plain SRT cue.
  const decoded = execFileSync(require('ffmpeg-static'), [
    '-v', 'error', '-f', 'srt', '-i', 'pipe:0', '-c:s', 'ass', '-f', 'ass', 'pipe:1'
  ], { input: content, encoding: 'utf8' })
  assert.ok(decoded.includes('Pan & café · 1 < 2, 3 > 2'))
  const titleId = done.commandResults[1].clipId
  assert.equal((await api('/subtitles?includeTitles=true')).count, 3)
  assert.equal((await api('/command/preview', { op: 'remove', clipId: titleId, ripple: 'false' }, 400)).details.field, 'remove.ripple')
  assert.equal((await api('/doc')).revision, done.revision)
  assert.equal(clips(await command(api, { op: 'undo' })).length, 0)
  await replace(api, { ...template, id: 'other-project' })
  assert.equal((await api('/command', request, 409)).code, 'idempotency_conflict')
  assert.equal(clips(await api('/doc')).length, 0)
  return { publicCommands: Object.keys(commands.operations).length, singleFrame: true, safePreview: true, replayScoped: true }
}

async function planChecks({ api, profile }) {
  await replace(api)
  const start = await command(api,
    { op: 'addColor', color: '#112233', at: 0, duration: 12 },
    { op: 'addText', text: 'Keep me', at: 3, duration: 6 })
  const highlight = { name: 'makeHighlightCut', input: { highlights: [] } }
  const hook = { name: 'createHook', input: { range: { start: 3, end: 4 } } }
  const empty = await api('/edit/variants', { candidates: [] })
  for (const v of empty.plan.variants) {
    assert.equal(v.commands.length, 0)
    assert.equal(v.estimatedDuration, 12)
  }
  // Rebuild an old plan in the temporary profile. Those files used to
  // recommend a full deletion when no moment qualified.
  const file = path.join(profile, 'agent-artifacts', empty.artifact.id + '.json')
  const legacy = JSON.parse(await fs.readFile(file, 'utf8'))
  for (const variant of legacy.data.variants) variant.removeRanges = [{ start: 0, end: 12 }]
  await fs.writeFile(file, JSON.stringify(legacy))
  for (const dryRun of [true, false]) {
    const old = { artifactId: empty.artifact.id, variantId: 'balanced', dryRun }
    assert.equal((await api('/edit/apply-variant', old, 400)).code, 'empty_edit_plan')
    assert.equal((await api('/macros/apply', { ...highlight, dryRun }, 400)).code, 'empty_edit_plan')
    assert.equal((await api('/doc')).revision, start.revision)
  }
  const candidates = [{ range: { start: 3, end: 5 }, score: 1 }]
  const options = { mode: 'longform', targetDuration: 2, aspectRatio: '16:9' }
  for (const locked of [true, false]) {
    const project = structuredClone(start.doc)
    project.tracks.find(t => t.kind === 'text').locked = locked
    const current = await replace(api, project)
    const plan = await api('/edit/variants', { candidates, options })
    const apply = { artifactId: plan.artifact.id, variantId: 'fast', includeHook: false, reframe: false }
    for (const [route, body] of [['/macros/apply', hook], ['/edit/apply-variant', apply]]) {
      for (const dryRun of [true, false]) {
        const result = await api(route, { ...body, dryRun }, locked ? 409 : 200)
        if (locked) {
          assert.equal(result.code, 'locked_track')
          assert.equal(result.details.trackId, 'text')
        } else {
          assert.ok(result.duration > 0 && result.duration !== 12)
          if (!dryRun) await command(api, { op: 'undo' })
        }
        assert.equal((await api('/doc')).revision, current.revision)
      }
    }
  }
  // A newly created track may omit its default mix. Merely opening the saved
  // file must leave the revision of a persisted plan intact.
  const created = await command(api, { op: 'importSubtitles', format: 'srt', content: SRT },
    { op: 'addEffect', type: 'sepia', at: 3, duration: 1 })
  const persisted = await api('/edit/variants', { candidates, options })
  const request = { artifactId: persisted.artifact.id, variantId: 'balanced', includeHook: false, reframe: false, dryRun: true }
  const saved = { path: path.join(profile, 'with-plan.project.json') }
  await api('/save-project', saved)
  await api('/load-project', saved)
  assert.equal((await api('/doc')).revision, created.revision)
  assert.equal((await api('/edit/apply-variant', request)).ok, true)
  await command(api, { op: 'addText', text: 'Nueva versión', at: 0 })
  assert.equal((await api('/edit/apply-variant', request, 409)).code, 'stale_edit_plan')
  return { oldPlanBlocked: true, emptyHighlightsBlocked: true, lockedTracks: true, unlockedUndo: true, planSurvivesReopen: true }
}

async function chooseSequence(page, id) {
  await button(page, 'Avanzado').click()
  await page.getByRole('combobox', { name: 'Secuencia que se ve' }).selectOption(id)
  await page.keyboard.press('Escape')
}

async function sequencePlanChecks({ api, page }) {
  await replace(api)
  const { doc } = await command(api,
    { op: 'addColor', at: 0, duration: 2, color: '#804020' },
    { op: 'addText', text: 'Rótulo', template: 'chapter', at: 4, duration: 4 },
    { op: 'addText', text: 'Principal', at: 7, duration: 1 })
  const range = { start: 5, end: 7 }
  const plan = { candidates: [{ range, score: 1 }], options: { mode: 'tiktok', targetDuration: 2 } }
  const makeHighlights = { name: 'makeHighlightCut', input: { highlights: [range] } }
  assert.equal((await api('/macros/apply', makeHighlights, 400)).code, 'empty_edit_plan')
  const empty = await api('/edit/variants', plan)
  assert.equal((await api('/edit/apply-variant', { artifactId: empty.artifact.id, variantId: 'fast' }, 400)).code, 'empty_edit_plan')

  const [nestedText, outsideText] = doc.tracks.find(t => t.kind === 'text').clips
  const main = doc.tracks.find(t => t.kind === 'video').clips[0]
  const sequenceId = 'scene'
  nestedText.sequenceId = sequenceId
  doc.sequences = [{ id: sequenceId, name: 'Escena' }]
  doc.markers = [{ id: 'start', label: 'Inicio', time: 0.5 }]
  doc.tracks.push({ id: 'inside', kind: 'video', clips: [
    { ...main, id: 'nested-media', sequenceId, start: 4, outPoint: 5 }
  ] })
  const original = await replace(api, doc)
  const rootPlan = await api('/edit/variants', plan)
  await chooseSequence(page, sequenceId)
  assert.equal((await api('/doc')).activeSequenceId, sequenceId)
  const paste = { op: 'pasteAttributes', sourceClipId: nestedText.id, clipIds: [outsideText.id], groups: ['style'] }
  assert.equal((await api('/command/preview', paste, 400)).details.field, 'pasteAttributes.clipIds[0]')
  assert.equal((await api('/macros/apply', { ...makeHighlights, expectedSequenceId: null }, 409)).code, 'revision_conflict')
  assert.equal((await api('/macros/apply', { name: 'reframeVertical' }, 409)).code, 'sequence_scope')
  const apply = { artifactId: rootPlan.artifact.id, variantId: 'balanced', includeHook: false }
  assert.equal((await api('/edit/apply-variant', apply, 409)).code, 'revision_conflict')
  const scoped = await api('/edit/variants', { ...plan, expectedSequenceId: sequenceId })
  assert.equal(scoped.activeSequenceId, sequenceId)
  assert.equal(scoped.plan.sequenceId, sequenceId)
  apply.artifactId = scoped.artifact.id
  assert.equal((await api('/edit/apply-variant', { ...apply, reframe: true }, 409)).code, 'sequence_scope')
  const hook = { name: 'createHook', input: { range } }
  for (const [route, body] of [['/macros/apply', hook], ['/macros/apply', makeHighlights], ['/edit/apply-variant', apply]]) {
    for (const dryRun of [true, false]) {
      const result = await api(route, { ...body, dryRun, expectedSequenceId: sequenceId })
      assert.equal(result.activeSequenceId, sequenceId)
      if (body !== hook) {
        assert.equal(result.duration, 8)
        assert.ok(result.sequenceDuration > 0 && result.sequenceDuration < result.duration)
        if (!dryRun) assert.equal((await api('/doc')).sequenceDuration, result.sequenceDuration)
      }
      assert.deepEqual(result.doc.canvas, doc.canvas)
      assert.deepEqual(result.doc.markers, doc.markers)
      assert.deepEqual(clips(result).filter(c => !c.sequenceId), clips(original).filter(c => !c.sequenceId))
      assert.notDeepEqual(clips(result).filter(c => c.sequenceId), clips(original).filter(c => c.sequenceId))
      assert.equal((await api('/doc')).activeSequenceId, sequenceId)
      if (!dryRun) await command(api, { op: 'undo' })
      assert.equal((await api('/doc')).revision, original.revision)
    }
  }
  await chooseSequence(page, '')
  assert.equal((await api('/edit/apply-variant', apply, 409)).code, 'revision_conflict')
  return { noMediaLoss: true, hook: true, highlights: true, variants: true, scopeChecked: true }
}

async function nestedTextChecks({ api, page }) {
  await replace(api)
  const { doc } = await command(api,
    { op: 'addText', source: 'transcription', text: 'Principal', at: 0 },
    { op: 'addText', source: 'subtitle', text: 'Dentro', at: 2 })
  doc.sequences = [{ id: 'section', name: 'Sección' }]
  const [outside, inside] = doc.tracks.find(track => track.kind === 'text').clips
  inside.sequenceId = 'section'
  const original = await replace(api, doc)
  await chooseSequence(page, 'section')
  await open(page, 'textos')
  const sections = page.getByRole('tablist', { name: 'Secciones de Textos' })
  await sections.getByRole('tab', { name: 'Lista' }).click()
  const list = page.getByRole('list', { name: 'Textos de la secuencia' })
  assert.equal(await list.getByRole('listitem').count(), 1)
  await list.getByText('Dentro').waitFor()
  await page.getByRole('button', { name: /^Edición en lote/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Edición de textos en lote' })
  await dialog.getByRole('status').filter({ hasText: '1 visible · 0 seleccionados' }).waitFor()
  await page.keyboard.press('Escape')
  await sections.getByRole('tab', { name: 'Subtítulos' }).click()
  await button(page, 'Aplicar a todos los subtítulos').click()
  const state = await api('/doc')
  assert.equal(state.activeSequenceId, 'section')
  assert.deepEqual(clips(state).find(c => c.id === outside.id), outside)
  assert.equal(clips(state).find(c => c.id === inside.id).style.fontFamily, 'Montserrat')
  assert.equal((await api('/subtitles')).count, 1)
  assert.equal((await command(api, { op: 'undo' })).revision, original.revision)
  return { nestedList: true, mainSequenceUnchanged: true, undo: true }
}

async function clipboardChecks({ api, page, profile }) {
  const shortcut = async key => {
    await page.locator('#timeline').focus()
    await page.keyboard.press(key)
  }
  await replace(api)
  const video = await command(api, { op: 'addColor', at: 0, duration: 3, color: '#721532' })
  await command(api, { op: 'select', clipId: video.commandResults[0].clipId })
  await shortcut('Control+c')
  await replace(api, { ...template, id: 'different-assets' })
  await shortcut('Control+v')
  assert.equal(clips(await api('/doc')).length, 0)
  await api('/save-project', { path: path.join(profile, 'other-project.json') })

  await replace(api)
  const before = await command(api,
    { op: 'addText', template: 'chapter', text: 'Capítulo 1', at: 0 },
    { op: 'addText', source: 'subtitle', text: 'Entrevista', at: 3, duration: 1, animIn: 'pop' })
  const [sourceClipId, target] = before.commandResults.map(result => result.clipId)
  const paste = { op: 'pasteAttributes', sourceClipId, clipIds: [target], groups: ['style'] }
  assert.deepEqual((await api('/command/preview', paste)).commandResults[0].updatedClipIds, [target])
  assert.equal((await api('/doc')).revision, before.revision)
  await command(api, { op: 'select', clipId: sourceClipId })
  await shortcut('Control+c')
  await command(api, { op: 'select', clipId: target })
  await shortcut('Control+Alt+v')
  const dialog = page.getByRole('dialog', { name: 'Pegar atributos' })
  await dialog.getByRole('checkbox', { name: 'Animación' }).uncheck()
  await checkAccessibility(page, dialog)
  await button(dialog, 'Aplicar a 1 clip').click()
  await dialog.waitFor({ state: 'hidden' })
  const result = clips(await api('/doc'))
  assert.equal(result.length, 2)
  const edited = result.find(clip => clip.id === target)
  assert.deepEqual(edited.style, result.find(clip => clip.id === sourceClipId).style)
  assert.deepEqual([edited.text, edited.start, edited.end, edited.animIn, edited.origin.touchedByUser],
    ['Entrevista', 3, 4, 'pop', true])
  assert.equal((await command(api, { op: 'undo' })).revision, before.revision)
  return { noOrphanMedia: true, attributesPreview: true, styleOnly: true, undo: true }
}

async function palette(page, query, label) {
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: 'Buscar acción, clip o texto' })
  await dialog.getByRole('combobox').fill(query)
  await dialog.getByRole('option', { name: label, selected: true }).waitFor()
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'detached' })
}

async function subtitleChecks({ page, api, app, profile }) {
  await replace(api)
  await command(api, { op: 'addColor', color: '#305C77', duration: 5 }, { op: 'setPlayhead', t: 1 })
  await open(page, 'textos')
  const sections = page.getByRole('tablist', { name: 'Secciones de Textos' })
  await sections.getByRole('tab', { name: 'Títulos', exact: true }).click()
  await button(page, 'Añadir Nombre y cargo').click()
  const title = await api('/doc')
  const clip = clips(title).find(c => c.id === title.selectedClipId)
  assert.equal(clip.start, 1)
  assert.equal(clip.animIn, 'slide-up')
  assert.equal(clip.source, 'manual')
  assert.equal(clip.origin.by, 'user')
  await checkAccessibility(page, page.getByRole('tabpanel', { name: 'Títulos', exact: true }))
  await palette(page, 'subtitulos automaticos', /^Subtítulos automáticos/)
  const sub = page.getByRole('tabpanel', { name: 'Subtítulos', exact: true })
  await sub.waitFor()
  await checkAccessibility(page, sub)
  const trigger = button(sub, 'Importar subtítulos')
  await trigger.click()
  const importer = page.getByRole('dialog', { name: 'Importar subtítulos' })
  const file = importer.locator('input[type=file]')
  const upload = content => file.setInputFiles({ name: 'diálogo.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(content) })
  await upload('1\n00:00:01,000 --> 00:00:00,500\nBad')
  await importer.getByRole('alert').filter({ hasText: 'Línea 2' }).waitFor()
  assert.equal(await button(importer, 'Añadir pista').isDisabled(), true)
  await upload(SRT)
  await importer.getByRole('combobox', { name: /Contar los tiempos/ }).selectOption('playhead')
  await importer.getByText(/Primera frase · 1.125 s/).waitFor()
  await checkAccessibility(page, importer)
  await button(importer, 'Añadir pista').click()
  await importer.waitFor({ state: 'detached' })
  const imported = await api('/doc')
  const cues = clips(imported).filter(c => c.source === 'subtitle')
  assert.deepEqual(cues.map(c => [c.text, c.start, c.end, c.origin.by]),
    [['España 🎬\nPan & café · 1 < 2, 3 > 2', 1.125, 1.72, 'user'], ['Adiós', 1.8, 2.2, 'user']])
  assert.equal(imported.selectedClipId, cues[0].id)
  assert.equal((await command(api, { op: 'undo' })).revision, title.revision)
  assert.equal((await command(api, { op: 'redo' })).revision, imported.revision)
  await sections.getByRole('tab', { name: 'Lista' }).click()
  await page.getByRole('group', { name: 'Filtrar textos' }).getByRole('button', { name: /^Subtítulos/ }).click()
  const list = page.getByRole('list', { name: 'Textos del proyecto' })
  assert.equal(await list.getByRole('listitem').count(), 2)

  const target = path.join(profile, 'captions.vtt')
  await app.evaluate(({ dialog }, filePath) => {
    globalThis.originalSubtitleDialog = dialog.showSaveDialog
    let canceled = true
    dialog.showSaveDialog = async () => {
      if (canceled) { canceled = false; return { canceled: true } }
      return { canceled: false, filePath }
    }
  }, target)
  try {
    await palette(page, 'exportar vtt', /^Exportar subtítulos/)
    const exporter = page.getByRole('dialog', { name: 'Exportar subtítulos' })
    await button(exporter, 'WebVTT').click()
    await exporter.getByText('2 subtítulos para exportar.').waitFor()
    await exporter.getByRole('checkbox').check()
    await exporter.getByText('3 subtítulos para exportar.').waitFor()
    await exporter.getByRole('checkbox').uncheck()
    await checkAccessibility(page, exporter)
    const save = button(exporter, 'Guardar VTT…')
    await save.click()
    await page.waitForFunction(() => document.querySelector('[role=dialog] button[aria-disabled=true]') === null)
    assert.equal(await exporter.isVisible(), true)
    await assert.rejects(fs.access(target), { code: 'ENOENT' })
    await save.click()
    await exporter.waitFor({ state: 'detached' })
    const content = await fs.readFile(target, 'utf8')
    assert.equal(content, (await api('/subtitles?format=vtt')).content)
    assert.ok(content.startsWith('WEBVTT\n\n00:00:01.125 --> 00:00:01.720\nEspaña 🎬'))
    assert.ok(!content.includes(clip.text))
    assert.equal((await api('/doc')).revision, imported.revision)
  } finally {
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = globalThis.originalSubtitleDialog
      delete globalThis.originalSubtitleDialog
    })
  }
  await palette(page, 'importar srt', /^Importar subtítulos/)
  await importer.waitFor()
  await upload(SRT)
  await importer.getByText(/Primera frase/).waitFor()
  const concurrent = await command(api, { op: 'setProjectName', name: 'Cambio concurrente' })
  await button(importer, 'Añadir pista').click()
  await importer.getByRole('alert').filter({ hasText: /Cambió el montaje/ }).waitFor()
  await page.keyboard.press('Escape')
  await importer.waitFor({ state: 'detached' })
  assert.equal((await api('/doc')).revision, concurrent.revision)
  return { imported: cues.length, saveCanceled: true, webvtt: true, undo: true, concurrentEditProtected: true }
}

// Another smoke may have set a Playwright viewport. In that case resizing
// BrowserWindow alone leaves the renderer at the emulated size.
async function resizeEditor(page, app, width, height) {
  if (page.viewportSize()) await page.setViewportSize({ width, height })
  else await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height])
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
}

async function effectsAndRail({ page, api, app }) {
  await open(page, 'efectos')
  const search = page.getByRole('searchbox', { name: 'Buscar efectos y preajustes' })
  for (const [query, name] of [
    ['vineta', 'Añadir Viñeta'], ['oscilacion', 'Añadir Oscilación'], ['camara', 'Añadir Sacudida'],
    ['desenfocar zona', 'Desenfocar zona'], ['pixelar zona', 'Pixelar zona'], ['negativo', 'Añadir Negativo']
  ]) {
    await search.fill(query)
    const matches = page.getByRole('button', { name: /^Añadir .* durante |^Desenfocar zona$|^Pixelar zona$/ })
    assert.equal(await matches.count(), 1, query)
    assert.ok((await matches.getAttribute('aria-label') ?? await matches.innerText()).startsWith(name), query)
    assert.ok(await matches.getAttribute('aria-describedby'))
  }
  await checkAccessibility(page, page.getByRole('tabpanel', { name: 'Efectos', exact: true }))
  await palette(page, 'efecto antiguo', /^Añadir Sepia/)
  for (let i = 0; i < 50 && !clips(await api('/doc')).some(c => c.effect?.type === 'sepia'); i++) await delay(20)
  const fx = clips(await api('/doc')).find(c => c.effect?.type === 'sepia')
  assert.ok(fx)
  assert.equal(fx.end - fx.start, 1)
  await resizeEditor(page, app, 1024, 640)
  const divider = page.getByRole('separator', { name: 'Altura de la línea de tiempo' })
  await divider.press('End')
  assert.equal(await divider.getAttribute('aria-valuenow'), '65')
  await page.waitForFunction(() => document.querySelector('[aria-label="Riel de paneles"]')?.dataset.density === 'tight')
  const rail = page.getByRole('tablist', { name: 'Riel de paneles' })
  await rail.getByRole('tab', { selected: true }).focus()
  await page.keyboard.press('Home')
  for (let i = 0; i < 6; i++) {
    if (i) await page.keyboard.press('ArrowDown')
    const tab = rail.getByRole('tab').nth(i)
    assert.equal(await tab.getAttribute('aria-selected'), 'true')
    assert.ok(await tab.evaluate(el => {
      const bounds = el.getBoundingClientRect()
      const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      return document.activeElement === el && el.contains(hit) && bounds.bottom <= el.parentElement.getBoundingClientRect().bottom
    }))
  }
  return { effectSearches: 6, tabsReached: 6, viewport: [1024, 640], timelinePercent: Number(await divider.getAttribute('aria-valuenow')) }
}

// Compare actual canvas pixels with decoded H.264. The still avoids video
// decoder seek latency, and no UI artwork or text is sampled.
async function colorChecks({ page, api, profile }) {
  await replace(api)
  const types = ['grayscale', 'sepia', 'invert', 'flash']
  await command(api, { op: 'addColor', color: '#28506E', at: 0, duration: 4 },
    ...types.map((type, index) => ({
      op: 'addEffect', type, at: index, duration: 1,
      ...(type === 'sepia' ? { intensityKeyframes: [{ t: 0, value: 0 }, { t: 0.8, value: 1 }] } : {})
    })))
  const file = path.join(profile, 'audit-color.mp4')
  await api('/export', { path: file, settings: { encoder: 'software', preset: 'ultrafast', crf: 10, fps: 30 } })
  const ffmpeg = require('ffmpeg-static')
  const data = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-vf', 'crop=2:2:30:50', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
  assert.equal(data.length, 120 * 12)
  const frames = [0, 29, 30, 42, 54, 59, 60, 89, 90, 94, 99, 105, 119]
  let maxDifference = 0
  for (const n of frames) {
    await command(api, { op: 'setPlayhead', t: n / 30 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const live = await page.getByLabel('Imagen del programa', { exact: true }).evaluate(el =>
      [...el.getContext('2d').getImageData(30, 50, 1, 1).data].slice(0, 3))
    const exported = [...data.subarray(n * 12, n * 12 + 3)]
    const difference = Math.max(...live.map((v, index) => Math.abs(v - exported[index])))
    assert.ok(difference <= 6, JSON.stringify({ n, live, exported }))
    maxDifference = Math.max(maxDifference, difference)
  }
  return { types, framesCompared: frames.length, totalFrames: data.length / 12, maxDifference }
}

async function editing(context) {
  const { app, page, api } = context
  const viewport = page.viewportSize()
  const prior = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const previous = { zoom: win.webContents.getZoomFactor(), size: win.getContentSize() }
    win.webContents.setZoomFactor(1)
    return previous
  })
  try {
    await resizeEditor(page, app, 1366, 768)
    await page.locator('#timeline').waitFor()
    const agent = await apiChecks(api)
    const plans = await planChecks(context)
    const sequencePlans = await sequencePlanChecks(context)
    const clipboard = await clipboardChecks(context)
    const captions = await subtitleChecks(context)
    const textScope = await nestedTextChecks(context)
    const colors = await colorChecks(context)
    const controls = await effectsAndRail(context)
    return { agent, plans, sequencePlans, clipboard, captions, textScope, colors, controls }
  } finally {
    if (viewport) await page.setViewportSize(viewport)
    await app.evaluate(({ BrowserWindow }, previous) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(...previous.size)
      win.webContents.setZoomFactor(previous.zoom)
    }, prior)
  }
}
module.exports = { editing }
