// After npm run package:dir or npm run package. This uses only the unpacked
// Windows application, temporary projects and the checkout's compiled files.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const asar = require('@electron/asar')
const { withSmokeProfile } = require('./smoke-profile.cjs')

const root = path.resolve(__dirname, '..')
const dist = path.join(root, 'release', 'win-unpacked')
const archive = path.join(dist, 'resources', 'app.asar')
const digest = data => createHash('sha256').update(data).digest('hex')
const fileHash = file => digest(fs.readFileSync(file))

function checkPackage() {
  const files = asar.listPackage(archive).map(p => p.replaceAll('\\', '/').replace(/^\//, ''))
  const pkg = JSON.parse(asar.extractFile(archive, 'package.json'))
  assert.equal(pkg.main, './out/main/index.js')
  assert.equal(pkg.version, require('../package.json').version)
  assert.ok(fs.statSync(path.join(dist, 'Video Editor.exe')).size > 0)
  assert.ok(!files.some(name => name.startsWith('node_modules/electron-builder/')))
  // Platform-specific file options must keep the application allowlist. An
  // exclusion-only list would silently include project sources and fixtures.
  assert.deepEqual([...new Set(files.map(name => name.split('/')[0]))].sort(), ['node_modules', 'out', 'package.json'])
  const native = /^node_modules\/(?:ffprobe-static\/bin|onnxruntime-node\/bin\/[^/]+)\/([^/]+)\/([^/]+)\//
  for (const name of files) {
    const match = native.exec(name)
    if (match) assert.equal(match[1] + '/' + match[2], 'win32/x64', name)
  }
  for (const script of ['render.cjs', 'import-reel.cjs']) {
    assert.equal(fileHash(path.join(dist, script)), fileHash(path.join(__dirname, script)), script)
  }
  let bundles = 0
  for (const name of fs.readdirSync(path.join(root, 'out'), { recursive: true })) {
    const file = path.join('out', name)
    const source = path.join(root, file)
    if (!fs.statSync(source).isFile()) continue
    assert.equal(digest(asar.extractFile(archive, file)), fileHash(source), file)
    bundles++
  }
  assert.ok(bundles >= 4)
  const binding = files.find(name => /^node_modules\/onnxruntime-node\/bin\/[^/]+\/win32\/x64\/onnxruntime_binding\.node$/.test(name))
  assert.ok(binding, 'Missing native Windows ONNX runtime')
  for (const binary of ['ffmpeg-static/ffmpeg.exe', 'ffprobe-static/bin/win32/x64/ffprobe.exe', binding.slice('node_modules/'.length)]) {
    const file = path.join('node_modules', binary)
    assert.ok(asar.statFile(archive, file).unpacked, file)
    assert.equal(fileHash(path.join(archive + '.unpacked', file)), fileHash(path.join(root, file)), file)
  }
  let resources = 0
  for (const folder of ['resources/fonts', 'resources/reel']) {
    const names = fs.readdirSync(path.join(root, folder)).filter(f => /\.(ttf|otf|png)$|^OFL-.*\.txt$/i.test(f))
    assert.ok(names.length > 0, folder)
    for (const name of names) {
      assert.equal(fileHash(path.join(dist, folder, name)), fileHash(path.join(root, folder, name)), name)
      resources++
    }
  }
  return { version: pkg.version, asarEntries: files.length, bundles, resources }
}

function cli(script, args) {
  const output = execFileSync(process.execPath, [script, ...args], { windowsHide: true, timeout: 120_000, encoding: 'utf8' })
  const result = JSON.parse(output)
  assert.equal(result.ok, true)
  assert.equal(result.verification.valid, true)
  return result
}

async function exerciseLaunchers(profile) {
  const media = path.join(profile, 'cámara uno.mp4')
  const ff = (...args) => execFileSync(require('ffmpeg-static'), ['-v', 'error', ...args], { windowsHide: true, timeout: 30_000 })
  ff('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=2', '-f', 'lavfi', '-i',
    'sine=frequency=400:duration=2', '-c:v', 'libx264', '-c:a', 'aac', media)
  fs.writeFileSync(path.join(profile, 'reel.json'), JSON.stringify({ fuente: path.basename(media), tramos: [[0, 1]], salida: false }))
  cli(path.join(dist, 'import-reel.cjs'), ['--reel', profile, '--project', path.join(profile, 'reel.project.json')])
  const project = path.join(profile, 'edición.json')
  fs.writeFileSync(project, JSON.stringify({
    id: 'package-smoke', schemaVersion: 3, name: 'Edición', canvas: { width: 320, height: 180, fps: 24 },
    assets: [{ id: 'cam', path: media, type: 'video', width: 320, height: 180, duration: 2, hasAudio: true }],
    tracks: [
      { id: 'v', kind: 'video', clips: [{ id: 'take', assetId: 'cam', start: 0, inPoint: 0, outPoint: 2 }] },
      { id: 'fx', kind: 'effect', clips: [{ id: 'cover', start: 0, end: 2, effect: { type: 'blur',
        region: { mode: 'pixelate', shape: 'ellipse', x: 0, y: 0.2, width: 0.2, height: 0.3, keyframes: [
          { t: 0, x: 0, y: 0.2, width: 0.2, height: 0.3 }, { t: 2, x: 0.7, y: 0.3, width: 0.3, height: 0.3 }
        ] } } }] },
      { id: 't', kind: 'text', clips: [{ id: 'label', text: 'Día uno', start: 0, end: 2, source: 'manual',
        style: { fontFamily: 'Montserrat', fontSize: 22, fontWeight: 700, bold: true, italic: false, color: '#ffffff', x: 0.5, y: 0.8, align: 'center' },
        motionPath: [{ t: 0, dx: -0.2, dy: 0 }, { t: 2, dx: 0.2, dy: 0 }]
      }] }
    ]
  }))
  const results = []
  for (const [id, dir] of [['source', __dirname], ['package', dist]]) {
    const file = path.join(profile, id + '.mp4')
    const render = cli(path.join(dir, 'render.cjs'), ['--project', project, '--out', file, '--encoder', 'software', '--verify'])
    assert.equal(render.duration, 2)
    assert.deepEqual(render.verification.streams, { video: 1, audio: 1 })
    const hash = ff('-i', file, '-map', '0:v', '-map', '0:a', '-f', 'framemd5', '-').toString()
    const video = hash.match(/^0,/gm)?.length
    const audio = hash.match(/^1,/gm)?.length
    assert.equal(video, 48)
    assert.ok(audio > 0)
    results.push({ video, audio, decodedSha256: digest(hash) })
  }
  assert.deepEqual(results[1], results[0], 'Development and packaged output differ')
  return results[1]
}

async function main() {
  const contents = checkPackage()
  const decoded = await withSmokeProfile('ve-package-', exerciseLaunchers)
  console.log(JSON.stringify({ ok: true, ...contents, ...decoded }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
