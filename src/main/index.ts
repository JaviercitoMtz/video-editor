import { app, BrowserWindow, ipcMain, protocol } from 'electron'
import { join, extname } from 'path'
import { createReadStream, promises as fsp } from 'fs'
import { Readable } from 'stream'
import { registerIpc, flushAutosaves } from './ipc'
import { startAgentApi } from './agent/agent-api'
import { isPathAllowed } from './media-access'
import { setExportSubtitleBuilder } from './ffmpeg/runner'
import { requestSubtitleAss } from './ffmpeg/subtitle-ipc'
import { launchCommandLineRender, renderFromCommandLine } from './ffmpeg/render-cli'
import { importReelFromCommandLine } from './services/reel-cli'

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

function mimeFor(p: string): string {
  return MIME[extname(p).toLowerCase()] ?? 'application/octet-stream'
}

const isDev = !!process.env['ELECTRON_RENDERER_URL']
const args = process.argv.slice(process.defaultApp ? 2 : 1)
const headlessRender = args[0] === '--render' || args[0] === '--render-worker'
const headlessReel = args[0] === '--import-reel'

// Privileged scheme so the renderer can stream local media files (with range
// requests for seeking) without disabling webSecurity. Must run before app ready.
if (!headlessRender && !headlessReel) protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  }
])

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#171717',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  const renderer = win.webContents
  setExportSubtitleBuilder((clips, canvas, signal) => requestSubtitleAss(renderer, clips, canvas, signal))

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (isDev) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'] as string)
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

async function initializeEditor(): Promise<void> {
  await app.whenReady()
  ipcMain.handle('ping', () => 'pong')

  protocol.handle('media', async (request) => {
    const filePath = decodeURIComponent(new URL(request.url).pathname).replace(/^\//, '')

    // Only serve files the user actually imported/opened — never arbitrary paths.
    if (!isPathAllowed(filePath)) {
      return new Response('Forbidden', { status: 403 })
    }

    let stat
    try {
      stat = await fsp.stat(filePath)
    } catch {
      return new Response('Not Found', { status: 404 })
    }
    if (!stat.isFile()) return new Response('Not Found', { status: 404 })
    const total = stat.size
    const type = mimeFor(filePath)
    const rangeHeader = request.headers.get('range')

    if (rangeHeader) {
      // Parse `bytes=START-END?` — the <video> element relies on 206 responses
      // for seeking. Without this, only sequential playback from t=0 works.
      const match = /bytes=(\d+)-(\d+)?/.exec(rangeHeader)
      if (match) {
        const start = Number(match[1])
        const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1
        // Range past EOF (or inverted) → 416 rather than a malformed stream.
        if (start > end || start >= total) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: { 'Content-Range': `bytes */${total}` }
          })
        }
        const length = end - start + 1
        const node = createReadStream(filePath, { start, end })
        const body = Readable.toWeb(node) as unknown as ReadableStream
        return new Response(body, {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(length),
            'Access-Control-Allow-Origin': '*',
            'Content-Type': type
          }
        })
      }
    }

    const node = createReadStream(filePath)
    const body = Readable.toWeb(node) as unknown as ReadableStream
    return new Response(body, {
      status: 200,
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Length': String(total),
        'Access-Control-Allow-Origin': '*',
            'Content-Type': type
      }
    })
  })

  registerIpc()
  startAgentApi()

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}

if (args[0] === '--render') {
  void launchCommandLineRender(args.slice(1))
} else if (headlessRender) {
  void renderFromCommandLine(args.slice(1))
} else if (headlessReel) {
  void importReelFromCommandLine(args.slice(1))
} else {
  void initializeEditor()
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  let finishingQuit = false
  app.on('will-quit', (event) => {
    if (finishingQuit) return
    event.preventDefault()
    // All windows have now closed. Their pagehide IPC can enqueue the last
    // snapshot before the write queue is drained, including on app.quit().
    setImmediate(() => { void flushAutosaves().finally(() => { finishingQuit = true; app.quit() }) })
  })
}
