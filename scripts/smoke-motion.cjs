const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const button = (root, name) => root.getByRole('button', { name, exact: true })

async function palette(page, query) {
  await page.keyboard.press('Control+k')
  const box = page.getByRole('combobox', { name: 'Buscar acción, clip o texto' })
  await box.fill(query)
  await page.getByRole('option', { name: new RegExp('^' + query, 'i'), selected: true }).waitFor()
  await page.keyboard.press('Enter')
  await box.waitFor({ state: 'detached' })
}

async function accessibility(page, dialog) {
  await page.evaluate(require('axe-core').source)
  const checks = await dialog.evaluate(async el => {
    const results = await window.axe.run(el, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })
    return {
      violations: results.violations.map(v => [v.id, v.nodes.map(n => n.failureSummary)]),
      overflow: el.scrollWidth - el.clientWidth
    }
  })
  assert.deepEqual(checks.violations, [])
  assert.ok(checks.overflow <= 1)
}

async function motion({ app, page, api, profile }) {
  const file = path.join(profile, 'movimiento.mp4')
  execFileSync(require('ffmpeg-static'), ['-v', 'error', '-f', 'lavfi', '-i', 'color=0x102134:s=320x180:r=24:d=2',
    '-f', 'lavfi', '-i', 'color=0xf69229:s=44x38:r=24:d=2,drawbox=x=6:y=6:w=14:h=20:c=white:t=fill,drawbox=x=24:y=8:w=16:h=12:c=0x142436:t=3',
    '-filter_complex', "[0:v][1:v]overlay=x='24+96*t':y='76+24*t'", '-c:v', 'libx264', '-crf', '10', file], { windowsHide: true })
  const doc = {
    schemaVersion: 3, id: 'move-smoke', name: 'Seguimiento de un objeto', canvas: { width: 320, height: 180, fps: 24 },
    assets: [{ id: 'source', type: 'video', path: file, duration: 2, width: 320, height: 180 }],
    tracks: [
      { id: 'video', kind: 'video', clips: [{ id: 'movie', assetId: 'source', start: 0, inPoint: 0, outPoint: 2 }] },
      { id: 'titles', kind: 'text', clips: [] },
      { id: 'effects', kind: 'effect', clips: [] }
    ]
  }
  const command = (...commands) => api('/command', { commands })
  const bounds = { x: 24 / 320, y: 76 / 180, width: 44 / 320, height: 38 / 180 }
  await api('/command', { op: 'setDoc', doc, force: true })
  const start = await command(
    { op: 'addText', text: 'En ruta', at: 0, duration: 2, style: { fontFamily: 'Montserrat', fontSize: 16, fontWeight: 700, outlineWidth: 1 } },
    { op: 'addEffect', type: 'blur', at: 0, duration: 2, region: { mode: 'pixelate', ...bounds } }
  )
  const [textId, maskId] = start.commandResults.map(r => r.clipId)
  const clip = (doc, id) => doc.tracks.flatMap(t => t.clips).find(c => c.id === id)
  const select = id => command({ op: 'select', clipId: id }, { op: 'setPlayhead', t: 0 })
  const dialog = page.getByRole('dialog', { name: 'Seguir sujeto' })
  const analyze = button(dialog, 'Analizar movimiento')
  const apply = button(dialog, 'Aplicar seguimiento')
  const size = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))
      win.unmaximize()
      win.webContents.setZoomFactor(1)
      win.setContentSize(w, h)
    }, [width, height])
    await page.setViewportSize({ width, height })
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
  }
  const shot = name => process.env.VIDEO_EDITOR_SMOKE_KEEP === '1' && page.screenshot({ path: path.join(profile, name + '.png') })
  const open = async () => {
    await palette(page, 'Seguir sujeto')
    await analyze.waitFor()
  }
  await size(1024, 640)
  await select(maskId)
  const inspector = button(page, 'Mostrar Propiedades')
  if (await inspector.isVisible()) await inspector.click()
  await page.getByRole('separator', { name: 'Altura de la línea de tiempo' }).press('End')
  await page.getByRole('tab', { name: 'Zona', exact: true }).click()
  const shape = page.getByRole('combobox', { name: 'Forma de la zona' })
  await shape.selectOption('ellipse')
  await shape.scrollIntoViewIfNeeded()
  assert.ok(await shape.evaluate(el => {
    const r = el.getBoundingClientRect()
    return el === document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  }), 'The shape control must be reachable with the timeline expanded.')
  await button(page, 'Fijar punto de zona').click()
  await command({ op: 'setPlayhead', t: 1 })
  await button(page, 'Fijar punto de zona').click()
  await button(page, 'Punto anterior').click()
  assert.equal((await api('/doc')).playhead, 0)
  await button(page, 'Dejar zona fija').click()
  const fixed = await api('/doc')
  assert.equal(clip(fixed.doc, maskId).effect.region.keyframes, undefined)
  await open()
  const canvas = dialog.locator('canvas')
  await canvas.focus()
  await page.keyboard.press('ArrowRight')
  assert.ok(Number(await dialog.getByRole('spinbutton', { name: 'Izquierda (%)' }).inputValue()) > 7.5)
  await page.keyboard.press('ArrowLeft')
  await accessibility(page, dialog)
  await shot('seguimiento-1024')
  await analyze.click()
  await apply.waitFor()
  await dialog.getByRole('slider').press('ArrowLeft')
  assert.equal((await api('/doc')).revision, fixed.revision)
  await apply.click()
  await dialog.waitFor({ state: 'hidden' })
  const region = clip((await api('/doc')).doc, maskId).effect.region
  assert.equal(region.shape, 'ellipse')
  assert.equal(region.keyframes.length, 25)
  assert.ok(Math.abs(region.keyframes.at(-1).x * 320 - 212) < 3)
  await page.keyboard.press('Control+z')
  assert.deepEqual((await api('/doc')).doc, fixed.doc)

  await select(textId)
  await size(1366, 768)
  await open()
  const rect = await canvas.boundingBox()
  await page.mouse.move(rect.x + rect.width * bounds.x, rect.y + rect.height * bounds.y)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * (bounds.x + bounds.width), rect.y + rect.height * (bounds.y + bounds.height), { steps: 5 })
  await page.mouse.up()
  await analyze.click()
  await apply.waitFor()
  await accessibility(page, dialog)
  const placement = dialog.getByRole('combobox', { name: 'Posición respecto al sujeto' })
  const above = await canvas.evaluate(el => el.toDataURL())
  await placement.selectOption('center')
  await page.waitForFunction(data => document.querySelector('[role="dialog"] canvas').toDataURL() !== data, above)
  await placement.selectOption('above')
  await page.waitForFunction(data => document.querySelector('[role="dialog"] canvas').toDataURL() === data, above)
  await shot('trayectoria-1366')
  await apply.click()
  const tracked = await api('/doc')
  const points = clip(tracked.doc, textId).motionPath
  assert.equal(points.length, 25)
  assert.ok(points.at(-1).dx - points[0].dx > 0.5)
  await page.getByRole('tab', { name: 'Animación', exact: true }).click()
  await button(page, 'Punto siguiente').click()
  assert.ok(Math.abs((await api('/doc')).playhead - points[1].t) < 1e-6)
  const x = page.getByRole('spinbutton', { name: 'Punto X (%)' })
  await x.fill('42')
  await x.press('Tab')
  const corrected = clip((await api('/doc')).doc, textId)
  assert.ok(Math.abs(corrected.style.x + corrected.motionPath[1].dx - 0.42) < 1e-6)
  assert.deepEqual(corrected.motionPath.slice(2), points.slice(2))
  await api('/command', { op: 'undo' })
  assert.deepEqual(clip((await api('/doc')).doc, textId).motionPath, points)
  await api('/command', { op: 'undo' })
  assert.equal(clip((await api('/doc')).doc, textId).motionPath, undefined)
  await select(maskId)
  await open()
  await analyze.click()
  await apply.waitFor()
  await command({ op: 'setProjectName', name: 'Cambio concurrente' })
  await dialog.getByRole('alert').filter({ hasText: 'Cambió el montaje' }).waitFor()
  assert.ok(await apply.isDisabled())
  await page.keyboard.press('Escape')
  assert.equal(clip((await api('/doc')).doc, maskId).effect.region.keyframes, undefined)
  await palette(page, 'Abrir monitor multicámara')
  await page.waitForFunction(() => document.activeElement?.id === 'multicam-monitor')
  await palette(page, 'Editar por transcripción')
  const transcript = page.getByRole('dialog', { name: 'Editar por transcripción' })
  await transcript.waitFor()
  await page.keyboard.press('Escape')
  await transcript.waitFor({ state: 'hidden' })
  await palette(page, 'Probar MP4')
  const reference = page.getByRole('dialog', { name: 'Prueba del MP4' })
  await reference.waitFor()
  await page.keyboard.press('Escape')
  await reference.waitFor({ state: 'hidden' })
  return { mask: region.keyframes.length, title: points.length, undo: true, stale: true, layouts: 2, palette: 4 }
}

module.exports = { motion }
