// Optional real corpus. Reads Clip Studio media and writes projects to temp.
const { _electron } = require('playwright')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const ffprobe = require('ffprobe-static').path
const { withSmokeProfile, smokePort } = require('./smoke-profile.cjs')

async function main() {
  const root = process.env.VIDEO_EDITOR_REEL_CORPUS
  if (!root) {
    console.log(JSON.stringify({ skipped: true, reason: 'Set VIDEO_EDITOR_REEL_CORPUS to a folder of reel folders.' }))
    return
  }
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  const dirs = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const folder = path.join(root, entry.name)
    if (await fs.stat(path.join(folder, 'reel.json')).then(stat => stat.isFile(), () => false)) dirs.push(folder)
  }
  if (!dirs.length) {
    console.log(JSON.stringify({ skipped: true, root }))
    return
  }
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'video-editor-reel-corpus-'))
  const rows = await withSmokeProfile('video-editor-reel-corpus-profile-', profile => smoke(profile, work, dirs))
  const report = path.join(work, 'corpus.json')
  await fs.writeFile(report, JSON.stringify(rows, null, 2))
  const valid = rows.filter(row => row.verification?.valid).length
  console.log(JSON.stringify({ work, report, reels: rows.length, valid }))
  if (valid !== rows.length) process.exitCode = 1
}

async function smoke(profile, work, dirs) {
  const port = await smokePort()
  const env = { ...process.env, VIDEO_EDITOR_SMOKE_PROFILE: profile, VIDEO_EDITOR_AGENT_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  let app
  const post = async (route, body, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  const rows = []
  try {
    app = await _electron.launch({
      executablePath: require('electron'), args: [path.join(__dirname, 'smoke-launch.cjs')], env
    })
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
    const page = await app.firstWindow()
    await page.locator('#timeline').waitFor()
    for (const folder of dirs) {
      const id = path.basename(folder)
      const project = path.join(work, id + '.project.json')
      try {
        const converted = await post('/import-reel', { path: folder, force: true })
        assert.equal(converted.doc.schemaVersion, 3)
        assert.ok(converted.recoveryId)
        await post('/save-project', { path: project })
        const { report } = await post('/verify', { checkGaps: false })
        const original = path.join(folder, 'reel.mp4')
        const reference = await fs.stat(original).then(() => Number(execFileSync(ffprobe, [
          '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration',
          '-of', 'default=noprint_wrappers=1:nokey=1', original
        ], { encoding: 'utf8', windowsHide: true }).trim()), () => null)
        const result = { id, folder, project, converted: true, duration: converted.duration, reference,
          delta: reference === null ? null : converted.duration - reference,
          notices: converted.notices, verification: report }
        rows.push(result)
        console.error(`${id}: ${converted.duration.toFixed(3)} s / ${reference?.toFixed(3) ?? 'sin original'}, ${converted.notices.length} avisos, valid=${report.valid}`)
      } catch (error) {
        rows.push({ id, folder, error: error.message })
        console.error(`${id}: ${error.message}`)
      }
    }
  } finally {
    await app?.close()
  }
  return rows
}

main().catch(error => { console.error(error); process.exitCode = 1 })
