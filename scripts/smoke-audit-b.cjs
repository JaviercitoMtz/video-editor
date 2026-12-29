const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const net = require('node:net')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron } = require('playwright')

const style = { fontFamily: 'Roboto', fontSize: 160, color: '#ffffff', x: 0.5, y: 0.5, italic: false, align: 'center' }
const video = (id, assetId, extra) => ({ id, assetId, start: 0, inPoint: 0, outPoint: 2, ...extra })
const text = (id, value, extra) => ({ id, start: 0, end: 2, text: value, source: 'manual', style, ...extra })
const track = (id, kind, clips, extra) => ({ id, name: id, kind, clips, ...extra })
const canvas = page => page.getByLabel('Imagen del programa', { exact: true })
const viewer = page => page.getByRole('group', { name: 'Edición en el visor' })
const exactButton = (page, name) => page.getByRole('button', { name, exact: true })
const cmd = (api, ...commands) => api('/command', { commands })
const replace = (api, doc) => api('/command', { op: 'setDoc', doc, force: true })
const currentClip = async (api, id) => (await api('/doc')).doc.tracks.flatMap(t => t.clips).find(c => c.id === id)
const openFileMenu = async (page, name) => {
  await exactButton(page, 'Archivo').click()
  await page.getByRole('menuitem', { name }).click()
}

async function waitFor(check, message) {
  const until = Date.now() + 15000
  while (Date.now() < until) {
    if (await check()) return
    await delay(35)
  }
  assert.fail(message)
}

async function mountFrame(page, width, height) {
  await page.waitForFunction(([w, h]) => {
    const program = document.querySelector('canvas[aria-label="Imagen del programa"]')
    return program?.width === w && program.height === h
  }, [width, height])
  await viewer(page).waitFor({ state: 'visible' })
}

function coords(box, x, y) { return [box.x + box.width * x, box.y + box.height * y] }

async function viewerLayers({ page, api, profile, template }) {
  const photoPath = path.join(profile, 'audit-b-white.png')
  execFileSync(require('ffmpeg-static'), [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=640x360', '-frames:v', '1', '-threads', '1', photoPath
  ], { windowsHide: true })
  await replace(api, { ...template, assets: [], tracks: [] })
  const { asset } = await api('/import', { path: photoPath })
  const size = { width: 540, height: 960, fps: 30 }
  const sequenceId = 'nested'
  const camera = (angle, active) => ({ angle, active, groupId: 'angles', segmentId: 'one' })
  const crop = { x: 0.4, y: 0, width: 0.2, height: 1 }
  const frame = {
    ...template, canvas: size, assets: [asset], sequences: [{ id: sequenceId, name: 'Anidada' }],
    tracks: [
      track('Video', 'video', [video('active', asset.id, { sequenceId, crop, multicam: camera(1, true) })]),
      track('Ángulo', 'video', [video('inactive', asset.id, { sequenceId, multicam: camera(2, false) })]),
      track('Subtítulos', 'text', [text('inside', 'VISIBLE', { sequenceId })]),
      track('Títulos', 'text', [text('title', 'TÍTULO', { sequenceId })], { locked: true }),
      track('Oculta', 'text', [text('hidden', 'OCULTO', { sequenceId })], { hidden: true }),
      track('Principal', 'text', [text('outside', 'OTRA SECUENCIA')])
    ]
  }
  await replace(api, frame)
  await exactButton(page, 'Avanzado').click()
  await page.getByRole('combobox', { name: 'Secuencia que se ve' }).selectOption(sequenceId)
  await page.keyboard.press('Escape')
  await cmd(api, { op: 'setPlayhead', t: 0.5 })
  await mountFrame(page, size.width, size.height)
  await page.waitForFunction(() => {
    const program = document.querySelector('canvas[aria-label="Imagen del programa"]')
    return program?.getContext('2d').getImageData(program.width / 2, program.height / 2, 1, 1).data[0] > 200
  })
  const box = await canvas(page).boundingBox()
  const editor = page.getByRole('textbox', { name: 'Texto del subtítulo' })
  await page.mouse.dblclick(...coords(box, 0.5, 0.5))
  assert.equal((await api('/doc')).selectedClipId, 'title', 'The visible title is on top')
  assert.equal(await editor.count(), 0, 'The locked title prevents edits through it')
  await page.getByRole('complementary', { name: 'Propiedades' }).getByRole('tab', { name: 'Texto', exact: true }).click()
  assert.equal(await page.getByRole('textbox', { name: 'Texto', exact: true }).isDisabled(), true)
  await viewer(page).focus()
  await page.keyboard.press('Enter')
  assert.equal(await editor.count(), 0)
  await page.getByRole('button', { name: 'Desbloquear Títulos' }).click()
  await page.mouse.dblclick(...coords(box, 0.5, 0.5))
  assert.equal(await editor.inputValue(), 'TÍTULO')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Ocultar Títulos' }).click()
  await page.mouse.dblclick(...coords(box, 0.5, 0.5))
  assert.equal(await editor.inputValue(), 'VISIBLE')
  await editor.fill('EDITADO')
  await page.keyboard.press('Enter')
  assert.equal((await currentClip(api, 'inside')).text, 'EDITADO')
  assert.equal((await currentClip(api, 'outside')).text, 'OTRA SECUENCIA')
  await cmd(api, { op: 'select', clipId: 'outside' })
  await viewer(page).focus()
  await page.keyboard.press('Enter')
  assert.equal(await editor.count(), 0, 'Intro cannot open a text from another sequence')
  await page.mouse.click(...coords(box, 0.5, 0.8))
  assert.equal((await api('/doc')).selectedClipId, 'active')
  await page.mouse.click(...coords(box, 0.1, 0.8))
  assert.equal((await api('/doc')).selectedClipId, null, 'The black pillarbox is outside the cropped image')
  return frame
}

