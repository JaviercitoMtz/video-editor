import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { COMMAND_CATALOG } from '@shared/agent/commands'

function client(port: number) {
  const child = spawn(process.execPath, [resolve('scripts/mcp-server.cjs')], {
    env: { ...process.env, VIDEO_EDITOR_AGENT_PORT: String(port) }, windowsHide: true
  })
  const chunks = child.stdout[Symbol.asyncIterator]()
  let pending = Buffer.alloc(0)
  let id = 0
  const read = async () => {
    const chunk = await chunks.next()
    if (chunk.done) throw new Error('MCP server closed stdout')
    pending = Buffer.concat([pending, chunk.value])
  }
  async function rpc(method: string, params: object = {}, framed = false) {
    const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }))
    let body: Buffer
    if (framed) {
      child.stdin.write('Content-Length: ' + bytes.length + '\r\n\r\n')
      child.stdin.write(bytes.subarray(0, 5))
      child.stdin.write(bytes.subarray(5))
      while (!pending.includes('\r\n\r\n')) await read()
      const end = pending.indexOf('\r\n\r\n')
      const size = Number(pending.toString('ascii', 0, end).match(/^Content-Length: (\d+)$/i)?.[1])
      expect(size).toBeGreaterThan(0)
      while (pending.length < end + 4 + size) await read()
      body = pending.subarray(end + 4, end + 4 + size)
      pending = pending.subarray(end + 4 + size)
    } else {
      child.stdin.write(Buffer.concat([bytes, Buffer.from('\n')]))
      while (!pending.includes('\n')) await read()
      const end = pending.indexOf('\n')
      body = pending.subarray(0, end)
      pending = pending.subarray(end + 1)
    }
    const response = JSON.parse(body.toString('utf8'))
    expect(response).toMatchObject({ jsonrpc: '2.0', id })
    expect(response.error).toBeUndefined()
    return response.result
  }
  return {
    child, rpc,
    call: (name: string, args: object = {}, framed = false) => rpc('tools/call', { name, arguments: args }, framed)
  }
}

