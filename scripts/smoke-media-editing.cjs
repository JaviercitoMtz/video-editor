// Run after npm run build. Exercise the media bin and timeline through Electron.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright')
const { smokePort, withSmokeProfile } = require('./smoke-profile.cjs')

async function smoke(profile) {
  const files = []
  function generate(name, args) {
    const file = path.join(profile, name)
    execFileSync(require('ffmpeg-static'), ['-v', 'error', ...args, file], { windowsHide: true })
    files.push(file)
  }
  for (const name of ['photo.jpg', 'large.png', 'still.webp', 'animation.gif', 'bitmap.bmp', 'animation.webp']) {
    const size = name === 'large.png' ? '4800x3200' : '160x96'
    const animated = name.startsWith('animation')
    generate(name, ['-f', 'lavfi', '-i', 'testsrc2=s=' + size + ':r=4', '-frames:v', animated ? '3' : '1',
      ...(name === 'animation.webp' ? ['-c:v', 'libwebp_anim'] : [])])
  }
  generate('song.wav', ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '1680'])

  const port = await smokePort()
  const env = { ...process.env, VIDEO_EDITOR_SMOKE_PROFILE: profile, VIDEO_EDITOR_AGENT_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, 'smoke-launch.cjs')], env })
  const api = async (route, body) => {
    const response = await fetch('http://127.0.0.1:' + port + route, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const cmd = body => api('/command', body)
  const doc = async () => (await api('/doc')).doc
  try {
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
    const page = await app.firstWindow()
    await page.locator('#timeline').waitFor()
    await app.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files })
    }, files)
    await page.getByRole('button', { name: 'Importar', exact: true }).click()
    const card = name => page.getByRole('button', { name: new RegExp('^' + name + ',') })
    for (const file of files.slice(0, 6)) {
      const button = card(path.basename(file))
      await button.scrollIntoViewIfNeeded()
      const img = button.locator('img')
      await img.evaluate(img => img.decode())
      assert.ok((await img.getAttribute('src')).startsWith('media://'))
      assert.equal(await button.getAttribute('title'), path.basename(file))
    }
    const project = await doc()
    const photo = project.assets.find(a => a.name === 'photo.jpg')
    const song = project.assets.find(a => a.name === 'song.wav')
    const track = (id, kind, clips = [], extra = {}) => ({ id, name: id, kind, clips, ...extra })
    const base = { id: 'base-clip', assetId: photo.id, start: 0, inPoint: 0, outPoint: 1080 }
    const short = { id: 'short', assetId: photo.id, start: 1, inPoint: 0, outPoint: 0.08 }
    const neighbor = { ...short, id: 'neighbor', start: 2 }
    const audio = { id: 'voice', assetId: song.id, start: 52, inPoint: 0, outPoint: 2 }
    const tracks = [track('Base', 'video', [base]), track('Imágenes', 'video'), track('Superior', 'video'),
      track('Voz', 'audio', [audio]), track('Texto', 'text')]
    await cmd({ op: 'setDoc', force: true, doc: { ...project, tracks, snap: { ...project.snap, enabled: false } } })
    await cmd({ op: 'setPlayhead', t: 3 })
    const lane = id => page.locator('[data-timeline-track-id="' + id + '"]')
    await lane('Imágenes').locator('[data-track-header] input').click()
    await card('photo.jpg').dblclick()
    let edited = await doc()
    assert.deepEqual(edited.tracks[0].clips, [base])
    assert.deepEqual(edited.tracks[1].clips.map(c => [c.assetId, c.start]), [[photo.id, 3]])
    await card('song.wav').dblclick()
    edited = await doc()
    assert.deepEqual(edited.tracks.find(t => t.id === 'Voz').clips, [audio])
    assert.equal(edited.tracks.find(t => t.kind === 'audio' && t.id !== 'Voz').clips[0].start, 3)
    assert.deepEqual(edited.tracks[0].clips, [base])

    // The Agent API still resolves an occupied explicit track in time.
    const apiAdd = await cmd({ op: 'addMedia', assetId: photo.id, at: 3, trackId: 'Base' })
    assert.equal(apiAdd.commandResults[0].reason, 'relocated_to_free_slot')
    assert.equal(apiAdd.commandResults[0].trackId, 'Base')
    assert.equal(apiAdd.commandResults[0].start, 1080)
    await cmd({ op: 'undo' })

    // Cross-type drag: the text lane is closest to the uppermost video layer.
    const source = card('photo.jpg')
    await source.scrollIntoViewIfNeeded()
    const box = await source.boundingBox()
    const dest = await lane('Texto').getByRole('list').boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + 15)
    await page.mouse.down()
    await page.mouse.move(dest.x + 80, dest.y + 20, { steps: 12 })
    await page.mouse.move(dest.x + 81, dest.y + 20)
    await lane('Superior').locator('[data-drop-target]').waitFor()
    await page.mouse.up()
    assert.equal((await doc()).tracks.find(t => t.id === 'Superior').clips[0].assetId, photo.id)

    await cmd({ op: 'setDoc', force: true, doc: { ...project, snap: { ...project.snap, enabled: false },
      tracks: [tracks[0], track('Imágenes', 'video', [short, neighbor]), ...tracks.slice(3)] } })
    await cmd({ op: 'select', clipId: short.id })
    const handle = page.locator('[data-clip-id="short"] [data-trim-handle="out"]')
    const grip = await handle.boundingBox()
    const clipBox = await page.locator('[data-clip-id="short"]').boundingBox()
    assert.ok(clipBox.width <= 9 && grip.width >= 16 && grip.height > 0)
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 + 160, grip.y + grip.height / 2, { steps: 8 })
    await page.mouse.up()
    const trimmed = (await doc()).tracks[1].clips[0]
    assert.equal(trimmed.start + trimmed.outPoint - trimmed.inPoint, 2)
    await page.locator('[role="status"][aria-live="polite"]').filter({ hasText: 'Recorte limitado: hay un clip vecino en esa pista.' }).waitFor()
    await cmd({ op: 'undo' })
    assert.equal((await doc()).tracks[1].clips[0].outPoint, short.outPoint)

    const broken = path.join(profile, 'broken.jpg')
    await fs.writeFile(broken, 'invalid image')
    await cmd({ op: 'addAsset', asset: { ...photo, id: 'broken', name: 'broken.jpg', path: broken } })
    await card('broken.jpg').scrollIntoViewIfNeeded()
    await card('broken.jpg').getByText('Miniatura no disponible').waitFor()
    console.log('OK: 6 native image thumbnails, failed thumbnail, track targeting, drag preview, 28 min music, API relocation, narrow trim + limit and undo.')
  } finally {
    await app.close()
  }
}

withSmokeProfile('video-editor-media-edit-', smoke).catch(error => { console.error(error); process.exitCode = 1 })
