const { spawn } = require('node:child_process')
const { existsSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { parseArgs } = require('node:util')

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', text => { stdout += text })
    child.once('error', reject)
    child.once('close', code => {
      try { resolve({ code: code ?? 1, result: JSON.parse(stdout) }) }
      catch { reject(new Error(`El proceso terminó sin resultado JSON (código ${code}).`)) }
    })
  })
}

async function main() {
  const { values } = parseArgs({ options: {
    reel: { type: 'string' }, project: { type: 'string' }, out: { type: 'string' }, verify: { type: 'boolean' }
  } })
  if (!values.reel || !values.project || (values.verify && !values.out) ||
    (values.out && path.extname(values.out).toLowerCase() !== '.mp4')) {
    throw new Error('Uso: node scripts/import-reel.cjs --reel <carpeta> --project <proyecto.json> [--out <video.mp4> [--verify]]')
  }
  const root = path.join(__dirname, '..')
  const packaged = path.join(__dirname, 'Video Editor.exe')
  const isPackaged = existsSync(packaged)
  if (!isPackaged && !existsSync(path.join(root, 'out/main/index.js'))) throw new Error('Ejecuta npm run build antes de convertir.')

  const profile = mkdtempSync(path.join(tmpdir(), 'video-editor-reel-cli-'))
  const env = { ...process.env, VIDEO_EDITOR_REEL_CLI_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  let converted
  try {
    converted = await run(isPackaged ? packaged : require('./resolve-electron.cjs')(),
      [...(isPackaged ? [] : [root]), '--import-reel', '--reel', values.reel, '--project', values.project], env)
  } finally {
    if (process.env.VIDEO_EDITOR_SMOKE_KEEP === '1') console.error(`Kept reel import profile: ${profile}`)
    else rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  }
  if (!converted.result.ok || !values.out) return converted
  const rendered = await run(process.execPath, [path.join(__dirname, 'render.cjs'), '--project', converted.result.path,
    '--out', values.out, ...(values.verify ? ['--verify'] : [])], env)
  return { code: rendered.code, result: {
    ...converted.result, ok: rendered.result.ok, render: rendered.result,
    ...(rendered.result.ok ? {} : { error: rendered.result.error })
  } }
}

main().then(({ code, result }) => {
  console.log(JSON.stringify(result))
  process.exitCode = code
}).catch(error => {
  console.log(JSON.stringify({ ok: false, error: error.message }))
  process.exitCode = 1
})
