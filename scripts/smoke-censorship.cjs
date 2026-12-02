// Regional censorship smoke: synthetic media and a private Electron profile.
const { _electron } = require('playwright')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { withSmokeProfile, smokePort } = require('./smoke-profile.cjs')

// Censorship edited on the viewer: drag the zone, drag a handle, draw a new zone,
// keyboard nudges. Each gesture is one undo step (Ctrl+Z restores the region).
async function viewerZone(page, api, maskId, profile) {
  const region = async () => (await api('/doc')).doc.tracks.flatMap(t => t.clips).find(c => c.id === maskId).effect.region
  const near = (actual, expected, label) => {
    for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(actual[key] - expected[key]) < 0.012, `${label}.${key}: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`)
  }
  const zone = page.getByRole('group', { name: /^Zona de censura:/ })
  const original = await region()
  assert.equal(await zone.getAttribute('aria-label'), 'Zona de censura: izquierda 25 %, arriba 25 %, ancho 50 %, alto 50 %')
  const canvas = await page.getByLabel('Imagen del programa', { exact: true }).boundingBox()
  const viewer = page.getByRole('group', { name: 'Edición en el visor' })
  await viewer.evaluate(el => el.addEventListener('pointerdown', event => { el.smokePointer = event.pointerId }))
  const press = async (x, y) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
  }
  const move = (x, y) => page.mouse.move(x, y)
  const release = async (x, y) => {
    await viewer.evaluate((el, [clientX, clientY]) => el.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, pointerId: el.smokePointer, pointerType: 'mouse', clientX, clientY
    })), [x, y])
    await page.mouse.up()
  }
  const drag = async (fromX, fromY, toX, toY) => {
    await press(fromX, fromY)
    await move((fromX + toX) / 2, (fromY + toY) / 2)
    // Give Chromium the final point only with the release (no pointermove).
    await release(toX, toY)
  }
  const undoOnce = async () => {
    await page.keyboard.press('Control+z')
    assert.deepEqual(await region(), original, 'One Ctrl+Z restores the whole gesture')
    // Undo clears the selection (store rule); select the censorship again.
    await api('/command', { commands: [{ op: 'select', clipId: maskId }] })
  }
  // Move: drag inside the zone by 10 % of the canvas width and height.
  let box = await zone.boundingBox()
  await drag(box.x + box.width / 2, box.y + box.height / 2, box.x + box.width / 2 + canvas.width * 0.1, box.y + box.height / 2 + canvas.height * 0.1)
  near(await region(), { ...original, x: 0.35, y: 0.35 }, 'move')
  await undoOnce()
  // Resize: the bottom-right handle, outwards past the canvas edge (clamped).
  box = await zone.boundingBox()
  await drag(box.x + box.width - 1, box.y + box.height - 1, canvas.x + canvas.width + 40, box.y + box.height - 1 - canvas.height * 0.1)
  near(await region(), { ...original, width: 0.75, height: 0.4 }, 'resize')
  await undoOnce()
  // Draw a new zone from Properties ▸ Zona.
  const drawButton = page.getByRole('button', { name: 'Dibujar zona en el visor', exact: true })
  await drawButton.click()
  assert.equal(await drawButton.getAttribute('aria-pressed'), 'true')
  const archivo = page.getByRole('button', { name: 'Archivo', exact: true })
  await archivo.click()
  const menu = page.getByRole('menu', { name: 'Archivo' })
  await menu.waitFor()
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await drawButton.getAttribute('aria-pressed'), 'true', 'The top menu owns the first Esc')
  await drawButton.focus()
  await page.keyboard.press('Escape')
  assert.equal(await drawButton.getAttribute('aria-pressed'), 'false')

  // Move a drawing while the button is held, then cancel and keep moving.
  const beforeCancel = await api('/doc')
  const history = page.getByRole('button', { name: 'Rehacer', exact: true })
  const redoAvailable = await history.isEnabled()
  await drawButton.click()
  await press(canvas.x + canvas.width * 0.15, canvas.y + canvas.height * 0.45)
  await move(canvas.x + canvas.width * 0.35, canvas.y + canvas.height * 0.65)
  assert.notDeepEqual(await region(), original)
  await page.keyboard.press('Escape')
  assert.equal(await viewer.evaluate(el => el.hasPointerCapture(el.smokePointer)), false)
  await move(canvas.x + canvas.width * 0.55, canvas.y + canvas.height * 0.7)
  await release(canvas.x + canvas.width * 0.6, canvas.y + canvas.height * 0.75)
  assert.deepEqual(await region(), original)
  assert.equal((await api('/doc')).revision, beforeCancel.revision)
  assert.equal(await history.isEnabled(), redoAvailable, 'Esc preserves redo history')
  await api('/command', { op: 'select', clipId: maskId })

  box = await zone.boundingBox()
  await press(box.x + box.width / 2, box.y + box.height / 2)
  await move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 12)
  assert.notDeepEqual(await region(), original)
  await viewer.evaluate(el => el.dispatchEvent(new PointerEvent('pointercancel', {
    bubbles: true, pointerId: el.smokePointer, clientX: 0, clientY: 0
  })))
  await release(box.x + box.width / 2 + 20, box.y + box.height / 2 + 12)
  assert.deepEqual(await region(), original, 'A canceled move restores the rectangle and ignores cancellation coordinates')

  await drawButton.click()
  await drag(canvas.x + canvas.width * 0.4, canvas.y + canvas.height * 0.3, canvas.x + canvas.width * 0.1, canvas.y + canvas.height * 0.1)
  near(await region(), { mode: original.mode, x: 0.1, y: 0.1, width: 0.3, height: 0.2 }, 'draw')
  assert.equal(await drawButton.getAttribute('aria-pressed'), 'false')
  const completed = await region()
  await page.keyboard.press('Escape')
  assert.deepEqual(await region(), completed, 'Esc after drawing leaves the completed rectangle')
  const finalVideo = path.join(profile, 'pointerup-zone.mp4')
  await api('/export', { path: finalVideo, settings: { encoder: 'software', crf: 18, fps: 12 } })
  const decode = (file) => execFileSync(require('ffmpeg-static'), [
    '-v', 'error', '-ss', '0.6', '-i', file, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'
  ], { windowsHide: true })
  const beforeRender = decode(path.join(profile, 'demo-pixelate.mp4'))
  const afterRender = decode(finalVideo)
  const difference = (left, top, size) => {
    let delta = 0
    for (let y = top; y < top + size; y++) {
      for (let x = left; x < left + size; x++) delta += Math.abs(afterRender[y * 320 + x] - beforeRender[y * 320 + x])
    }
    return delta / (size * size)
  }
  assert.ok(difference(40, 32, 20) > 40, 'The export censors pixels reached only at the final pointerup')
  assert.ok(difference(4, 172, 20) < 3, 'The export leaves pixels outside both masks unchanged')
  await undoOnce()
  // Keyboard on the focused zone: arrows move 1 %, Alt+arrows resize; the
  // playhead keeps its place.
  await zone.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Alt+ArrowDown')
  assert.deepEqual(await region(), { ...original, x: 0.26, height: 0.51 })
  assert.equal((await api('/doc')).playhead, 0.5)
  await page.keyboard.press('Control+z')
  assert.deepEqual(await region(), original)
  await api('/command', { commands: [{ op: 'select', clipId: maskId }] })
  await page.evaluate(await require('node:fs/promises').readFile(require.resolve('axe-core/axe.min.js'), 'utf8'))
  const axe = await page.evaluate(async () => (await axe.run(document.querySelector('#preview'))).violations.map(v => ({ id: v.id, count: v.nodes.length })))
  assert.deepEqual(axe, [])
  return { move: true, resize: true, draw: true, finalPointOnRelease: true, pointerCancel: true, escape: true, keyboard: true, undoSteps: 1, axe }
}