async function viewerTransforms({ page, api, template }) {
  const asset = { id: 'solid', type: 'color', color: '#ffffff', name: 'Blanco', duration: 0 }
  const size = { width: 640, height: 360, fps: 30 }
  const clip = video('transform', asset.id, { transform: { x: 0, y: 0, scale: 0.5, rotation: 0 } })
  await replace(api, { ...template, canvas: size, assets: [asset], tracks: [track('Video', 'video', [clip])] })
  await cmd(api, { op: 'select', clipId: clip.id })
  await mountFrame(page, size.width, size.height)
  const box = await canvas(page).boundingBox()
  const layer = viewer(page)
  await layer.evaluate(el => el.addEventListener('pointerdown', event => { el.smokePointer = event.pointerId }))
  const drag = async (x, y, endX, endY) => {
    await page.mouse.move(...coords(box, x, y))
    await page.mouse.down()
    await page.mouse.move(...coords(box, (x + endX) / 2, (y + endY) / 2))
    await layer.evaluate((el, [clientX, clientY]) => el.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, pointerId: el.smokePointer, pointerType: 'mouse', clientX, clientY
    })), coords(box, endX, endY))
    await page.mouse.up()
    const result = (await currentClip(api, clip.id)).transform
    await cmd(api, { op: 'undo' })
    await cmd(api, { op: 'select', clipId: clip.id })
    assert.deepEqual((await currentClip(api, clip.id)).transform, clip.transform)
    return result
  }
  const moved = await drag(0.5, 0.5, 0.6, 0.55)
  assert.ok(Math.abs(moved.x - 64) <= 2 && Math.abs(moved.y - 18) <= 2, JSON.stringify(moved))
  const scaled = await drag(0.75, 0.75, 0.875, 0.875)
  assert.ok(Math.abs(scaled.scale - 0.75) < 0.02, JSON.stringify(scaled))
  const rotateY = 0.25 - 24 / box.height
  const rotated = await drag(0.5, rotateY, 0.66, 0.5)
  assert.ok(Math.abs(rotated.rotation - 90) <= 2, JSON.stringify(rotated))
}

async function planDialogs(app, plan) {
  await app.evaluate(({ dialog }, next) => {
    if (!globalThis.auditBOriginalDialogs) {
      globalThis.auditBOriginalDialogs = [dialog.showOpenDialog, dialog.showSaveDialog, dialog.showMessageBox]
      globalThis.auditBCalls = []
    }
    dialog.showOpenDialog = async (...args) => {
      globalThis.auditBCalls.push(args.at(-1).title)
      return next.open ? { canceled: false, filePaths: [next.open] } : { canceled: true, filePaths: [] }
    }
    dialog.showSaveDialog = async (...args) => {
      globalThis.auditBCalls.push(args.at(-1).title)
      return next.save ? { canceled: false, filePath: next.save } : { canceled: true }
    }
    dialog.showMessageBox = async (...args) => {
      globalThis.auditBCalls.push(args.at(-1).message)
      return { response: next.unsaved ?? 1 }
    }
  }, plan)
}

