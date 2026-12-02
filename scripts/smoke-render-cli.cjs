const assert = require('node:assert/strict')
const { execFile, execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')
const ffmpeg = require('ffmpeg-static')
const ffprobe = require('ffprobe-static').path

const run = promisify(execFile)
const runCli = async (args, tmp) => {
  let status = 0
  const { stdout, stderr } = await run(process.execPath, [path.join(__dirname, 'render.cjs'), ...args], {
    windowsHide: true, timeout: 45000, env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp }
  }).catch(error => {
    if (typeof error.code !== 'number') throw error
    status = error.code
    return error
  })
  assert.match(stdout, /^[^\r\n]+\r?\n$/)
  return { status, result: JSON.parse(stdout), stderr }
}

const ff = (...args) => execFileSync(ffmpeg, ['-v', 'error', ...args], { windowsHide: true })
const read = file => fs.readFile(file, 'utf8')
const absent = file => assert.rejects(fs.access(file), { code: 'ENOENT' })

async function renderCli({ app, page, profile, api }) {
  const tmp = path.join(profile, 'render-temp')
  await fs.mkdir(tmp)
  const video = path.join(profile, 'cli-video.mp4')
  const still = path.join(profile, 'cli-still.png')
  const audio = path.join(profile, 'cli-audio.wav')
  ff('-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=2', '-c:v', 'libx264', video)
  ff('-f', 'lavfi', '-i', 'color=yellow:size=80x60', '-frames:v', '1', '-threads', '1', still)
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', audio)
  const assets = []
  for (const file of [video, still, audio]) assets.push((await api('/import', { path: file })).asset)
  const [motion, image, sound] = assets
  const clip = (asset, start, length) => ({ id: `clip-${asset.id}`, assetId: asset.id, start, inPoint: 0, outPoint: length })
  const initial = (await api('/doc')).doc
  const doc = { ...initial, name: 'CLI render fixture', canvas: { width: 320, height: 240, fps: 24 }, assets, tracks: [
    { id: 'picture', kind: 'video', clips: [clip(motion, 0, 1.5), clip(image, 1.5, 0.5)] },
    { id: 'sound', kind: 'audio', clips: [{ ...clip(sound, 0, 2), volume: 1, muted: false }] },
    { id: 'fx', kind: 'effect', clips: [{ id: 'flash', start: 0.8, end: 1.1, effect: { type: 'flash', intensity: 0.5 } }] },
    { id: 'captions', kind: 'text', clips: [{
      id: 'wrapped-caption', start: 0.1, end: 1.9, text: 'Uno dos tres cuatro cinco seis siete ocho nueve', source: 'transcription',
      style: { fontFamily: 'Montserrat', fontSize: 22, color: '#FFFFFF', bold: true, italic: false, x: 0.5, y: 0.5, align: 'center', maxWidth: 0.33 }
    }] }
  ] }
  await api('/command', { force: true, commands: [{ op: 'setDoc', doc }] })
  const project = path.join(profile, 'headless.project.json')
  const out = path.join(profile, 'headless.mp4')
  const ui = path.join(profile, 'headless-reference-ui.mp4')
  const http = path.join(profile, 'headless-reference-http.mp4')
  await api('/save-project', { path: project })
  await app.evaluate(({ dialog }, out) => {
    const original = dialog.showSaveDialog
    globalThis.restoreRenderSmokeDialog = () => { dialog.showSaveDialog = original }
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: out })
  }, ui)
  try {
    await page.getByRole('button', { name: 'Exportar', exact: true }).click()
    const exportDialog = page.getByRole('dialog', { name: 'Exportar' })
    await exportDialog.getByRole('button', { name: 'Avanzado' }).click()
    await exportDialog.getByRole('combobox', { name: 'Codificación' }).selectOption('software')
    await exportDialog.getByRole('button', { name: 'Elegir destino y exportar', exact: true }).click()
    await page.getByRole('button', { name: 'Exportar', exact: true }).waitFor()
    const error = await page.getByRole('alert').allTextContents()
    assert.deepEqual(error, [], error.join('\n'))
    await fs.access(ui)
  } finally {
    await app.evaluate(() => globalThis.restoreRenderSmokeDialog())
  }
  await api('/export', { path: http, settings: { encoder: 'software', masterLimiter: true } })

  // A different, dirty edit remains open while the command renders the saved fixture.
  await api('/command', { op: 'setProjectName', name: 'Unsaved in the other editor' })
  const before = await api('/doc')
  const autosave = path.join(profile, 'autosave.json')
  for (let i = 0; i < 60; i++) {
    if (JSON.parse(await read(autosave)).doc.name === before.doc.name) break
    await delay(50)
  }
  const beforeAutosave = await read(autosave)
  const beforeBackup = await read(path.join(profile, 'autosave.backup.json'))
  const recovery = path.join(profile, 'project-recovery')
  // Compare published snapshots. The running editor can still be renaming
  // the atomic write's staging file when its autosave first becomes visible.
  const recoverySnapshots = async () => (await fs.readdir(recovery)).filter(name => name.endsWith('.json')).sort()
  const beforeRecovery = await recoverySnapshots()
  assert.equal(JSON.parse(beforeAutosave).dirty, true)
  assert.equal(JSON.parse(beforeAutosave).doc.name, before.doc.name)
  const rendered = await runCli(['--project', project, '--out', out, '--encoder', 'software', '--verify'], tmp)
  assert.equal(rendered.status, 0, `${JSON.stringify(rendered.result)}\n${rendered.stderr}`)
  assert.equal(rendered.result.ok, true)
  assert.equal(rendered.result.path, out)
  assert.equal(rendered.result.verification.valid, true)
  assert.equal(rendered.result.duration, 2)
  assert.deepEqual(rendered.result.verification.streams, { video: 1, audio: 1 })
  const after = await api('/doc')
  assert.equal(after.revision, before.revision)
  assert.deepEqual(after.doc, before.doc)
  assert.equal(await read(autosave), beforeAutosave)
  assert.equal(await read(path.join(profile, 'autosave.backup.json')), beforeBackup)
  assert.deepEqual(await recoverySnapshots(), beforeRecovery)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)

  const streamSignature = file => JSON.parse(execFileSync(ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration:stream=codec_name,codec_type,width,height,channels,r_frame_rate,duration',
    '-of', 'json', file
  ], { windowsHide: true, encoding: 'utf8' }))
  const hashes = file => ff('-i', file, '-map', '0:v', '-map', '0:a', '-f', 'framemd5', 'pipe:1').toString()
  const streamInfo = streamSignature(out)
  const decoded = hashes(out)
  for (const reference of [ui, http]) {
    assert.deepEqual(streamSignature(reference), streamInfo)
    assert.equal(hashes(reference), decoded)
  }

  const rangeOut = path.join(profile, 'headless-range.mp4')
  const range = await runCli(['--project', project, '--out', rangeOut, '--from', '0.5', '--to', '1.5',
    '--encoder', 'software', '--preset', 'ultrafast', '--crf', '21', '--fps', '20'], tmp)
  assert.equal(range.status, 0, range.stderr)
  assert.equal(range.result.duration, 1)
  assert.equal(streamSignature(rangeOut).streams[0].r_frame_rate, '20/1')
  const errorOutput = path.join(profile, 'should-not-export.mp4')
  for (const [name, content, expected] of [
    ['invalid-json', '{not json}', /not valid JSON/],
    ['invalid-document', '{}', /not a Video Editor project/],
    ['invalid-version', JSON.stringify({ ...doc, schemaVersion: 999 }), /version 999/],
    ['missing-media', JSON.stringify({ ...doc, assets: [{ ...motion, path: path.join(profile, 'missing.mp4') }, image, sound] }), /Media file not found.*missing\.mp4/]
  ]) {
    const file = path.join(profile, `${name}.json`)
    await fs.writeFile(file, content)
    const failure = await runCli(['--project', file, '--out', errorOutput], tmp)
    assert.equal(failure.status, 1, failure.stderr)
    assert.equal(failure.result.ok, false)
    assert.match(failure.result.error, expected)
    await absent(errorOutput)
  }
  await cancelRender(profile, tmp, { ...doc, tracks: [ { id: 'picture', kind: 'video', clips: [clip(image, 0, 120)] } ] })
  assert.deepEqual(await fs.readdir(tmp), [])
  return { rendered: rendered.result, ranged: range.result, identicalDecodedFrames: decoded.split('\n').filter(line => line.startsWith('0,')).length,
    concurrentDirtyEditorIntact: true, canceled: true, rejectedInputs: 4 }
}

