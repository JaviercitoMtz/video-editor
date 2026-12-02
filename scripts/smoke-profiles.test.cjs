const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

test('Electron smoke profiles are removed after success, assertion and launch failure', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'video-editor-profile-test-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }))
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, VIDEO_EDITOR_SMOKE_KEEP: '0' }
  delete env.VIDEO_EDITOR_SMOKE_EXECUTABLE
  const prefixes = ['video-editor-smoke-', 'video-editor-censorship-']
  const existing = prefixes.map(prefix => prefix + 'another-run')
  for (const name of existing) await fs.mkdir(path.join(temp, name))
  const profiles = async () => (await fs.readdir(temp)).filter(name => prefixes.some(prefix => name.startsWith(prefix))).sort()
  const before = await profiles()

  const shim = path.join(temp, 'fail-smoke.cjs')
  await fs.writeFile(shim, `
    const { _electron } = require(${JSON.stringify(require.resolve('playwright'))})
    const launch = _electron.launch.bind(_electron)
    _electron.launch = async options => {
      if (process.env.TEST_SMOKE_FAILURE === 'launch') {
        return launch({ ...options, executablePath: ${JSON.stringify(path.join(temp, 'missing.exe'))} })
      }
      const app = await launch(options)
      app.evaluate = async () => 'Unexpected profile'
      return app
    }
  `)
  function run(script, failure, keep = false) {
    const args = failure ? ['--require', shim] : []
    const result = spawnSync(process.execPath, [...args, path.join(__dirname, script)], {
      env: { ...env, TEST_SMOKE_FAILURE: failure ?? '', VIDEO_EDITOR_SMOKE_KEEP: keep ? '1' : '0' },
      encoding: 'utf8', windowsHide: true, timeout: 180_000
    })
    assert.ifError(result.error)
    assert.equal(result.status, failure ? 1 : 0, result.stderr)
    return result
  }

  run('smoke-censorship.cjs')
  assert.deepEqual(await profiles(), before)
  for (const script of ['smoke-electron.cjs', 'smoke-censorship.cjs']) {
    assert.match(run(script, 'assertion').stderr, /AssertionError/)
    assert.deepEqual(await profiles(), before)
    assert.match(run(script, 'launch').stderr, /Process failed to launch|missing\.exe/i)
    assert.deepEqual(await profiles(), before)
  }
  assert.match(run('smoke-censorship.cjs', 'assertion', true).stderr, /Kept smoke profile/)
  const kept = (await profiles()).filter(name => !before.includes(name))
  assert.equal(kept.length, 1)
  assert.match(kept[0], /^video-editor-censorship-/)
  assert.deepEqual((await profiles()).filter(name => !kept.includes(name)), before)
})
