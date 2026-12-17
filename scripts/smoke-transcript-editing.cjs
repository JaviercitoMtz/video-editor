const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const button = (root, name) => root.getByRole('button', { name, exact: true })
const clips = (state, kind) => state.doc.tracks.find(t => t.kind === kind).clips

// Run inside smoke-electron's isolated profile. No speech model or personal media.
async function transcriptEditing({ app, page, api, profile }) {
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
  const media = path.join(profile, 'interview.mp4')
  execFileSync(require('ffmpeg-static'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=6:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-shortest', '-pix_fmt', 'yuv420p', media], { windowsHide: true })
  const doc = {
    schemaVersion: 3, id: 'transcript', name: 'Entrevista', canvas: { width: 320, height: 240, fps: 30 },
    assets: [], tracks: ['video', 'audio', 'text'].map(kind => ({ id: kind, kind, clips: [] }))
  }
  const replace = doc => api('/command', { op: 'setDoc', doc, force: true })
  await replace(doc)
  await api('/import', { path: media, at: 0 })
  const words = ['Hola', 'pues', 'bueno', 'adiós'].map((text, index) => ({ text, start: index, end: index + 1 }))
  await api('/command', { commands: [
    { op: 'addText', at: 1, duration: 4, text: 'Hola pues bueno adiós', speaker: 'Ana', source: 'transcription', words },
    { op: 'setPlayhead', t: 0.25 }
  ] })
  const before = await api('/doc')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('editor:panel', { detail: 'textos' })))
  await page.getByRole('tablist', { name: 'Secciones de Textos' }).getByRole('tab', { name: 'Subtítulos', exact: true }).click()
  const open = button(page, 'Editar por transcripción')
  const dialog = page.getByRole('dialog', { name: 'Editar por transcripción' })
  const cut = button(dialog, 'Cortar y cerrar hueco')
  const cancel = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await open.click()
  await button(dialog, 'pues').click()
  await page.keyboard.press('Shift+ArrowRight')
  assert.equal(await button(dialog, 'bueno').getAttribute('aria-pressed'), 'true')
  assert.equal((await api('/doc')).playhead, 3)
  await page.evaluate(() => {
    window.transcriptAudioTimes = []
    const prototype = HTMLMediaElement.prototype
    window.transcriptOriginalPlay = prototype.play
    prototype.play = function () {
      if (this.tagName === 'AUDIO') window.transcriptAudioTimes.push(this.currentTime)
      return window.transcriptOriginalPlay.call(this)
    }
  })
  try {
    await button(dialog, 'Escuchar empalme').click()
    await page.waitForFunction(() => window.transcriptAudioTimes.some(t => t < 2) &&
      window.transcriptAudioTimes.some(t => t >= 4 && t < 5.5), undefined, { timeout: 8000 })
    assert.equal((await api('/doc')).revision, before.revision)
    await cancel()
  } finally {
    await page.evaluate(() => {
      HTMLMediaElement.prototype.play = window.transcriptOriginalPlay
      delete window.transcriptOriginalPlay
      delete window.transcriptAudioTimes
    })
  }
  const restored = await api('/doc')
  assert.equal(restored.playhead, before.playhead)
  assert.equal(restored.selectedClipId, before.selectedClipId)
  assert.deepEqual(restored.doc, before.doc)

  await open.click()
  const search = dialog.getByRole('searchbox', { name: 'Buscar en la transcripción' })
  await search.fill('pues bueno')
  await search.press('Enter')
  await dialog.getByText('«pues bueno»', { exact: true }).waitFor()
  if (!await page.evaluate(() => Boolean(window.axe))) await page.evaluate(require('axe-core').source)
  const violations = await dialog.evaluate(async el => {
    const result = await window.axe.run(el, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })
    return result.violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])])
  })
  assert.deepEqual(violations, [])
  await cut.click()
  await dialog.getByText(/Corte aplicado/).waitFor()
  const after = await api('/doc')
  assert.equal(after.duration, 4)
  assert.deepEqual(clips(after, 'text').map(c => c.text), ['Hola', 'adiós'])
  assert.deepEqual(clips(after, 'text').map(c => c.words[0].start), [0, 0])
  assert.ok(clips(after, 'text').every(c => c.origin?.touchedByUser))
  for (const kind of ['video', 'audio']) {
    assert.deepEqual(clips(after, kind).map(c => [c.start, c.inPoint, c.outPoint]), [[0, 0, 2], [2, 4, 6]])
  }
  assert.deepEqual(clips(after, 'video').map(c => c.linkId), clips(after, 'audio').map(c => c.linkId))
  await cancel()
  await api('/command', { op: 'undo' })
  assert.deepEqual((await api('/doc')).doc, before.doc)

  await open.click()
  await button(dialog, 'pues').click()
  await api('/command', { op: 'setProjectName', name: 'Nueva revisión' })
  await dialog.getByText(/Cambió el proyecto/).waitFor()
  assert.ok(await cut.isDisabled())
  await cancel()
  const locked = structuredClone(before.doc)
  locked.tracks.find(t => t.kind === 'audio').locked = true
  await replace(locked)
  await open.click()
  await button(dialog, 'pues').click()
  await dialog.getByRole('alert').filter({ hasText: 'bloqueada' }).waitFor()
  assert.ok(await cut.isDisabled())
  await cancel()
  return { cut: [2, 4], duration: after.duration, previewAudio: true, restored: true, undo: true, stale: true, locked: true }
}

module.exports = { transcriptEditing }
