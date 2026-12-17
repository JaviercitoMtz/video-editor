const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const path = require('node:path')

// A clean development install may download Electron on the first require.
// Capture all setup output, including the installer's inherited stdout. The
// two CLI launchers reserve their own stdout for exactly one JSON document.
module.exports = function resolveElectron() {
  const output = execFileSync(process.execPath, ['-p', "require('electron')"], {
    cwd: __dirname, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']
  })
  const lines = output.trimEnd().split(/\r?\n/)
  const executable = lines.pop()
  if (lines.length) console.error(lines.join('\n'))
  if (!path.isAbsolute(executable) || !existsSync(executable)) throw new Error('Electron executable unavailable.')
  return executable
}