async function smoke(profile) {
  const port = await smokePort()
  const env = { ...process.env, VIDEO_EDITOR_SMOKE_PROFILE: profile, VIDEO_EDITOR_AGENT_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_RENDERER_URL
  const source = path.join(profile, 'checker.png')
  execFileSync(require('ffmpeg-static'), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', "nullsrc=s=320x240,geq=lum='if(mod(floor(X/4)+floor(Y/4),2),235,16)':cb=128:cr=128", '-frames:v', '1', '-threads', '1', source])
  const executable = process.env.VIDEO_EDITOR_SMOKE_EXECUTABLE
  let app
  const launch = async () => {
    app = await _electron.launch({
      executablePath: executable || require('electron'),
      args: executable ? [`--user-data-dir=${profile}`] : [path.join(__dirname, 'smoke-launch.cjs')], env
    })
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile, 'Only test the isolated profile')
    return app
  }
  const errors = []
  const api = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const json = await response.json(); assert.ok(response.ok, JSON.stringify(json)); return json
  }
  const command = commands => api('/command', { commands })
  const result = { profile, executable: executable || 'development Electron', modes: {} }
  try {
    await launch()
    let page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('#timeline').waitFor()
    await api('/import', { path: source, at: 0 })
    let doc = (await api('/doc')).doc
    doc.canvas = { width: 320, height: 240, fps: 12 }
    await api('/command', { commands: [{ op: 'setDoc', doc }], force: true })
    await command([{ op: 'setPlayhead', t: 0.25 }])
    await page.waitForFunction(() => {
      const c = document.querySelector('canvas'); if (!c || c.width !== 320) return false
      const data = c.getContext('2d').getImageData(0, 0, 320, 240).data
      return data.some((v, i) => i % 4 !== 3 && v > 200)
    })
    await page.locator('canvas').first().evaluate(c => { window.__censorBaseline = c.getContext('2d').getImageData(0, 0, c.width, c.height).data })
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('editor:panel', { detail: 'efectos' })))
    await page.getByRole('button', { name: 'Desenfocar zona', exact: true }).click()
    await page.getByLabel('Izquierda (%)', { exact: true }).fill('25')
    await page.getByLabel('Arriba (%)', { exact: true }).fill('25')
    await page.getByLabel('Ancho (%)', { exact: true }).fill('50')
    await page.getByLabel('Alto (%)', { exact: true }).fill('50')
    await page.getByLabel('Inicio de censura (s)', { exact: true }).fill('0.5')
    await page.getByLabel('Duración de censura (s)', { exact: true }).fill('2')
    const maskId = (await api('/doc')).selectedClipId
    await command([{ op: 'undo' }])
    await command([{ op: 'select', clipId: maskId }])
    assert.equal(await page.getByLabel('Duración de censura (s)', { exact: true }).inputValue(), '1')
    const stats = async () => page.locator('canvas').first().evaluate(c => {
      const actual = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      const baseline = window.__censorBaseline
      const diff = (left, top, width, height) => {
        let sum = 0
        for (let y = top; y < top + height; y++) for (let x = left; x < left + width; x++) for (let channel = 0; channel < 3; channel++) {
          const index = (y * c.width + x) * 4 + channel
          sum += Math.abs(actual[index] - baseline[index])
        }
        return sum / (width * height * 3)
      }
      return { inside: diff(88, 68, 144, 104), outside: diff(4, 4, 60, 232) }
    })
    for (const mode of ['blur', 'pixelate']) {
      await page.getByLabel('Modo de censura', { exact: true }).selectOption(mode)
      await command([{ op: 'setPlayhead', t: 0.5 }])
      await page.waitForFunction(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
      const active = await stats()
      assert.ok(active.inside > 40, JSON.stringify(active))
      assert.equal(active.outside, 0)
      await page.screenshot({ path: path.join(profile, `preview-${mode}.png`) })
      await api('/export', { path: path.join(profile, `demo-${mode}.mp4`), settings: { encoder: 'software', crf: 18, fps: 12 } })
      await command([{ op: 'setPlayhead', t: 1.5 }])
      await page.waitForFunction(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))))
      assert.equal((await stats()).inside, 0)
      await command([{ op: 'setPlayhead', t: 0.25 }])
      await page.waitForFunction(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))))
      assert.equal((await stats()).inside, 0)
      result.modes[mode] = active
    }
    // Viewer: outside its range the zone is not editable and the viewer offers the jump.
    assert.equal(await page.getByRole('group', { name: /^Zona de censura:/ }).count(), 0)
    await page.getByRole('button', { name: 'Ir al inicio de la censura', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Ver inicio de censura', exact: true }).click()
    assert.equal((await api('/doc')).playhead, 0.5)
    result.viewer = await viewerZone(page, api, maskId, profile)
    await api('/save-project', { path: path.join(profile, 'censorship.project.json') })
    const persisted = await fs.readFile(path.join(profile, 'censorship.project.json'), 'utf8')
    assert.ok(persisted.includes('pixelate'))
    await page.evaluate(await fs.readFile(require.resolve('axe-core/axe.min.js'), 'utf8'))
    result.accessibility = await page.evaluate(async () => (await axe.run(document.querySelector('fieldset:has(select)'))).violations.map(v => ({ id: v.id, count: v.nodes.length })))
    assert.deepEqual(result.accessibility, [])
    // Establish exactly which revision was durable before testing immediate quit.
    const expectedDoc = JSON.parse(persisted)
    const autosavePath = path.join(profile, 'autosave.json')
    for (let attempt = 0; attempt < 100; attempt++) {
      const written = await fs.readFile(autosavePath, 'utf8').then(JSON.parse).catch(() => null)
      if (JSON.stringify(written?.doc) === JSON.stringify(expectedDoc)) break
      await page.waitForTimeout(100)
    }
    assert.deepEqual(JSON.parse(await fs.readFile(autosavePath, 'utf8')).doc, expectedDoc)
    // Quit with an edit still inside the one-second autosave debounce.
    const finalName = 'Censura antes de salir'
    await command([{ op: 'setProjectName', name: finalName }])
    const closed = app.waitForEvent('close')
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()) })
    await closed
    app = undefined
    assert.equal(JSON.parse(await fs.readFile(autosavePath, 'utf8')).doc.name, finalName)
    await launch()
    page = await app.firstWindow()
    await page.locator('#timeline').waitFor()
    let restored
    for (let attempt = 0; attempt < 50; attempt++) {
      restored = (await api('/doc')).doc.tracks.find(t => t.kind === 'effect')?.clips[0]
      if (restored) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.ok(restored, 'Autosaved censorship restored after restart')
    assert.equal((await api('/doc')).doc.name, finalName)
    assert.deepEqual(restored.effect.region, { mode: 'pixelate', x: 0.25, y: 0.25, width: 0.5, height: 0.5 })
    assert.equal(restored.start, 0.5); assert.equal(restored.end, 1.5)
    assert.deepEqual(errors, [])
    result.restartPersistence = true
    await fs.writeFile(path.join(profile, 'results.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result, null, 2))
  } finally { await app?.close() }
}
withSmokeProfile('video-editor-censorship-', smoke).catch(error => { console.error(error); process.exitCode = 1 })