async function restoreDialogs(app) {
  await app.evaluate(({ dialog }) => {
    const originals = globalThis.auditBOriginalDialogs
    if (!originals) return
    dialog.showOpenDialog = originals[0]
    dialog.showSaveDialog = originals[1]
    dialog.showMessageBox = originals[2]
    delete globalThis.auditBOriginalDialogs
    delete globalThis.auditBCalls
  })
}

async function saveDrafts({ app, page, api, profile, template, frame }) {
  const project = path.join(profile, 'audit-b-save.json')
  const saveAs = path.join(profile, 'audit-b-save-as.json')
  const tracks = [track('Video', 'video', [video('photo', frame.assets[0].id)]), track('Texto', 'text', [text('caption', 'VISIBLE')])]
  await replace(api, { ...template, canvas: frame.canvas, assets: frame.assets, tracks })
  await api('/save-project', { path: project })
  await cmd(api, { op: 'setPlayhead', t: 0.5 })
  await mountFrame(page, frame.canvas.width, frame.canvas.height)
  const editor = page.getByRole('textbox', { name: 'Texto del subtítulo' })
  const box = await canvas(page).boundingBox()
  const read = async file => JSON.parse(await fs.readFile(file, 'utf8'))
  await page.mouse.dblclick(...coords(box, 0.5, 0.5))
  await editor.fill('TEXTO GUARDADO')
  await page.keyboard.press('Control+s')
  await editor.waitFor({ state: 'detached' })
  await waitFor(async () => (await read(project)).tracks[1].clips[0].text === 'TEXTO GUARDADO', 'Ctrl+S must save the viewer draft')
  await page.getByRole('status').getByText('Guardado', { exact: true }).waitFor()
  await api('/load-project', { path: project })
  assert.equal((await currentClip(api, 'caption')).text, 'TEXTO GUARDADO')

  await cmd(api, { op: 'select', clipId: 'photo' })
  const props = page.getByRole('complementary', { name: 'Propiedades' })
  const cropSection = props.getByRole('button', { name: 'Encuadre' })
  if ((await cropSection.getAttribute('aria-expanded')) !== 'true') await cropSection.click()
  const cropWidth = props.getByRole('spinbutton', { name: /Ancho/ })
  await cropWidth.fill('0.6')
  await planDialogs(app, { save: saveAs })
  await page.keyboard.press('Control+Shift+s')
  await waitFor(async () => (await read(saveAs).catch(() => null))?.tracks[0].clips[0].crop?.width === 0.6,
    'Ctrl+Mayús+S must finish the crop draft before opening the selector')

  await cmd(api, { op: 'setProjectName', name: 'Cambios bajo los diálogos' })
  await planDialogs(app, {})
  const saved = await fs.readFile(saveAs, 'utf8')
  const nativeCount = () => app.evaluate(() => globalThis.auditBCalls.length)
  const assertModal = async (name, open) => {
    await open()
    const dialog = page.getByRole('dialog', { name, exact: true })
    await dialog.waitFor()
    const before = await nativeCount()
    await page.keyboard.press('Control+s')
    await page.keyboard.press('Control+Shift+s')
    await page.waitForTimeout(100)
    assert.equal(await nativeCount(), before, name)
    assert.equal(await fs.readFile(saveAs, 'utf8'), saved, name)
    await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click()
  }
  await assertModal('Exportar', () => exactButton(page, 'Exportar').click())
  await assertModal('Recuperar copias', () => openFileMenu(page, /Recuperar copias/))
  await page.keyboard.press('Alt+2')
  await page.getByRole('tablist', { name: 'Secciones de Textos' }).getByRole('tab', { name: 'Lista' }).click()
  await assertModal('Edición de textos en lote', () => page.getByRole('button', { name: /^Edición en lote/ }).click())
  return project
}

