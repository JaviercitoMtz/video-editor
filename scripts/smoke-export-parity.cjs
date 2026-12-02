const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const ffmpeg = require('ffmpeg-static')

const width = 160
const height = 120
const fps = 30
const settings = { encoder: 'software', crf: 0, fps }
const clip = (id, asset, start, inPoint, outPoint, extra) => ({
  id, assetId: asset.id, start, inPoint, outPoint, muted: true, ...extra
})
const track = (id, ...clips) => ({ id, kind: 'video', clips })
const dissolve = { transitionIn: { type: 'dissolve', duration: 0.6 } }
const ff = (args, input) => execFileSync(ffmpeg, ['-v', 'error', ...args], {
  input, windowsHide: true, maxBuffer: 16 * 1024 * 1024
})

function textBounds(rgb, width, height, visible) {
  assert.equal(rgb.length, width * height * 3)
  let left = width, right = -1, top = height, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!visible(rgb[(y * width + x) * 3])) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
  }
  assert.ok(right >= left && bottom >= top, 'no rendered text pixels')
  return { width: right - left + 1, height: bottom - top + 1 }
}

async function exportParity({ app, page, profile, api }) {
  const failures = []
  const results = {}
  const check = async (name, work) => {
    try { results[name] = await work() }
    catch (error) {
      failures.push(new Error(name, { cause: error }))
      console.error(name, error.message)
    }
  }
  const set = doc => api('/command', { force: true, commands: [{ op: 'setDoc', doc }] })
  const initial = (await api('/doc')).doc
  const addStill = async (name, pixel, format = 'rgb24') => {
    const file = path.join(profile, name + '.png')
    const channels = format === 'rgba' ? 4 : 3
    const pixels = Buffer.alloc(width * height * channels)
    for (let i = 0; i < width * height; i++) pixels.set(pixel(i % width), i * channels)
    ff(['-y', '-f', 'rawvideo', '-pix_fmt', format, '-s', width + 'x' + height, '-i', 'pipe:0', '-frames:v', '1', '-threads', '1', file], pixels)
    return (await api('/import', { path: file })).asset
  }
  const black = await addStill('black', () => [0, 0, 0])
  const red = await addStill('red', () => [255, 0, 0])
  const blue = await addStill('blue', () => [0, 0, 255])
  const gray = await addStill('gray-ramp', x => Array(3).fill(Math.floor(x / 16) * 28))
  const transparent = await addStill('transparent', () => [255, 0, 0, 128], 'rgba')
  const moving = path.join(profile, 'handle.mp4')
  ff(['-y', '-f', 'lavfi', '-i', 'color=blue:s=160x120:r=30:d=0.4', '-f', 'lavfi', '-i',
    'color=lime:s=160x120:r=30:d=1.6', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', moving])
  const video = (await api('/import', { path: moving })).asset
  const makeDoc = (...tracks) => ({
    ...initial, canvas: { width, height, fps }, assets: [black, red, blue, gray, transparent, video], tracks
  })
  const at = async t => {
    await api('/command', { commands: [{ op: 'setPlayhead', t }] })
  }

  // The first canvas belongs to PlaybackController. Compare points away from
  // edges to allow 8-bit conversion, chroma subsampling and frame rounding.
  async function compare(name, doc, t, points, tolerance, verifyPreview) {
    await set(doc)
    await at(t)
    const { width, height } = doc.canvas
    const readPreview = () => page.locator('canvas').first().evaluate((canvas, points) => {
      const ctx = canvas.getContext('2d')
      return points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3))
    }, points)
    let preview
    // Media decoding is asynchronous and repaints on load/seeked. Wait for
    // fixture-specific evidence that a frame, rather than the loading fill, was drawn.
    for (let i = 0; i < 50; i++) {
      preview = await readPreview()
      if (verifyPreview(preview)) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.ok(verifyPreview(preview), 'unexpected preview ' + JSON.stringify(preview))
    const out = path.join(profile, name + '.mp4')
    await api('/export', { path: out, settings })
    const frame = ff(['-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
    assert.equal(frame.length, width * height * 3)
    const exported = points.map(([x, y]) => Array.from(frame.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)))
    const maxDelta = Math.max(...exported.flatMap((rgb, i) => rgb.map((value, c) => Math.abs(value - preview[i][c]))))
    assert.ok(maxDelta <= tolerance, JSON.stringify({ t, preview, exported, maxDelta, tolerance }))
    return { maxDelta, tolerance }
  }

  const center = [[80, 60]]
  const blueVisible = ([[r, , b]]) => b > 210 && r < 10
  const mixed = ([[r, g, b]]) => r > 25 && (g > 25 || b > 25)
  await check('track-order', () => compare('track-order', makeDoc(
    track('base', clip('black', black, 0, 0, 2)),
    track('middle', clip('red', red, 0.5, 0, 1.5)),
    track('top', clip('blue', blue, 0, 0, 2))
  ), 1, center, 4, blueVisible))
  await check('empty-base', () => compare('empty-base', makeDoc(
    track('base'), track('top', clip('blue', blue, 0, 0, 2))
  ), 1, center, 4, blueVisible))
  await check('fractional-cuts', () => compare('fractional-cuts', makeDoc(track('base',
    ...Array.from({ length: 10 }, (_, i) => clip('cut-' + i, i % 2 ? blue : red, i * 0.12, 0, 0.12))
  )), 19 / fps, center, 4, blueVisible))
  await check('transparent-base', () => compare('transparent-base', makeDoc(
    track('base', clip('transparent', transparent, 0, 0, 2))
  ), 1, center, 5, ([[r, g, b]]) => r > 115 && r < 140 && g < 10 && b < 10))
  await check('still-format-detection', async () => {
    const file = path.join(profile, 'still-gif-named-png.png')
    ff(['-y', '-f', 'lavfi', '-i', 'color=blue:s=160x120:r=30', '-frames:v', '1', '-f', 'gif', file])
    const asset = (await api('/import', { path: file })).asset
    const doc = makeDoc(track('base', clip('gif-still', asset, 0, 0, 2)))
    doc.assets.push(asset)
    return compare('still-format-detection', doc, 1, center, 6, blueVisible)
  })
  await check('program-fade-after-text', async () => {
    const doc = makeDoc(track('base', clip('red', red, 0, 0, 2)), {
      id: 'title', kind: 'text', clips: [{ id: 'text', start: 0, end: 2, text: 'TEXT', source: 'agent',
        style: { fontFamily: 'Montserrat', fontWeight: 900, fontSize: 32, color: '#ffffff',
          x: 0.5, y: 0.5, italic: false, align: 'center' } }]
    }, {
      id: 'fade', kind: 'effect', clips: [
        { id: 'compose-fade', start: 0.5, end: 1.5, effect: { type: 'program-fade', intensity: 1 } }
      ]
    })
    await set(doc)
    await at(1)
    const overlay = page.locator('[data-program-fade]')
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-program-fade]')).opacity === '0.5')
    const opacity = await overlay.evaluate(element => Number(getComputedStyle(element).opacity))
    const out = path.join(profile, 'program-fade-after-text.mp4')
    await api('/export', { path: out, settings })
    const green = t => {
      const rgb = ff(['-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
      return rgb.reduce((peak, value, i) => i % 3 === 1 ? Math.max(peak, value) : peak, 0)
    }
    const before = green(0.4)
    const inside = green(1)
    const after = green(1.6)
    assert.ok(before > 235 && inside > 115 && inside < 145 && after > 235, JSON.stringify({ before, inside, after }))
    return { opacity, before, inside, after }
  })
  await check('still-dissolve', () => compare('still-dissolve', makeDoc(track('base',
    clip('red', red, 0, 0, 1), clip('blue', blue, 1, 0, 1, dissolve)
  )), 0.8, center, 5, mixed))
  await check('dissolve-with-handle', () => compare('dissolve-with-handle', makeDoc(track('base',
    clip('red', red, 0, 0, 1), clip('video', video, 1, 0.6, 1.6, dissolve)
  )), 0.7, center, 5, ([[r, g, b]]) => r > 25 && g < 20 && b > 25))
  await check('upper-dissolve-without-handle', () => compare('upper-dissolve-without-handle', makeDoc(
    track('base', clip('red', red, 0, 0, 2)),
    track('upper', clip('video', video, 1, 0, 1, dissolve))
  ), 0.8, center, 5, ([[r, g, b]]) => r > 25 && g < 20 && b > 25))
  await check('dissolve-without-previous-content', () => compare('dissolve-without-previous-content', makeDoc(
    track('base', clip('blue', blue, 1, 0, 1, dissolve))
  ), 0.7, center, 5, ([[r, g, b]]) => r < 10 && g < 10 && b > 100 && b < 160))
  await check('dissolve-clipped-by-origin', () => compare('dissolve-clipped-by-origin', makeDoc(
    track('base', clip('blue', blue, 0.3, 0, 1, dissolve))
  ), 0.1, center, 5, ([[r, g, b]]) => r < 10 && g < 10 && b > 155 && b < 190))
  for (const gamma of [0.8, 1, 1.25]) {
    await check('gamma-' + gamma, () => compare('gamma-' + gamma, makeDoc(
      track('base', clip('gray', gray, 0, 0, 2, { adjust: { gamma } }))
    ), 1, Array.from({ length: 10 }, (_, i) => [8 + 16 * i, 60]), 4,
    rgb => rgb[9][0] > 160 && rgb[0][0] < 50))
  }

  await check('vignette', async () => {
    await set(makeDoc(track('base', clip('vignette-source', gray, 0, 0, 2))))
    const { doc } = await api('/command', { op: 'addEffect', type: 'vignette', at: 0.5, duration: 1, intensity: 1 })
    const points = [[88, 60], [88, 16], [152, 5], [140, 104]]
    const inside = await compare('vignette-active', doc, 1, points, 5,
      pixels => pixels[0][0] > 130 && pixels[1][0] < 110 && pixels[2][0] < 25)
    const end = await compare('vignette-end', doc, 1.5, points, 5,
      pixels => pixels[0][0] > 130 && pixels[1][0] > 130 && pixels[2][0] > 240)
    const effectId = doc.tracks.find(track => track.kind === 'effect').clips[0].id
    const animated = await api('/command', { op: 'update', clipId: effectId, patch: {
      effect: { intensityKeyframes: [{ t: 0, value: 0 }, { t: 1, value: 1 }] }
    } })
    const mid = await compare('vignette-animated', animated.doc, 1, points, 5,
      pixels => pixels[0][0] > 130 && pixels[2][0] > 125 && pixels[2][0] < 155)
    return { maxDelta: Math.max(inside.maxDelta, end.maxDelta, mid.maxDelta), tolerance: 5 }
  })

  await check('solid-color', async () => {
    await set(makeDoc(track('base', clip('solid-base', blue, 0, 0, 2)), track('overlay')))
    const { commandResults } = await api('/command', { op: 'addColor', color: '#ff0000', at: 0, duration: 2, trackId: 'overlay' })
    const { doc } = await api('/command', { op: 'update', clipId: commandResults[0].clipId, patch: {
      color: '#00ff00', opacity: 0.75, transform: { x: 28, scale: 0.5, rotation: 10 }
    } })
    const report = (await api('/verify', {})).report
    assert.equal(report.valid, true, JSON.stringify(report.issues))
    const projectPath = path.join(profile, 'generated-color.json')
    await api('/save-project', { path: projectPath })
    await api('/load-project', { path: projectPath })
    const loaded = await api('/doc')
    const color = loaded.doc.assets.find(asset => asset.type === 'color')
    assert.equal(color.path, undefined)
    return compare('solid-color', loaded.doc, 1, [[100, 60], [20, 60], [140, 40]], 5,
      pixels => pixels[0][1] > 185 && pixels[0][2] > 50 && pixels[1][2] > 245 && pixels[1][1] < 10)
  })

  await check('freeze-frame', async () => {
    await set(makeDoc(track('base', clip('freeze-source', video, 0, 0, 0.4))))
    await api('/command', { commands: [
      { op: 'select', clipId: 'freeze-source' }, { op: 'setPlayhead', t: 0.2 }
    ] })
    const showProperties = page.getByRole('button', { name: 'Mostrar Propiedades', exact: true })
    if (await showProperties.count()) await showProperties.click()
    await page.getByRole('button', { name: 'Congelar cuadro', exact: true }).click()
    const uiAdded = (await api('/doc')).doc.tracks.find(t => t.id === 'base').clips[1]
    assert.equal(uiAdded.freezeFrame, 0.2)
    assert.equal(uiAdded.origin.by, 'user')
    await page.keyboard.press('Control+z')
    assert.equal((await api('/doc')).doc.tracks.find(t => t.id === 'base').clips.length, 1)
    const { commandResults } = await api('/command', { op: 'freezeFrame', clipId: 'freeze-source', at: 0.4, duration: 0.7 })
    const { doc } = await api('/command', { op: 'update', clipId: commandResults[0].clipId, patch: {
      transitionOut: { type: 'fade', duration: 0.2 }
    } })
    const held = await compare('freeze-frame', doc, 0.8, center, 5, blueVisible)
    const faded = await compare('freeze-frame-fade', doc, 1, center, 5,
      ([[r, g, b]]) => b > 110 && b < 145 && r < 10 && g < 10)
    const late = path.join(profile, 'late-freeze-source.mp4')
    ff(['-y', '-i', moving, '-vf', 'tpad=start_mode=clone:start_duration=4', '-c:v', 'libx264', late])
    const asset = (await api('/import', { path: late })).asset
    await set({ ...makeDoc(track('base', clip('late-source', asset, 0, 4, 4.4))), assets: [asset] })
    const offset = await api('/command', { op: 'freezeFrame', clipId: 'late-source', at: 0.4, duration: 0.5 })
    const offsetHeld = await compare('freeze-frame-seek-offset', offset.doc, 0.8, center, 5, blueVisible)
    return { maxDelta: Math.max(held.maxDelta, faded.maxDelta, offsetHeld.maxDelta), tolerance: 5 }
  })

  await check('crop-tilted-vertical', async () => {
    const croppedSource = path.join(profile, 'crop-source.mp4')
    ff(['-y', '-f', 'lavfi', '-i', 'color=blue:s=160x120:r=30:d=1.5',
      '-vf', 'drawbox=x=40:y=12:w=80:h=96:color=lime:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', croppedSource])
    const asset = (await api('/import', { path: croppedSource })).asset
    await set({ ...makeDoc(track('base'), track('above', clip('tilt', asset, 0, 0, 1.5))),
      assets: [asset], canvas: { width: 1080, height: 1920, fps } })
    const { doc } = await api('/command', { commands: [
      { op: 'addColor', color: '#000000', at: 0, duration: 1.5, trackId: 'base' },
      { op: 'update', clipId: 'tilt', patch: {
        crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.8 },
        keyframes: [
          { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
          { t: 1.5, x: 0, y: 0, scale: 0.78, rotation: -12, opacity: 1 }
        ]
      } }
    ] })
    const points = [[540, 960], [1000, 950], [550, 450], [990, 1120], [80, 800], [30, 960]]
    const green = rgb => rgb[1] > 240 && rgb[0] < 10 && rgb[2] < 10
    const dark = rgb => rgb.every(channel => channel < 10)
    return compare('crop-tilted-vertical', doc, 1.2, points, 5,
      pixels => green(pixels[0]) && dark(pixels[1]) && green(pixels[2]) &&
        green(pixels[3]) && green(pixels[4]) && dark(pixels[5]))
  })

  await check('subtitle-ass-entry-points', async () => {
    const doc = makeDoc(track('base', clip('black', black, 0, 0, 2)), {
      id: 'titles', kind: 'text', clips: [{
        id: 'wrapped', start: 0.1, end: 1.9, text: 'Uno dos tres cuatro cinco seis siete ocho', source: 'manual',
        style: { fontFamily: 'Montserrat', fontSize: 21, color: '#FFFFFF', bold: true, italic: false, x: 0.5, y: 0.5, align: 'center', maxWidth: 0.38 }
      }]
    })
    await set(doc)
    const uiOut = path.join(profile, 'subtitle-ui.mp4')
    await app.evaluate(({ dialog }, out) => {
      const require = process.mainModule.require.bind(process.mainModule)
      const fs = require('node:fs/promises')
      const writeFile = fs.writeFile
      const showSaveDialog = dialog.showSaveDialog
      globalThis.subtitleSmoke = {
        ass: [],
        restore() { fs.writeFile = writeFile; dialog.showSaveDialog = showSaveDialog }
      }
      fs.writeFile = async (file, content, ...args) => {
        if (String(file).endsWith('subs.ass')) globalThis.subtitleSmoke.ass.push(String(content))
        return writeFile(file, content, ...args)
      }
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: out })
    }, uiOut)
    try {
      await page.getByRole('button', { name: 'Exportar', exact: true }).click()
      await page.getByRole('button', { name: 'Elegir destino y exportar', exact: true }).click()
      await page.getByRole('button', { name: 'Exportar', exact: true }).waitFor()
      await fs.access(uiOut)
      await api('/export', { path: path.join(profile, 'subtitle-http.mp4'), settings })
      const { job } = await api('/jobs', { type: 'export', payload: { path: path.join(profile, 'subtitle-job.mp4'), settings } })
      let status
      for (let i = 0; i < 100; i++) {
        status = (await api('/jobs/' + job.id)).job
        if (status.state !== 'queued' && status.state !== 'running') break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      assert.equal(status?.state, 'completed', JSON.stringify(status))
      const ass = await app.evaluate(() => globalThis.subtitleSmoke.ass)
      assert.equal(ass.length, 3)
      assert.match(ass[0], /\\N/)
      assert.ok(ass.every(value => value === ass[0]), 'ASS differs across UI / HTTP / job')
      return { identicalFiles: ass.length }
    } finally {
      await app.evaluate(() => globalThis.subtitleSmoke.restore())
    }
  })

  await check('clip-studio-css-parity', async () => {
    const canvas = { width: 1080, height: 1920, fps }
    const text = 'Vámonos allá'
    const backdropPath = path.join(profile, 'neutral-gray.png')
    ff(['-y', '-f', 'lavfi', '-i', 'color=gray:s=108x192', '-frames:v', '1', backdropPath])
    const backdrop = (await api('/import', { path: backdropPath })).asset
    await set({ ...makeDoc(track('base', clip('gray', backdrop, 0, 0, 2)), { id: 'titles', kind: 'text', clips: [] }),
      canvas, assets: [backdrop] })
    const result = await api('/command', {
      op: 'addText', text, at: 0.1, duration: 1.8,
      style: { fontFamily: 'Montserrat', fontWeight: 900, fontSize: 80, uppercase: true, x: 0.5, y: 0.5,
        color: '#FFFFFF', outlineColor: '#000000', outlineWidth: 9, shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 }
    })
    const title = result.commandResults[0].clipId
    await api('/command', { op: 'update', clipId: title, patch: { style: { fontWeight: 850 } } })
    const { report } = await api('/verify', {})
    assert.ok(report.issues.some(issue => issue.code === 'subtitle.font_weight_not_bundled' &&
      issue.clipId === title && issue.details.resolved === 900))
    await api('/command', { op: 'update', clipId: title, patch: { style: { fontWeight: 900 } } })
    await api('/command', { op: 'select', clipId: title })
    const inspector = page.getByRole('button', { name: 'Mostrar Propiedades', exact: true })
    if (await inspector.count()) await inspector.click()
    const propertiesPanel = page.getByRole('complementary', { name: 'Propiedades' })
    await propertiesPanel.getByRole('tab', { name: 'Estilo', exact: true }).click()
    assert.equal(await page.getByLabel('Peso', { exact: true }).inputValue(), '900')
    await page.getByLabel('Desplazamiento X', { exact: true }).fill('-3')
    const readStyle = async () => (await api('/doc')).doc.tracks.find(t => t.kind === 'text').clips[0].style
    assert.equal((await readStyle()).shadowOffsetX, -3)
    await page.getByLabel('Peso', { exact: true }).selectOption('700')
    assert.equal((await readStyle()).fontWeight, 700)
    await propertiesPanel.getByRole('tab', { name: 'Texto', exact: true }).click()
    await page.getByLabel('Preajuste', { exact: true }).selectOption('clip-studio')
    const { fontWeight, fontSize, outlineWidth, uppercase, shadowOffsetX, shadowOffsetY } = await readStyle()
    assert.deepEqual({ fontWeight, fontSize, outlineWidth, uppercase, shadowOffsetX, shadowOffsetY },
      { fontWeight: 900, fontSize: 80, outlineWidth: 9, uppercase: true, shadowOffsetX: 0, shadowOffsetY: 6 })
    await api('/command', { op: 'update', clipId: title, patch: { style: { shadowOffsetY: 0 } } })
    await at(0.5)
    const out = path.join(profile, 'clip-studio-css.mp4')
    await api('/export', { path: out, settings })
    const decode = (inputArgs, input) => ff([...inputArgs, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], input)
    const exported = decode(['-ss', '0.5', '-i', out])

    // The exact Fontsource WOFF2 whose SHA-256 matches the Clip Studio template.
    const referenceFont = await fs.readFile(path.join(__dirname, '../node_modules/@fontsource/montserrat/files/montserrat-latin-900-normal.woff2'))
    const screenshot = await app.evaluate(async ({ BrowserWindow }, { canvas, text, font }) => {
      const win = new BrowserWindow({ width: canvas.width, height: canvas.height, useContentSize: true,
        show: false, webPreferences: { offscreen: true } })
      try {
        const html = `<!doctype html><meta charset="utf-8"><style>
          @font-face { font-family: Reference; src: url(data:font/woff2;base64,${font}); font-weight: 900 }
          body { margin: 0; background: #808080; width: ${canvas.width}px; height: ${canvas.height}px;
            display: grid; place-items: center }
          span { color: white; font: 900 80px/1 Reference; text-transform: uppercase;
            -webkit-text-stroke: 18px black; paint-order: stroke fill; white-space: nowrap }
          </style><span>${text}</span>`
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
        if (!await win.webContents.executeJavaScript(`document.fonts.ready.then(() => [...document.fonts].some(face => face.status === 'loaded'))`)) {
          throw new Error('Chromium did not load the reference Montserrat 900 face')
        }
        // The OS can cap the window to the screen height. Capture Chromium's
        // full document at 1× instead of resizing a window screenshot.
        const cdp = win.webContents.debugger
        cdp.attach('1.3')
        const { data } = await cdp.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: canvas.width, height: canvas.height, scale: 1 } })
        return data
      } finally {
        win.destroy()
      }
    }, { canvas, text, font: referenceFont.toString('base64') })
    const css = decode(['-i', 'pipe:0'], Buffer.from(screenshot, 'base64'))
    const bounds = rgb => ({
      outlineAndFill: textBounds(rgb, canvas.width, canvas.height, pixel => Math.abs(pixel - 128) >= 32),
      fill: textBounds(rgb, canvas.width, canvas.height, pixel => pixel >= 224)
    })
    const previewPng = await page.locator('[data-subtitle-renderer] canvas').evaluate(async (source, size) => {
      // ResizeObserver normally matches the on-screen preview. Give the same
      // canvas a full-size CSS viewport while measuring its native pixels.
      source.style.width = `${size.width}px`
      source.style.height = `${size.height}px`
      await new Promise(resolve => setTimeout(resolve, 300))
      const target = Object.assign(document.createElement('canvas'), size)
      const ctx = target.getContext('2d', { willReadFrequently: true })
      for (let frame = 0; frame < 90; frame++) {
        ctx.fillStyle = '#808080'
        ctx.fillRect(0, 0, size.width, size.height)
        ctx.drawImage(source, 0, 0, size.width, size.height)
        const { data } = ctx.getImageData(0, size.height / 2 - 100, size.width, 200)
        if (data.some((value, index) => index % 4 === 0 && value >= 224)) return target.toDataURL().split(',')[1]
        await new Promise(resolve => requestAnimationFrame(resolve))
      }
      throw new Error('JASSUB preview did not paint the subtitle')
    }, { width: canvas.width, height: canvas.height })
    const preview = decode(['-i', 'pipe:0'], Buffer.from(previewPng, 'base64'))
    // Chromium's mitered stroke extends farther horizontally at sharp corners
    // than libass's rounded stroke. Compare the fill separately at 3 px.
    const tolerancePx = { outlineAndFill: { width: 10, height: 3 }, fill: { width: 3, height: 3 } }
    const measured = { css: bounds(css), export: bounds(exported), preview: bounds(preview), tolerancePx }
    for (const region of ['outlineAndFill', 'fill']) {
      for (const axis of ['width', 'height']) {
        assert.ok(Math.abs(measured.css[region][axis] - measured.export[region][axis]) <= tolerancePx[region][axis],
          JSON.stringify(measured))
        assert.ok(Math.abs(measured.preview[region][axis] - measured.export[region][axis]) <= 3,
          JSON.stringify(measured))
      }
    }

    // Negative control: export the pre-v3 ASS size and boolean weight via the
    // migration path, which is independently checked against the old renderer.
    const { doc } = await api('/doc')
    const legacyTitle = doc.tracks.find(track => track.kind === 'text').clips[0]
    legacyTitle.text = text.toUpperCase()
    legacyTitle.style = { fontFamily: 'Montserrat', bold: true, fontSize: 80, italic: false, color: '#FFFFFF',
      outlineWidth: 9, outlineColor: '#000000', x: 0.5, y: 0.5, align: 'center' }
    await set({ ...doc, schemaVersion: 2 })
    const oldOut = path.join(profile, 'clip-studio-css-v2.mp4')
    await api('/export', { path: oldOut, settings })
    measured.preV3 = bounds(decode(['-ss', '0.5', '-i', oldOut]))
    assert.ok(measured.css.fill.width - measured.preV3.fill.width > tolerancePx.fill.width, JSON.stringify(measured))
    return measured
  })
  if (failures.length) throw new AggregateError(failures, 'Preview and export parity')
  return results
}

module.exports = { exportParity }
