const { spawn } = require('node:child_process')
const { existsSync } = require('node:fs')
const { randomUUID } = require('node:crypto')
const net = require('node:net')
const { tmpdir } = require('node:os')
const path = require('node:path')

function fail(error) {
  console.error(error)
  console.log(JSON.stringify({ ok: false, path: null, duration: null, elapsedMs: 0, error }))
  process.exitCode = 1
}

const root = path.join(__dirname, '..')
const packaged = path.join(__dirname, 'Video Editor.exe')
const isPackaged = existsSync(packaged)
if (!isPackaged && !existsSync(path.join(root, 'out/renderer/subtitles.html'))) {
  fail('Run npm run build before rendering.')
} else {
  const name = `ve-render-${randomUUID().slice(0, 13)}`
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(tmpdir(), name)
  const env = { ...process.env, VIDEO_EDITOR_RENDER_CANCEL_PIPE: pipe }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  let connection
  const server = net.createServer(socket => {
    connection = socket
    socket.on('error', () => {})
  })
  const cancel = () => {
    connection?.destroy()
    server.close()
  }
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  server.once('error', error => fail(error.message))
  server.listen(pipe, () => {
    const entry = isPackaged ? [] : [root]
    let executable
    try {
      executable = isPackaged ? packaged : require('./resolve-electron.cjs')()
    } catch (error) {
      server.close()
      fail(error.message)
      return
    }
    const child = spawn(executable, [...entry, '--render', ...process.argv.slice(2)], {
      env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true
    })
    let stdout = ''
    let spawnError
    child.stdout.setEncoding('utf8').on('data', part => { stdout += part })
    child.on('error', error => { spawnError = error })
    child.on('close', code => {
      cancel()
      process.removeListener('SIGINT', cancel)
      process.removeListener('SIGTERM', cancel)
      if (stdout.trim()) {
        // Electron writes a leading blank line on Windows before the app starts.
        console.log(stdout.trim())
        process.exitCode = code ?? 1
      } else {
        fail(spawnError?.message ?? `The render process exited without a result (code ${code}).`)
      }
    })
  })
}