async function reelNotices({ app, page, api, profile, project }) {
  const folder = path.join(profile, 'audit-b-reel')
  const invalid = path.join(folder, 'invalid.json')
  await fs.mkdir(folder)
  await fs.writeFile(invalid, '{')
  await fs.writeFile(path.join(folder, 'reel.json'), JSON.stringify({
    fuente: path.join(profile, 'sample.mp4'), tramos: [[0, 1]], subs: [[0.1, 'valido', 'j']],
    salida: false
  }))
  const notices = exactButton(page, 'Ver 3 avisos del reel')
  const openReel = async () => {
    await planDialogs(app, { open: folder })
    await openFileMenu(page, /Abrir reel MTZ/)
    await notices.waitFor()
  }
  const assertNotices = async () => {
    await notices.click()
    const dialog = page.getByRole('dialog', { name: 'Avisos del reel' })
    assert.equal(await dialog.getByRole('listitem').count(), 3)
    await exactButton(dialog, 'Cerrar').click()
  }
  await openReel()
  await api('/save-project', { path: path.join(folder, 'reel.project.json') })
  await planDialogs(app, {})
  await openFileMenu(page, /Abrir proyecto/)
  await assertNotices()
  await planDialogs(app, { open: invalid })
  await openFileMenu(page, /Abrir proyecto/)
  await page.getByRole('alert').filter({ hasText: /JSON|project|proyecto/i }).first().waitFor()
  await assertNotices()
  await cmd(api, { op: 'setProjectName', name: 'Reel retocado' })
  await planDialogs(app, { open: project, unsaved: 2 })
  await openFileMenu(page, /Abrir proyecto/)
  await assertNotices()
  assert.equal((await api('/doc')).doc.name, 'Reel retocado')
  await planDialogs(app, { open: project })
  await openFileMenu(page, /Abrir proyecto/)
  await notices.waitFor({ state: 'detached' })
  await openReel()
  const doc = (await api('/doc')).doc
  await api('/command', { op: 'replaceDoc', doc: { ...doc, name: 'Otro montaje' }, force: true })
  await notices.waitFor({ state: 'detached' })
}

async function lockedEffect({ page, api, template }) {
  const clip = {
    id: 'blur', start: 0, end: 2, effect: { type: 'blur', intensity: 0.5, intensityKeyframes: [{ t: 0, value: 0.5 }] }
  }
  await replace(api, { ...template, assets: [], tracks: [track('Efectos de prueba', 'effect', [clip], { locked: true })] })
  await cmd(api, { op: 'select', clipId: clip.id })
  const props = page.getByRole('complementary', { name: 'Propiedades' })
  await props.getByRole('tab', { name: 'Efecto', exact: true }).click()
  const slider = props.getByRole('slider', { name: 'Intensidad en el cabezal' })
  assert.equal(await slider.isDisabled(), true)
  assert.match(await slider.ariaSnapshot(), /disabled/)
  assert.match(await slider.evaluate(el => el.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id)?.textContent).join(' ')), /pista está bloqueada/i)
  assert.equal(await props.getByRole('combobox', { name: 'Tipo de efecto' }).isDisabled(), true)
  assert.equal(await props.getByRole('spinbutton', { name: 'Duración' }).isDisabled(), true)
  await props.getByRole('tab', { name: 'Puntos de intensidad' }).click()
  assert.equal(await slider.isDisabled(), true)
  const remove = props.getByRole('button', { name: 'Quitar el punto del cabezal' })
  assert.equal(await remove.isDisabled(), true)
  await remove.focus()
  await page.keyboard.press('Enter')
  assert.deepEqual((await currentClip(api, clip.id)).effect, clip.effect)
  assert.equal(await props.getByRole('button', { name: '0.00 s', exact: true }).isEnabled(), true)
  await page.getByRole('button', { name: 'Desbloquear Efectos de prueba' }).click()
  await slider.focus()
  await page.keyboard.press('ArrowRight')
  assert.equal((await currentClip(api, clip.id)).effect.intensityKeyframes[0].value, 0.55)

  const asset = { id: 'locked-color', name: 'Blanco', type: 'color', color: '#ffffff', duration: 0 }
  await replace(api, { ...template, assets: [asset], tracks: [
    track('Imagen bloqueada', 'video', [video('locked-image', asset.id)], { locked: true })
  ] })
  await cmd(api, { op: 'select', clipId: 'locked-image' })
  await props.getByRole('tab', { name: 'Color', exact: true }).click()
  assert.equal(await props.getByRole('slider', { name: 'Gamma', exact: true }).isDisabled(), true)
  assert.equal(await exactButton(props, 'Elegir LUT…').isDisabled(), true)
}

