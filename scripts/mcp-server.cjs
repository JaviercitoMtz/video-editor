#!/usr/bin/env node
'use strict'

// Dependency-free MCP adapter. The running editor owns the command inventory,
// validation, authorization and history. stdout is exclusively JSON-RPC.
const port = Number(process.env.VIDEO_EDITOR_AGENT_PORT || 7899)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid VIDEO_EDITOR_AGENT_PORT')
const editor = 'http://127.0.0.1:' + port
const string = { type: 'string' }
const number = { type: 'number' }
const boolean = { type: 'boolean' }
const object = { type: 'object' }
const nullableId = { type: ['string', 'null'] }
const array = items => ({ type: 'array', items })
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const controls = {
  dryRun: boolean, expectedRevision: string, expectedSequenceId: nullableId, idempotencyKey: string,
  force: boolean, origin: schema({ batch: string, label: string })
}
const batch = schema({ commands: { ...array(object), minItems: 1 }, ...controls }, ['commands'])
const marker = { time: { ...number, minimum: 0 }, label: string, color: { ...string, pattern: '^#[0-9a-fA-F]{6}$' } }
const track = {
  name: string, locked: boolean, muted: boolean, hidden: boolean,
  gain: { ...number, minimum: 0, maximum: 2 }, pan: { ...number, minimum: -1, maximum: 1 }
}
const dimension = { type: 'integer', minimum: 64, maximum: 7680, multipleOf: 2 }
const fields = {
  at: number, duration: number, start: number, t: number, volume: number, freq: number, intensity: number,
  animInDuration: number, animOutDuration: number, anchor: number, focus: number, angle: number,
  karaoke: boolean, ripple: boolean, includeLinked: boolean, times: array(number), groups: array(string),
  clipIds: array(string), words: array(object), motionPath: array(object), intensityKeyframes: array(object),
  ranges: array(object), asset: object, style: object, range: object, offsets: object, patch: object,
  region: object, doc: object, width: dimension, height: dimension, fps: { ...number, minimum: 1, maximum: 240 },
  ...marker
}
function fieldSchema(op, key) {
  if (op === 'select' && key === 'clipId') return nullableId
  if (key === 'patch' && (op === 'updateMarker' || op === 'updateTrack')) {
    return { ...schema(op === 'updateMarker' ? marker : track), minProperties: 1 }
  }
  if (key === 'clipIds' && (op === 'groupClips' || op === 'ungroupClips')) {
    return { ...array(string), uniqueItems: true, minItems: op === 'groupClips' ? 2 : 1 }
  }
  return Object.hasOwn(fields, key) ? fields[key] : string
}

async function request(path, body) {
  let response
  try {
    response = await fetch(editor + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(path === '/export' ? 3600000 : path === '/capabilities' ? 3000 : 90000),
      ...(body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      })
    })
  } catch (error) {
    throw new Error('Cannot reach Video Editor at ' + editor + '. Open the editor and check VIDEO_EDITOR_AGENT_PORT. ' + error.message)
  }
  const data = await response.json()
  if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + JSON.stringify(data))
  return data
}

const base = [
  ['get_doc', 'Read the active timeline, revision and sequence.', schema({}), () => request('/doc')],
  ['get_capabilities', 'Read all commands and editor limits.', schema({}), () => request('/capabilities')],
  ['run_commands', 'Apply an atomic command batch. Set dryRun to simulate.', batch, args => request('/command', args)],
  ['preview_commands', 'Preview a batch without editing.', batch, args => request('/command/preview', args)],
  ['import_media', 'Import an absolute media path. Supply at in seconds to place it.',
    schema({ path: string, at: number }, ['path']), args => request('/import', args)],
  ['capture_frame', 'Capture the program at t seconds, or at the playhead.',
    schema({ t: number, maxWidth: { type: 'integer' } }), args => {
      const query = new URLSearchParams(args).toString()
      return request('/frame' + (query ? '?' + query : ''))
    }],
  ['contact_sheet', 'Capture a PNG grid of timeline times or cuts.',
    schema({ times: array(number), cuts: boolean, maxFrames: number, columns: number, thumbWidth: number }),
    args => request('/contact-sheet', args)],
  ['verify_timeline', 'Check timeline, media, audio and captions.',
    schema({ checkGaps: boolean, gapThreshold: number }), args => request('/verify', args)],
  ['export_video', 'Render the active view to an absolute MP4 path. Use main for the composite or sequence with sequenceId. Preconditions check the active editor state.',
    schema({
      path: string, settings: object, scope: { ...string, enum: ['active', 'main', 'sequence'] },
      sequenceId: { ...string, minLength: 1 },
      range: schema({ start: { ...number, minimum: 0 }, end: { ...number, exclusiveMinimum: 0 } }, ['start', 'end']),
      expectedRevision: string, expectedSequenceId: nullableId
    }, ['path']), args => request('/export', args)],
  ['job_status', 'Read a background job by ID.', schema({ id: string }, ['id']),
    args => request('/jobs/' + encodeURIComponent(args.id))]
]
const tools = new Map(base.map(([name, description, inputSchema, call]) => [name, { name, description, inputSchema, call }]))
let generated = new Map()

