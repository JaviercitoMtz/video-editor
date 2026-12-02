const fs = require('node:fs/promises')
const { rmSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')

async function withSmokeProfile(prefix, run) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  const keep = process.env.VIDEO_EDITOR_SMOKE_KEEP === '1'
  const removeOptions = { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }
  // Playwright can exit through an unhandled rejection if the Electron
  // executable fails very early, before its launch promise settles.
  const cleanOnExit = () => {
    try { rmSync(profile, removeOptions) }
    catch (error) { console.error(`Could not remove smoke profile ${profile}: ${error.message}`) }
  }
  if (!keep) process.once('exit', cleanOnExit)
  try {
    return await run(profile)
  } finally {
    if (keep) console.error(`Kept smoke profile: ${profile}`)
    else {
      await fs.rm(profile, removeOptions)
      process.removeListener('exit', cleanOnExit)
    }
  }
}

async function smokePort() {
  const port = await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(error => error ? reject(error) : resolve(port))
    })
  })
  return port === 7899 ? smokePort() : port
}

module.exports = { withSmokeProfile, smokePort }