async function exportAndLayout({ profile, template }) {
  const isolated = await fs.mkdtemp(path.join(profile, 'export-and-layout-'))
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer()
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', () => {
      const assigned = socket.address().port
      socket.close(() => resolve(assigned))
    })
  })
  assert.notEqual(port, 7899)
  const env = { ...process.env, VIDEO_EDITOR_SMOKE_PROFILE: isolated, VIDEO_EDITOR_AGENT_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const api = async (route, body) => {
    const response = await fetch('http://127.0.0.1:' + port + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body)
    })
    const json = await response.json()
    assert.ok(response.ok, JSON.stringify(json))
    return json
  }
  const useSession = async (test) => {
    const app = await _electron.launch({
      executablePath: require('electron'), args: [path.join(__dirname, 'smoke-launch.cjs')], env
    })
    try {
      assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), isolated)
      const page = await app.firstWindow()
      page.setDefaultTimeout(15000)
      await page.getByRole('region', { name: 'Línea de tiempo' }).waitFor()
      await waitFor(() => api('/ping').then(result => result.ok, () => false), 'Isolated API startup')
      await test(app, page)
    } finally {
      await app.close()
    }
  }
  const asset = { id: 'export-color', type: 'color', color: '#aa5520', name: 'Color', duration: 0 }
  const project = (width, height) => ({
    ...template, canvas: { width, height, fps: 30 }, assets: [asset],
    tracks: [track('Video', 'video', [video('color', asset.id, { outPoint: 0.2 })])]
  })
  const portrait = project(1080, 1350)
  const exportSettings = page => page.evaluate(() => JSON.parse(localStorage.getItem('editor.exportSettings')))
  const draft = async (page, scale) => {
    await exactButton(page, 'Exportar').click()
    const dialog = page.getByRole('dialog', { name: 'Exportar', exact: true })
    await exactButton(dialog, 'Avanzado').click()
    await dialog.getByRole('combobox', { name: 'Resolución' }).selectOption(String(scale))
    return dialog
  }
  const finishExport = async (app, page, label, start, expected) => {
    const output = path.join(isolated, label + '.mp4')
    const before = await app.evaluate(() => globalThis.auditBCalls?.length ?? 0)
    await planDialogs(app, { save: output })
    await start()
    await waitFor(async () => (await app.evaluate(() => globalThis.auditBCalls.length)) > before, 'Export must choose a destination')
    await exactButton(page, 'Exportar').waitFor()
    const ffprobe = require('ffprobe-static').path
    const result = JSON.parse(execFileSync(ffprobe, [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', output
    ], { windowsHide: true, encoding: 'utf8' })).streams[0]
    assert.deepEqual([result.width, result.height], expected, label)
  }
  const quick = (page) => page.keyboard.press('Control+e')
  const choose = dialog => exactButton(dialog, 'Elegir destino y exportar')
  const timeline = page => page.getByRole('separator', { name: 'Altura de la línea de tiempo' })
  const width = page => page.getByRole('separator', { name: 'Ancho del panel' })
  const heightIs = async (page, value) => waitFor(async () =>
    (await timeline(page).getAttribute('aria-valuenow')) === String(value), 'Timeline height ' + value)

  try {
    await useSession(async (app, page) => {
      await replace(api, portrait)
      assert.equal(await exportSettings(page), null)
      for (const mode of ['button', 'escape', 'native']) {
        const dialog = await draft(page, 75)
        await exactButton(dialog, 'Baja').click()
        if (mode === 'button') await exactButton(dialog, 'Cancelar').click()
        if (mode === 'escape') await page.keyboard.press('Escape')
        if (mode === 'native') {
          await planDialogs(app, {})
          await choose(dialog).click()
        }
        await dialog.waitFor({ state: 'hidden' })
        await exactButton(page, 'Exportar').waitFor()
        assert.equal((await exportSettings(page))?.scalePercent ?? 100, 100, mode)
        assert.equal((await exportSettings(page))?.quality ?? 'medium', 'medium', mode)
        await finishExport(app, page, 'after-' + mode, () => quick(page), [1080, 1350])
      }
      await page.evaluate(() => {
        localStorage.setItem('editor.panelWidth', '420')
        localStorage.setItem('editor.timelineHeight', '55')
      })
      await api('/save-project', { path: path.join(isolated, 'portrait.json') })
    })

    await useSession(async (app, page) => {
      await replace(api, portrait)
      await heightIs(page, 55)
      // Vertical canvases auto-dock the viewer to the left with its own splitter.
      await page.getByRole('separator', { name: 'Ancho del visor' }).waitFor()
      await timeline(page).press('ArrowDown')
      await heightIs(page, 53)
      // Horizontal canvases stay centered and preserve legacy panel & Properties widths.
      await replace(api, project(1920, 1080))
      await heightIs(page, 55)
      assert.equal(await width(page).getAttribute('aria-valuenow'), '420')
      assert.equal(await page.getByRole('separator', { name: 'Ancho de Propiedades' }).getAttribute('aria-valuenow'), '420')
      await width(page).press('ArrowLeft')
      await replace(api, portrait)
      await heightIs(page, 53)
      await finishExport(app, page, 'after-cancel-restart', () => quick(page), [1080, 1350])

      const cases = [
        [1080, 1920, [810, 1440], [540, 960]],
        [1920, 1080, [1440, 810], [960, 540]],
        [1080, 1080, [810, 810], [540, 540]],
        [642, 338, [482, 254], [322, 170]],
        [1080, 1350, [810, 1012], [540, 676]]
      ]
      for (const [w, h, at75, at50] of cases) {
        await replace(api, project(w, h))
        await mountFrame(page, w, h)
        if (w === 1920) {
          await heightIs(page, 55)
          await timeline(page).press('ArrowUp')
          await heightIs(page, 57)
        }
        for (const [scale, dimensions] of [[100, [w, h]], [50, at50], [75, at75]]) {
          const dialog = await draft(page, scale)
          const size = dimensions.join('×')
          const resolution = dialog.getByRole('combobox', { name: 'Resolución' })
          assert.equal(await resolution.getByRole('option', { name: scale + ' % (' + size + ')' }).count(), 1)
          await dialog.getByText('MP4 · H.264 · ' + size + ' · 30 fps', { exact: true }).waitFor()
          await dialog.getByRole('combobox', { name: 'Codificación' }).selectOption('software')
          await finishExport(app, page, w + 'x' + h + '-' + scale, () => choose(dialog).click(), dimensions)
        }
      }
      await heightIs(page, 53)
      const canceled = await draft(page, 50)
      await exactButton(canceled, 'Alta').click()
      await planDialogs(app, {})
      await choose(canceled).click()
      await canceled.waitFor({ state: 'hidden' })
      await exactButton(page, 'Exportar').waitFor()
      assert.equal((await exportSettings(page)).scalePercent, 75)
      assert.equal((await exportSettings(page)).quality, 'medium')
    })

    await useSession(async (app, page) => {
      await replace(api, portrait)
      await heightIs(page, 53)
      await page.getByRole('separator', { name: 'Ancho del visor' }).waitFor()
      await finishExport(app, page, 'confirmed-after-restart', () => quick(page), [810, 1012])
      await replace(api, project(1920, 1080))
      await heightIs(page, 57)
      assert.equal(await width(page).getAttribute('aria-valuenow'), '404')
    })
    return { exportCancellation: true, exportSizeChecks: 15, layoutRestart: true }
  } finally {
    await fs.rm(isolated, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

module.exports = { auditB }

async function auditB({ page, api, app, profile }) {
  const zoom = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents
    const previous = contents.getZoomFactor()
    contents.setZoomFactor(1)
    return previous
  })
  const current = (await api('/doc')).doc
  const template = { schemaVersion: current.schemaVersion, id: 'audit-b', name: 'Auditoría B', canvas: current.canvas, assets: [], tracks: [] }
  try {
    const showProperties = exactButton(page, 'Mostrar Propiedades')
    if (await showProperties.isVisible()) await showProperties.click()
    const frame = await viewerLayers({ page, api, profile, template })
    await viewerTransforms({ page, api, template })
    const project = await saveDrafts({ app, page, api, profile, template, frame })
    await reelNotices({ app, page, api, profile, project })
    await lockedEffect({ page, api, template })
    const exports = await exportAndLayout({ profile, template })
    return { visibleLayers: true, pointerupTransforms: true, saveDrafts: true, reelNotices: true, lockedEffect: true, ...exports }
  } finally {
    await restoreDialogs(app)
    await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom)
  }
}