async function cancelRender(profile, tmp, doc) {
  const project = path.join(profile, 'headless-cancel.json')
  const out = path.join(profile, 'headless-cancel.mp4')
  await fs.writeFile(project, JSON.stringify(doc))
  await fs.writeFile(out, 'previous output')
  const name = `ve-smoke-cancel-${randomUUID().slice(0, 8)}`
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), name)
  let connection
  const server = net.createServer(socket => { connection = socket })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipe, resolve) })
  const env = { ...process.env, VIDEO_EDITOR_RENDER_CANCEL_PIPE: pipe, TEMP: tmp, TMP: tmp, TMPDIR: tmp }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require('electron'), [path.join(__dirname, '..'), '--render', '--project', project,
    '--out', out, '--encoder', 'software', '--preset', 'veryslow'], { env, windowsHide: true })
  let stderr = ''
  let stdout = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
  const partials = async () => (await fs.readdir(profile)).filter(name => name.startsWith('.headless-cancel.mp4.'))
  try {
    for (let i = 0; i < 300 && !(await partials()).length && child.exitCode === null; i++) await delay(25)
    assert.ok((await partials()).length, stderr)
  } finally {
    connection?.destroy()
    server.close()
    const forcedExit = setTimeout(() => child.kill(), 10000)
    try { assert.equal(await done, 130, stderr) }
    finally { clearTimeout(forcedExit) }
  }
  assert.equal(JSON.parse(stdout).ok, false)
  assert.deepEqual(await partials(), [])
  assert.equal(await read(out), 'previous output')
}

module.exports = { renderCli }