async function refreshCommands() {
  const { commands } = await request('/capabilities')
  const next = new Map()
  for (const [op, spec] of Object.entries(commands.operations)) {
    const name = 'cmd_' + op
    const entries = Object.entries(spec)
    const properties = Object.fromEntries(entries.map(([key]) => [key, fieldSchema(op, key)]))
    const required = entries.filter(([, rule]) => rule === 'required').map(([key]) => key)
    const inputSchema = schema(properties, required)
    if (op === 'ungroupClips') inputSchema.oneOf = [{ required: ['clipIds'] }, { required: ['groupId'] }]
    next.set(name, {
      name, description: 'Execute ' + op + ' in Video Editor. Use preview_commands for a dry run.',
      inputSchema, call: args => request('/command', { commands: [{ ...args, op }] })
    })
  }
  generated = next
}

const text = value => ({ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) })
async function callTool({ name, arguments: args = {} }) {
  try {
    if (typeof name !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid tool call')
    if (name.startsWith('cmd_') && !generated.has(name)) await refreshCommands()
    const tool = tools.get(name) || generated.get(name)
    if (!tool) throw new Error('Unknown tool: ' + name)
    const { properties, required } = tool.inputSchema
    for (const key of Object.keys(args)) {
      if (!Object.hasOwn(properties, key)) throw new Error('Unexpected argument: ' + key)
    }
    for (const key of required) {
      if (!Object.hasOwn(args, key)) throw new Error('Missing argument: ' + key)
    }
    const result = await tool.call(args)
    if (name === 'capture_frame' || name === 'contact_sheet') {
      const { base64, dataUrl, ...metadata } = result
      if (typeof base64 !== 'string' || !base64) throw new Error('Editor returned no PNG data')
      return { content: [{ type: 'image', mimeType: 'image/png', data: base64 }, text(metadata)] }
    }
    return { content: [text(result)] }
  } catch (error) {
    return { isError: true, content: [text(error.message)] }
  }
}

async function dispatch(method, params) {
  switch (method) {
    case 'initialize': {
      const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
      return {
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: 'video-editor', version: '1.0.0' }
      }
    }
    case 'ping': return {}
    case 'tools/list':
      try { await refreshCommands() } catch { generated = new Map() }
      return { tools: [...tools.values(), ...generated.values()].map(({ name, description, inputSchema }) =>
        ({ name, description, inputSchema })) }
    case 'tools/call': return callTool(params)
    default: throw Object.assign(new Error('Method not found'), { code: -32601 })
  }
}

async function handle(bytes, framed) {
  let id = null
  const reply = payload => {
    const json = JSON.stringify({ jsonrpc: '2.0', id, ...payload })
    process.stdout.write(framed ? 'Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json : json + '\n')
  }
  let message
  try { message = JSON.parse(bytes.toString('utf8')) }
  catch { return reply({ error: { code: -32700, message: 'Parse error' } }) }
  if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return reply({ error: { code: -32600, message: 'Invalid Request' } })
  }
  // notifications/initialized and other notifications receive no response.
  if (!Object.hasOwn(message, 'id')) return
  id = message.id
  try { reply({ result: await dispatch(message.method, message.params ?? {}) }) }
  catch (error) { reply({ error: { code: error.code ?? -32603, message: error.message } }) }
}

// Detect framing per message. Keep bytes intact across partial UTF-8 characters.
let buffer = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  while (buffer.length) {
    const newline = buffer.indexOf('\n')
    if (newline < 0) return
    const line = buffer.toString('utf8', 0, newline).trim()
    if (/^Content-Length:/i.test(line)) {
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      const size = Number(line.slice('Content-Length:'.length).trim())
      if (!Number.isSafeInteger(size) || size < 0) {
        buffer = buffer.subarray(end + 4)
        void handle(Buffer.alloc(0), true)
        continue
      }
      const stop = end + 4 + size
      if (buffer.length < stop) return
      void handle(buffer.subarray(end + 4, stop), true)
      buffer = buffer.subarray(stop)
    } else {
      if (line) void handle(buffer.subarray(0, newline), false)
      buffer = buffer.subarray(newline + 1)
    }
  }
})
