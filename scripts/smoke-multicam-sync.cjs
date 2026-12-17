// Run after npm run build. Set VIDEO_EDITOR_SMOKE_KEEP=1 to keep screenshots.
const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright')
const { smokePort, withSmokeProfile } = require('./smoke-profile.cjs')

const ffmpeg = (...args) => execFileSync(require('ffmpeg-static'), ['-v', 'error', ...args], { windowsHide: true })

async function smoke(profile) {
  const sound = 'aevalsrc=sin(2*PI*410*t)*(0.2+0.14*sin(3*t*t)+0.05*cos(17*t)):s=48000:d=9'
  const assets = []
  const tracks = []
  for (const [id, color, audio] of [['A', 'red', sound], ['B', 'blue', 'anullsrc=r=48000:cl=mono:d=9']]) {
    const file = path.join(profile, id + '.mp4')
    ffmpeg('-f', 'lavfi', '-i', 'color=c=' + color + ':s=320x180:r=30:d=9', '-f', 'lavfi', '-i', audio,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', file)
    assets.push({ id, name: id + '.mp4', type: 'video', path: file, hasAudio: true, duration: 9, width: 320, height: 180 })
    const start = id === 'A' ? 0.2 : 1
    tracks.push({ id: 'video-' + id, kind: 'video', clips: [
      { id, assetId: id, start: 0, inPoint: start, outPoint: start + 7, ...(id === 'B' && { linkId: 'pair', muted: true }) }
    ] })
  }
  // B's embedded stream is silent. Only the linked, independently trimmed mic can match A.
  const mic = path.join(profile, 'mic.wav')
  ffmpeg('-f', 'lavfi', '-i', sound, '-af', 'adelay=700,volume=0.3', mic)
  assets.push({ id: 'mic', name: 'mic.wav', path: mic, type: 'audio', hasAudio: true, duration: 9.7 })
  tracks.push({ id: 'audio', kind: 'audio', clips: [
    { id: 'sound', assetId: 'mic', linkId: 'pair', start: 0, inPoint: 0.5, outPoint: 7.5, muted: false, volume: 1 }
  ] })
  const doc = { schemaVersion: 3, id: 'sync', name: 'Sincronía', canvas: { width: 320, height: 180, fps: 30 }, assets, tracks }
  const port = await smokePort()
  const env = { ...process.env, VIDEO_EDITOR_SMOKE_PROFILE: profile, VIDEO_EDITOR_AGENT_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, 'smoke-launch.cjs')], env })
  const api = async body => {
    const response = await fetch('http://127.0.0.1:' + port + (body ? '/command' : '/doc'), body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result.error))
    return result
  }
  const errors = []
  try {
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
    const page = await app.firstWindow()
    page.setDefaultTimeout(10000)
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('#timeline').waitFor()
    const root = page.locator('#multicam-monitor')
    const analyze = root.getByRole('button', { name: 'Sincronizar por sonido' })
    const confirm = root.getByRole('button', { name: 'Recortar y agrupar' })
    const second = root.getByRole('spinbutton', { name: /cámara 2/ })
    const select = async () => {
      await api({ op: 'setDoc', doc, force: true })
      await page.locator('[data-clip-id="A"]').click({ position: { x: 80, y: 15 } })
      await page.locator('[data-clip-id="B"]').click({ position: { x: 80, y: 15 }, modifiers: ['Control'] })
      await page.keyboard.press('Alt+6')
      await analyze.waitFor()
    }
    const propose = async () => {
      await analyze.click()
      await root.getByText(/Confianza \d+ %/).waitFor()
      assert.equal(Number(await second.inputValue()), 0.4)
    }
    await select()
    const before = await api()
    await root.getByRole('checkbox').check()
    await second.fill('-0.2')
    // Click on the first DOM update, before FFmpeg can finish on a fast host.
    await root.evaluate(node => {
      const observer = new MutationObserver(() => {
        const cancel = Array.from(node.querySelectorAll('button')).find(b => b.textContent.includes('Cancelar análisis'))
        if (cancel) {
          observer.disconnect()
          // React reuses the button. Wait until the original click has returned.
          setTimeout(() => {
            cancel.click()
            node.dataset.cancelTest = 'done'
          }, 0)
        }
      })
      observer.observe(node, { subtree: true, childList: true, characterData: true })
    })
    await analyze.focus()
    await page.keyboard.press('Enter')
    await page.locator('#multicam-monitor[data-cancel-test="done"]').waitFor()
    await analyze.waitFor()
    assert.equal(await second.inputValue(), '-0.2')
    await propose()
    await root.getByRole('button', { name: 'Descartar propuesta' }).click()
    assert.equal(await second.inputValue(), '-0.2')
    await propose()
    assert.deepEqual(await api(), before)

    // A concurrent edit invalidates even a completed proposal.
    await api({ op: 'setProjectName', name: 'Proyecto actualizado' })
    await root.getByText(/Cambió el proyecto/).waitFor()
    assert.ok(await confirm.isDisabled())
    assert.equal(await second.inputValue(), '-0.2')
    const changed = await api()
    await propose()
    await page.evaluate(require('axe-core').source)
    for (const [width, height] of [[1366, 768], [1024, 640]]) {
      await app.evaluate(({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))
        win.unmaximize()
        win.setContentSize(w, h)
      }, [width, height])
      await page.setViewportSize({ width, height })
      await root.getByText(/Confianza/).scrollIntoViewIfNeeded()
      const stats = await root.evaluate(async node => {
        const { violations } = await window.axe.run(node, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })
        return { errors: violations.map(v => [v.id, v.nodes.map(n => n.failureSummary)]), overflow: node.scrollWidth - node.clientWidth }
      })
      assert.deepEqual(stats.errors, [])
      assert.ok(stats.overflow <= 1)
      if (process.env.VIDEO_EDITOR_SMOKE_KEEP === '1') await page.screenshot({ path: path.join(profile, 'sync-' + width + '.png') })
    }
    await second.fill('0.45')
    assert.deepEqual(await api(), changed)
    await confirm.click()
    await root.getByText(/Cámara 1 en programa/).waitFor()
    const grouped = (await api()).doc.tracks.map(track => track.clips[0])
    assert.deepEqual(grouped.map(clip => clip.inPoint), [0.2, 1.45, 0.95])
    assert.deepEqual(grouped[1].multicam, grouped[2].multicam)
    await page.keyboard.press('Control+z')
    assert.deepEqual((await api()).doc, changed.doc)

    tracks[2].clips[0].assetId = 'B'
    await select()
    const silent = await api()
    await analyze.click()
    await root.getByText(/Audio insuficiente o en silencio/).waitFor()
    assert.deepEqual(await api(), silent)
    assert.ok(await confirm.isEnabled())
    assert.deepEqual(errors, [])
    console.log('OK: sound sync +0.40 s, linked mic, cancel, stale result, editable offsets, undo, silence, 2 layouts + axe.')
  } finally {
    await app.close()
  }
}
withSmokeProfile('video-editor-sync-', smoke).catch(error => { console.error(error); process.exitCode = 1 })
