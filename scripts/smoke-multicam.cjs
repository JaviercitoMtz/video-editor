// Run after npm run build. VIDEO_EDITOR_SMOKE_KEEP=1 preserves screenshots and the MP4.
const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright')
const { smokePort, withSmokeProfile } = require('./smoke-profile.cjs')

const ffmpeg = args => execFileSync(require('ffmpeg-static'), ['-v', 'error', ...args], { windowsHide: true })
const monitor = '#multicam-monitor'
const program = 'canvas[aria-label="Imagen del programa"]'

async function smoke(profile) {
  const assets = []
  const tracks = []
  for (const [id, color, frequency, speed] of [['A', 'red', 440, 1], ['B', 'blue', 880, 2]]) {
    const file = path.join(profile, id + '.mp4')
    // Keep the centre pixel constant for program/MP4 checks. A blinking strip
    // and a time-dependent colour change make frozen thumbnails detectable.
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=' + color + ':s=320x180:r=30:d=15',
      '-f', 'lavfi', '-i', 'sine=frequency=' + frequency + ':sample_rate=48000:duration=15',
      '-vf', "drawbox=x=0:y=0:w=80:h=80:color=white:t=fill:enable='gte(t,4)',drawbox=x=0:y=150:w=320:h=30:color=black:t=fill:enable='lt(mod(t,1),0.5)'",
      '-g', '15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', file])
    assets.push({ id, name: id + '.mp4', type: 'video', path: file, hasAudio: true, duration: 15, width: 320, height: 180 })
    const clip = { id, assetId: id, start: 0, inPoint: speed, outPoint: 7 * speed, speed, linkId: 'pair-' + id }
    tracks.push({ id: 'video-' + id, kind: 'video', clips: [{ ...clip, muted: true }] })
    tracks.push({ id: 'audio-' + id, kind: 'audio', clips: [{ ...clip, id: 'mic-' + id, muted: false, volume: 0.3 }] })
  }
  const doc = { schemaVersion: 3, id: 'multicam', name: 'Dos cámaras', canvas: { width: 320, height: 180, fps: 30 }, assets, tracks }
  const port = await smokePort()
  const env = { ...process.env, VIDEO_EDITOR_SMOKE_PROFILE: profile, VIDEO_EDITOR_AGENT_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, 'smoke-launch.cjs')], env })
  const api = async (route, body) => {
    const response = await fetch('http://127.0.0.1:' + port + route, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result.error))
    return result
  }
  const cmd = body => api('/command', body)
  const seek = t => cmd({ op: 'setPlayhead', t })
  const errors = []
  try {
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
    const page = await app.firstWindow()
    page.setDefaultTimeout(10000)
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('#timeline').waitFor()
    const root = page.locator(monitor)
    const camera = angle => root.getByRole('button', { name: new RegExp('^Cámara ' + angle + ',') })
    const waitActive = angle => root.locator('button[aria-pressed="true"]').filter({ hasText: angle + '' }).waitFor()
    const waitProgram = channel => page.waitForFunction(([selector, channel]) => {
      const frame = document.querySelector(selector)
      const pixel = frame.getContext('2d').getImageData(160, 90, 1, 1).data
      return pixel[channel] > 190 && pixel[2 - channel] < 60
    }, [program, channel])
    const checkSources = async t => {
      await page.waitForFunction(([selector, t]) => {
        const videos = Array.from(document.querySelectorAll(selector + ' video'))
        return videos.length === 2 && videos.every((v, i) => v.readyState >= 2 && !v.seeking &&
          v.paused && v.muted && v.volume === 0 && Math.abs(v.currentTime - (1 + t) * (i + 1)) < 0.01)
      }, [monitor, t])
      const patches = await root.locator('video').evaluateAll(videos => videos.map(video => {
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')
        ctx.drawImage(video, 0, 0)
        return ctx.getImageData(35, 35, 1, 1).data[1] > 150
      }))
      assert.deepEqual(patches, [1 + t >= 4, 2 + 2 * t >= 4])
    }
    const size = async (width, height) => {
      await app.evaluate(({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))
        win.unmaximize()
        win.setContentSize(w, h)
      }, [width, height])
      await page.setViewportSize({ width, height })
      await page.keyboard.press('Alt+6')
      await root.waitFor()
    }
    await cmd({ op: 'setDoc', doc, force: true })
    await seek(0.5)
    await page.locator('[data-clip-id="A"]').click({ position: { x: 80, y: 15 } })
    await page.locator('[data-clip-id="B"]').click({ position: { x: 80, y: 15 }, modifiers: ['Control'] })
    await size(1366, 768)
    const trim = root.getByRole('checkbox')
    await trim.check()
    const offset = root.getByRole('spinbutton').last()
    await offset.fill('0.5')
    await offset.press('2')
    assert.ok(!(await api('/doc')).doc.tracks[0].clips[0].multicam)
    await trim.uncheck()
    await root.getByRole('button', { name: 'Crear multicámara' }).click()
    await waitActive(1)
    const grouped = await api('/doc')
    await checkSources(0.5)
    await waitProgram(0)
    await seek(1.5)
    await checkSources(1.5)
    await camera(2).click()
    await waitActive(2)
    await waitProgram(2)
    const cut = await api('/doc')
    assert.ok(cut.doc.tracks.every(track => track.clips.length === 2))
    await page.keyboard.press('Control+z')
    await waitActive(1)
    assert.deepEqual((await api('/doc')).doc, grouped.doc)
    await page.keyboard.press('Control+y')
    await waitActive(2)
    await seek(0.5)
    await waitActive(1)
    await checkSources(0.5)
    await seek(3.25)
    await waitActive(2)
    await checkSources(3.25)
    await root.focus()
    await page.keyboard.press('Space')
    await page.waitForFunction(selector => [...document.querySelectorAll(selector + ' video')].every((v, i) =>
      !v.paused && v.playbackRate === i + 1 && v.currentTime > 4.45 * (i + 1)), monitor)
    await page.keyboard.press('1')
    await waitActive(1)
    await page.keyboard.press('Space')
    const live = await api('/doc')
    assert.ok(live.playhead > 3.25 && live.playhead < 5.7)
    for (const track of live.doc.tracks) {
      assert.deepEqual(track.clips.map(c => c.multicam.active), track.id.endsWith('A') ? [true, false, true] : [false, true, false])
    }
    await seek(2)
    await waitProgram(2)
    await waitActive(2)
    await checkSources(2)
    await page.evaluate(require('axe-core').source)
    for (const [w, h] of [[1366, 768], [1024, 640]]) {
      await size(w, h)
      await waitActive(2)
      const stats = await root.evaluate(async node => {
        const { violations } = await window.axe.run(node, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })
        return { errors: violations.map(v => [v.id, v.nodes.map(n => n.failureSummary)]), overflow: node.scrollWidth - node.clientWidth,
          widths: Array.from(node.querySelectorAll('video'), v => v.getBoundingClientRect().width) }
      })
      assert.deepEqual(stats.errors, [])
      assert.ok(stats.overflow <= 1 && stats.widths.length === 2 && stats.widths.every(x => x > 60), JSON.stringify(stats))
      if (process.env.VIDEO_EDITOR_SMOKE_KEEP === '1') await page.screenshot({ path: path.join(profile, 'multicam-' + w + '.png') })
    }
    await seek(5.5)
    await waitActive(1)
    await waitProgram(0)
    const handles = await root.locator('video').elementHandles()
    await page.keyboard.press('Alt+1')
    await root.waitFor({ state: 'detached' })
    for (const handle of handles) assert.ok(await handle.evaluate(v => !v.hasAttribute('src') && v.paused))
    const out = path.join(profile, 'programa.mp4')
    await api('/export', { path: out, settings: { encoder: 'software', crf: 18, fps: 30 } })
    const { streams } = JSON.parse(execFileSync(require('ffprobe-static').path,
      ['-v', 'error', '-show_streams', '-of', 'json', out], { windowsHide: true, encoding: 'utf8' }))
    assert.equal(Number(streams.find(s => s.codec_type === 'video').nb_frames), 180)
    assert.ok(Math.abs(Number(streams.find(s => s.codec_type === 'audio').duration) - 6) < 0.08)
    for (const [t, channel, tone] of [[0.5, 0, 440], [2, 2, 880], [5.5, 0, 440]]) {
      const frame = ffmpeg(['-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'crop=2:2:160:90', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
      assert.ok(frame[channel] > 190 && frame[2 - channel] < 60, 'Program pixel at ' + t + ' s: ' + [...frame])
      const sound = ffmpeg(['-ss', String(t), '-i', out, '-t', '0.2', '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'])
      let crossings = 0
      for (let i = 2; i < sound.length; i += 2) if (sound.readInt16LE(i - 2) < 0 && sound.readInt16LE(i) >= 0) crossings++
      assert.ok(Math.abs(crossings * 5 - tone) < 30, 'Audio at ' + t + ' s: ' + crossings * 5 + ' Hz')
    }
    assert.deepEqual(errors, [])
    console.log('OK: multicam sync, keyboard and click, undo/redo, 2 layouts + axe, decoder cleanup, 180 frames, A/B/A video and audio.')
  } finally {
    await app.close()
  }
}
withSmokeProfile('video-editor-multicam-', smoke).catch(error => { console.error(error); process.exitCode = 1 })
