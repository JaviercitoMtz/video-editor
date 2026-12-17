// After npm run build, or point VIDEO_EDITOR_SMOKE_BUILD at a temporary build.
// VIDEO_EDITOR_SMOKE_KEEP=1 retains the isolated synthetic project and screenshots.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright')
const { smokePort, withSmokeProfile } = require('./smoke-profile.cjs')
const ffmpeg = args => execFileSync(require('ffmpeg-static'), ['-v', 'error', ...args], { windowsHide: true })

function rms(file, t) {
  const sound = ffmpeg(['-ss', String(t), '-i', file, '-t', '0.4', '-vn', '-ar', '16000', '-ac', '1', '-f', 'f32le', 'pipe:1'])
  let sum = 0
  for (let i = 0; i < sound.length; i += 4) sum += sound.readFloatLE(i) ** 2
  return Math.sqrt(sum * 4 / sound.length)
}

async function smoke(profile) {
  const source = path.join(profile, 'fuente.mp4')
  const cube = path.join(profile, 'rojo a azul.cube')
  const preview = path.join(profile, 'muestra.mp4')
  const final = path.join(profile, 'final.mp4')
  ffmpeg(['-f', 'lavfi', '-i', 'color=red:s=320x180:r=30:d=10',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=10',
    '-vf', "drawgrid=w=64:h=36:t=2:c=white@0.4,drawbox=x=0:y=0:w=64:h=36:c=white:t=fill:enable='gte(t,4)'",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', source])
  fs.writeFileSync(cube, 'LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n')
  const clip = { id: 'V', assetId: 'A', start: 0, inPoint: 0, outPoint: 10 }
  const doc = {
    schemaVersion: 3, id: 'test-reference', name: 'Prueba del visor',
    canvas: { width: 320, height: 180, fps: 30 },
    assets: [{ id: 'A', path: source, type: 'video', name: 'Fuente', hasAudio: true, duration: 10, width: 320, height: 180 }],
    tracks: [
      { kind: 'video', id: 'video', clips: [{ ...clip, muted: true, adjust: { lutPath: cube },
        stabilization: { enabled: true, strength: 0.3, smoothing: 0.5 } }] },
      { kind: 'audio', id: 'voz', clips: [{ ...clip, id: 'voz', muted: false, volume: 1, audio: {
        normalize: true, targetLufs: -14, equalizer: { low: -2, mid: 4, high: -3 },
        compressor: { enabled: true, thresholdDb: -24, ratio: 3, attackMs: 10, releaseMs: 150, makeupDb: 2 }
      } }] }
    ]
  }
  const port = await smokePort()
  const env = { ...process.env, VIDEO_EDITOR_SMOKE_PROFILE: profile, VIDEO_EDITOR_AGENT_PORT: String(port),
    TMP: profile, TEMP: profile, TMPDIR: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  let launcher = path.join(__dirname, 'smoke-launch.cjs')
  if (env.VIDEO_EDITOR_SMOKE_BUILD) {
    launcher = path.join(profile, 'launch.cjs')
    // Electron resolves externals relative to the build, ignoring NODE_PATH.
    // Fail here instead of leaving an invisible module-not-found dialog.
    require.resolve('ffmpeg-static', { paths: [path.resolve(env.VIDEO_EDITOR_SMOKE_BUILD)] })
    fs.writeFileSync(launcher, "require('electron').app.setPath('userData', process.env.VIDEO_EDITOR_SMOKE_PROFILE)\n" +
      'require(' + JSON.stringify(path.resolve(env.VIDEO_EDITOR_SMOKE_BUILD, 'main/index.js')) + ')')
  }
  const app = await _electron.launch({ executablePath: require('electron'), args: [launcher], env })
  const api = async (route, body) => {
    const result = await fetch('http://127.0.0.1:' + port + route, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    const json = await result.json()
    assert.equal(result.status, 200, json.error)
    return json
  }
  const command = cmd => api('/command', cmd)
  const seek = t => command({ op: 'setPlayhead', t })
  const errors = []
  const clean = () => assert.deepEqual(fs.readdirSync(profile).filter(f => f.startsWith('video-editor-test-mp4-')), [])
  try {
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('#timeline').waitFor()
    await page.evaluate(() => localStorage.setItem('editor.exportSettings', JSON.stringify({ encoder: 'software' })))
    const viewer = page.getByRole('main', { name: 'Visor' })
    const launch = viewer.getByRole('button', { name: 'Probar MP4' })
    const dialog = page.getByRole('dialog', { name: 'Prueba del MP4' })
    const video = dialog.locator('video')
    const slider = dialog.getByRole('slider', { name: 'Tiempo del montaje' })
    const ready = async () => {
      await dialog.locator('video, [role=alert]').waitFor({ timeout: 45000 })
      assert.equal(await dialog.getByRole('alert').count(), 0, await dialog.innerText())
      await page.waitForFunction(() => document.querySelector('[role=dialog] video')?.readyState >= 2)
    }
    const size = async (width, height) => {
      await app.evaluate(({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows()[0]
        win.unmaximize()
        win.setContentSize(w, h)
      }, [width, height])
      await page.setViewportSize({ width, height })
    }
    const shot = async name => {
      if (env.VIDEO_EDITOR_SMOKE_KEEP === '1') await page.screenshot({ path: path.join(profile, name + '.png') })
    }
    await size(1024, 640)
    await command({ op: 'setDoc', doc, force: true })
    const forbidden = path.join(profile, 'other.cube')
    fs.copyFileSync(cube, forbidden)
    const checked = await page.evaluate(async ({ doc, forbidden }) => {
      const bad = await window.api.renderReference(doc, { id: 'bad-range', range: { start: -1, end: 2 } })
      doc.tracks[0].clips[0].adjust.lutPath = forbidden
      const privateFile = await window.api.renderReference(doc, { id: 'private', range: { start: 1, end: 2 } })
      const read = await window.api.previewCube(forbidden).catch(() => null)
      return Boolean(bad.error && privateFile.error && !read)
    }, { doc, forbidden })
    assert.ok(checked, 'Privileged preview accepted an unapproved path or invalid interval')
    await seek(2)
    await page.waitForFunction(() => {
      const ctx = document.querySelector('canvas[aria-label="Imagen del programa"]').getContext('2d')
      const pixel = ctx.getImageData(160, 90, 1, 1).data
      return (pixel[2] > 190 && pixel[0] < 50) || document.body.innerText.includes('Visor sin LUT')
    })
    await page.waitForTimeout(400)
    const fast = await viewer.locator('canvas[aria-label="Imagen del programa"]').evaluate(c =>
      [...c.getContext('2d').getImageData(160, 90, 1, 1).data])
    const missing = await viewer.getByText(/Visor sin LUT/).count()
    assert.ok(missing || (fast[2] > 190 && fast[0] < 50), JSON.stringify(fast))
    console.log('Visor rápido RGB', fast, 'aviso de LUT omitida', missing)
    await shot('visor-1024')
    const marks = page.getByRole('group', { name: 'Entrada y salida' })
    await marks.getByRole('button', { name: 'Entrada', exact: true }).click()
    await seek(6)
    await marks.getByRole('button', { name: 'Salida', exact: true }).click()
    await seek(3)
    const before = await api('/doc')
    await viewer.getByRole('button', { name: 'Reproducir', exact: true }).click()
    await launch.click()
    await dialog.getByRole('button', { name: 'Cancelar prueba' }).click()
    await launch.click()
    await ready()
    await page.waitForFunction(() => {
      const v = document.querySelector('[role=dialog] video')
      return !v.paused && !v.muted && v.currentTime > 0.1
    })
    await dialog.getByRole('button', { name: 'Pausar prueba' }).click()
    assert.equal(await viewer.getByRole('button', { name: 'Reproducir', exact: true }).count(), 1)
    assert.equal(await slider.getAttribute('min'), '2')
    assert.equal(await slider.getAttribute('max'), '6')
    clean()
    const bytes = await video.evaluate(async v => {
      if (!v.src.startsWith('blob:')) throw Error('La prueba no usa una URL local temporal')
      return [...new Uint8Array(await (await fetch(v.src)).arrayBuffer())]
    })
    fs.writeFileSync(preview, Buffer.from(bytes))
    const streams = JSON.parse(execFileSync(require('ffprobe-static').path,
      ['-v', 'error', '-show_streams', '-of', 'json', preview], { windowsHide: true })).streams
    assert.equal(Number(streams.find(s => s.codec_type === 'video').nb_frames), 120)
    assert.ok(Math.abs(Number(streams.find(s => s.codec_type === 'audio').duration) - 4) < 0.08)
    await slider.press('Home')
    await slider.press('ArrowRight')
    await page.waitForFunction(() => {
      const v = document.querySelector('[role=dialog] video')
      return v.paused && !v.seeking && Math.abs(v.currentTime - 1 / 30) < 0.01
    })
    assert.ok(Math.abs((await api('/doc')).playhead - 2 - 1 / 30) < 0.01)
    await seek(4.5)
    await page.waitForFunction(() => {
      const v = document.querySelector('[role=dialog] video')
      return v.paused && !v.seeking && Math.abs(v.currentTime - 2.5) < 0.01
    })
    const rgb = await video.evaluate(v => {
      const c = document.createElement('canvas').getContext('2d')
      c.drawImage(v, 0, 0)
      return [...c.getImageData(160, 90, 1, 1).data]
    })
    assert.ok(rgb[2] > 190 && rgb[0] < 50, JSON.stringify(rgb))
    await page.evaluate(require('axe-core').source)
    for (const [w, h] of [[1024, 640], [1366, 768]]) {
      await size(w, h)
      await shot('mp4-' + w)
      const stats = await dialog.evaluate(async root => {
        const { violations } = await window.axe.run(root, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })
        return { issues: violations.map(v => [v.id, v.nodes.map(n => n.failureSummary)]),
          overflow: Array.from(root.querySelectorAll('button, input, video')).some(node => {
            const rect = node.getBoundingClientRect()
            const bounds = root.getBoundingClientRect()
            return rect.left < bounds.left || rect.right > bounds.right || rect.bottom > bounds.bottom
          }) }
      })
      assert.deepEqual(stats, { issues: [], overflow: false })
    }
    await api('/export', { path: final, settings: { encoder: 'software', crf: 23, encodePreset: 'veryfast', masterLimiter: true } })
    const level = rms(preview, 1)
    const exported = rms(final, 3)
    assert.ok(level > 0.1 && Math.abs(level - exported) < 0.01, JSON.stringify({ level, exported }))
    const frame = ffmpeg(['-ss', '4.5', '-i', final, '-frames:v', '1', '-vf', 'crop=2:2:160:90', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
    assert.ok(Math.abs(frame[2] - rgb[2]) < 12)
    assert.equal((await api('/doc')).revision, before.revision)
    await command({ op: 'update', clipId: 'V', patch: { opacity: 0.6 } })
    await dialog.getByRole('alert').filter({ hasText: /Cambió el montaje/ }).waitFor()
    assert.equal(await video.count(), 0)
    await dialog.getByRole('button', { name: 'Volver a intentar' }).click()
    await ready()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    const nested = structuredClone(doc)
    nested.sequences = [{ id: 'section', name: 'Toma interior' }]
    nested.tracks.push({ id: 'inside', kind: 'video', locked: true, clips: [
      { ...clip, id: 'inside', sequenceId: 'section', muted: true, outPoint: 3 }
    ] })
    await command({ op: 'setDoc', doc: nested, force: true })
    await page.getByRole('button', { name: 'Avanzado', exact: true }).click()
    await page.getByRole('combobox', { name: 'Secuencia que se ve' }).selectOption('section')
    await page.keyboard.press('Escape')
    assert.equal((await api('/doc')).activeSequenceId, 'section')
    await launch.click()
    await ready()
    assert.equal(await slider.getAttribute('max'), '3')
    const red = await video.evaluate(v => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(v, 0, 0)
      return ctx.getImageData(160, 90, 1, 1).data[0]
    })
    assert.ok(red > 190, 'La prueba incluyó el color de otra secuencia')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await launch.click()
    await dialog.getByRole('progressbar').waitFor()
    assert.deepEqual(errors, [])
    console.log('OK: LUT, deshake, EQ, compresión y normalización, 120 cuadros, I/O 2–6 s, pausa, búsqueda, cancelación, descarte y reintento, secuencia anidada, IPC, dos tamaños y axe.', { rgb, level, exported })
  } finally { await app.close() }
  clean()
}

withSmokeProfile('editor-prueba-', smoke).catch(error => { console.error(error); process.exitCode = 1 })