it('discovers the editor catalog, relays typed tools and PNGs over both stdio framings, and recovers offline', async () => {
  const requests: { method?: string; url?: string; body: unknown }[] = []
  const png = { mimeType: 'image/png', base64: 'iVBORw0KGgo=', approximations: ['lut-3d'], dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
  const server = createServer(async (req, res) => {
    let data = ''
    req.setEncoding('utf8')
    for await (const chunk of req) data += chunk
    const body = data ? JSON.parse(data) : undefined
    requests.push({ method: req.method, url: req.url, body })
    res.setHeader('content-type', 'application/json')
    switch (req.url?.split('?')[0]) {
      case '/capabilities':
        return res.end(JSON.stringify({ commands: { operations: { ...COMMAND_CATALOG.operations, futureOp: { label: 'required' } } } }))
      case '/doc': return res.end(JSON.stringify({ revision: 'R1' }))
      case '/export': return res.end(JSON.stringify({ ok: true, path: body.path }))
      case '/frame': case '/contact-sheet': return res.end(JSON.stringify(png))
      case '/command': case '/command/preview':
        if (body.commands[0].time < 0) {
          res.statusCode = 400
          return res.end(JSON.stringify({ code: 'command_not_applied', details: { index: 0 } }))
        }
        return res.end(JSON.stringify({ commandResults: [{ markerId: 'm1', label: body.commands[0].label }] }))
      default: res.statusCode = 404; res.end('{}')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port')
  const { child, rpc, call } = client(address.port)
  try {
    expect(await rpc('initialize', { protocolVersion: '2025-06-18' })).toMatchObject({
      protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'video-editor' }
    })
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    expect(await rpc('ping')).toEqual({})
    const { tools } = await rpc('tools/list')
    const schemas = Object.fromEntries(tools.map((tool: { name: string; inputSchema: object }) => [tool.name, tool.inputSchema]))
    for (const [op, fields] of Object.entries(COMMAND_CATALOG.operations)) {
      expect(schemas['cmd_' + op].required).toEqual(Object.keys(fields).filter(key => Reflect.get(fields, key) === 'required'))
      expect(Object.keys(schemas['cmd_' + op].properties)).toEqual(Object.keys(fields))
    }
    expect(schemas.cmd_futureOp.required).toEqual(['label'])
    expect(schemas.cmd_addMarker.properties.time).toMatchObject({ type: 'number' })
    expect(schemas.cmd_updateTrack.properties.patch.properties.locked).toEqual({ type: 'boolean' })
    expect(schemas.cmd_setCanvas.properties.width).toMatchObject({ type: 'integer' })
    expect(schemas.cmd_markSaved).toBeUndefined()
    expect(schemas.export_video).toMatchObject({
      required: ['path'], properties: {
        scope: { enum: ['active', 'main', 'sequence'] }, sequenceId: { type: 'string' },
        range: { required: ['start', 'end'] }, expectedRevision: { type: 'string' },
        expectedSequenceId: { type: ['string', 'null'] }
      }
    })
    const options = { path: resolve('export.mp4'), scope: 'sequence', sequenceId: 'nested',
      range: { start: 0, end: 1 }, expectedRevision: 'R1', expectedSequenceId: null }
    expect(JSON.parse((await call('export_video', options)).content[0].text)).toEqual({ ok: true, path: options.path })
    expect(requests.at(-1)).toEqual({ method: 'POST', url: '/export', body: options })
    expect(JSON.parse((await call('get_doc')).content[0].text)).toEqual({ revision: 'R1' })
    const marker = { time: 1.5, label: 'Edición 🎥' }
    const added = await call('cmd_addMarker', marker, true)
    expect(JSON.parse(added.content[0].text)).toEqual({ commandResults: [{ markerId: 'm1', label: marker.label }] })
    const commands = [{ op: 'addMarker', ...marker }]
    expect(requests.at(-1)).toEqual({ method: 'POST', url: '/command', body: { commands } })
    const batch = { commands, dryRun: true, expectedRevision: 'R1', expectedSequenceId: null, idempotencyKey: 'retry' }
    await call('run_commands', batch)
    expect(requests.at(-1)).toMatchObject({ url: '/command', body: batch })
    await call('preview_commands', { commands })
    expect(requests.at(-1)).toMatchObject({ url: '/command/preview', body: { commands } })
    expect(await call('cmd_addMarker', { time: -1 })).toMatchObject({
      isError: true, content: [{ text: expect.stringContaining('command_not_applied') }]
    })
    const count = requests.length
    expect(await call('cmd_addMarker', { ...marker, op: 'undo' })).toMatchObject({ isError: true })
    expect(requests).toHaveLength(count)
    for (const [name, args, url] of [
      ['capture_frame', { t: 0, maxWidth: 320 }, '/frame?t=0&maxWidth=320'],
      ['contact_sheet', { times: [1, 2] }, '/contact-sheet']
    ] as const) {
      const { content } = await call(name, args)
      expect(requests.at(-1)?.url).toBe(url)
      expect(content[0]).toEqual({ type: 'image', mimeType: 'image/png', data: png.base64 })
      expect(JSON.parse(content[1].text)).toEqual({ mimeType: 'image/png', approximations: png.approximations })
    }
    await new Promise<void>(done => server.close(() => done()))
    const offline = await rpc('tools/list')
    expect(offline.tools.map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining([
      'get_doc', 'get_capabilities', 'run_commands', 'preview_commands', 'import_media', 'capture_frame',
      'contact_sheet', 'verify_timeline', 'export_video', 'job_status'
    ]))
    expect(await call('get_doc')).toMatchObject({
      isError: true, content: [{ text: expect.stringContaining('127.0.0.1:' + address.port) }]
    })
    expect(await rpc('ping', {}, true)).toEqual({})
  } finally {
    child.stdin.end()
    child.kill()
    if (server.listening) server.close()
  }
}, 15000)
