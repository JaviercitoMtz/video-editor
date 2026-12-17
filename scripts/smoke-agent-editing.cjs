const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const ff = (...args) => execFileSync(require('ffmpeg-static'), ['-v', 'error', ...args], { windowsHide: true, maxBuffer: 12 << 20 })

async function agentEditing({ profile, api }) {
  const finish = async ({ job }) => {
    const deadline = Date.now() + 45_000
    while (['queued', 'running'].includes(job.state) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50))
      job = (await api('/jobs/' + job.id)).job
    }
    return job
  }
  const wait = async response => {
    const job = await finish(response)
    assert.equal(job.state, 'completed', job.error || job.message)
    return job.result
  }
  const command = (...commands) => api('/command', { commands })
  const replace = doc => api('/command', { op: 'setDoc', doc, force: true })
  const snapshot = async () => {
    const { revision, activeSequenceId } = await api('/doc')
    return { expectedRevision: revision, expectedSequenceId: activeSequenceId }
  }
  const propose = async (type, payload) => {
    const target = await snapshot()
    const result = await wait(await api('/jobs', { type, payload: { ...payload, ...target } }))
    assert.equal(result.revision, target.expectedRevision)
    assert.equal(result.activeSequenceId, target.expectedSequenceId)
    assert.deepEqual(await snapshot(), target)
    return result
  }
  const applyProposal = async (result, commands) => {
    const body = { expectedRevision: result.revision, expectedSequenceId: result.activeSequenceId, commands }
    const preview = await api('/command/preview', body)
    assert.equal(preview.dryRun, true)
    assert.equal((await api('/doc')).revision, result.revision)
    return api('/command', body)
  }
  const { commands, jobs } = await api('/capabilities')
  assert.ok(jobs.types.includes('trackMotion') && jobs.types.includes('syncMulticam'))
  assert.equal(commands.transcript.cutOperation, 'cutTranscript')
  const bounds = { x: 24 / 320, y: 76 / 180, width: 44 / 320, height: 38 / 180 }
  const file = path.join(profile, 'api-move.mp4')
  ff('-f', 'lavfi', '-i', 'color=black:s=320x180:r=24:d=2', '-f', 'lavfi', '-i',
    'color=0x555555:s=44x38:r=24:d=2,drawbox=x=6:y=6:w=14:h=20:c=white:t=fill,drawbox=x=24:y=8:w=16:h=12:c=yellow:t=3',
    '-filter_complex', "[0:v][1:v]overlay=x='24+96*t':y='76+24*t'", '-c:v', 'libx264', '-crf', '10', file)
  const doc = {
    schemaVersion: 3, id: 'moving', name: 'Agent tracking', canvas: { width: 320, height: 180, fps: 24 },
    assets: [{ id: 'asset', type: 'video', path: file, duration: 2, width: 320, height: 180 }],
    tracks: [
      { id: 'base', kind: 'video', clips: [{ id: 'subject', assetId: 'asset', start: 0, inPoint: 0, outPoint: 2 }] },
      { id: 'labels', kind: 'text', clips: [] }, { id: 'graphics', kind: 'video', clips: [] }
    ]
  }
  await replace(doc)
  const blank = await command({ op: 'addText', text: 'Intro', at: 2, duration: 1 })
  const noImage = await finish(await api('/jobs', {
    type: 'trackMotion', payload: { clipId: blank.commandResults[0].clipId, bounds }
  }))
  assert.equal(noImage.state, 'failed')
  assert.equal(noImage.code, 'motion_analysis_failed')
  assert.ok(!noImage.error.includes(profile))
  await command({ op: 'undo' })
  const created = await command(
    { op: 'addColor', color: '#ff0000', duration: 2, at: 0, trackId: 'graphics' },
    { op: 'addText', text: 'X', at: 0, duration: 2, style: { fontFamily: 'Montserrat', fontWeight: 700, fontSize: 18, outlineWidth: 0 } },
    { op: 'addEffect', type: 'blur', region: { mode: 'pixelate', shape: 'ellipse', ...bounds }, at: 0, duration: 2 }
  )
  const [graphic, title, mask] = created.commandResults.map(item => item.clipId)
  await command({ op: 'update', clipId: graphic, patch: { transform: { scale: 0.045 } } })
  const flat = await finish(await api('/jobs', {
    type: 'trackMotion', payload: { clipId: title, bounds: { ...bounds, x: 0, y: 0 } }
  }))
  assert.equal(flat.state, 'failed')
  assert.equal(flat.details.field, 'trackMotion.bounds')
  const jobsByClip = []
  for (const [clipId, kind] of [[title, 'text'], [mask, 'region'], [graphic, 'overlay']]) {
    const result = await propose('trackMotion', { clipId, bounds })
    assert.equal(result.kind, kind)
    assert.equal(result.lostAt, undefined)
    assert.equal(result.samples, undefined)
    assert.equal(result.points.length, 25)
    jobsByClip.push(result)
  }
  const changes = jobsByClip.map(({ clipId, patch }) => ({ op: 'update', clipId, patch }))
  const tracked = await applyProposal(jobsByClip[0], changes)
  assert.equal(tracked.doc.tracks.find(t => t.id === 'graphics').clips[0].keyframes.length, 25)
  assert.equal(tracked.doc.tracks.find(t => t.id === 'labels').clips[0].motionPath.length, 25)
  const settings = { crf: 0, fps: 24, scalePercent: 100, masterLimiter: true, encoder: 'software' }
  const decode = file => ff('-i', file, '-an', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1')
  const stride = 320 * 180 * 3
  // Masks cover the composited graphic too. Inspect its location before
  // pixelation, then restore the mask for the locked range comparison.
  await command({ op: 'remove', clipId: mask })
  const graphicFile = path.join(profile, 'agent-graphic.mp4')
  await api('/export', { path: graphicFile, settings })
  const overlay = decode(graphicFile)
  assert.equal(overlay.length, stride * 48)
  for (let i = 0; i < 48; i++) {
    const position = (i * stride) + ((95 + i) * 320 + 46 + 4 * i) * 3
    assert.ok(overlay[position] > 200 && overlay[position + 1] < 60, 'Subject center, frame ' + i)
  }
  const locked = { ...tracked.doc, tracks: tracked.doc.tracks.map(t => ({ ...t, locked: true })) }
  await replace(locked)
  const full = path.join(profile, 'track-full.mp4')
  const part = path.join(profile, 'track-part.mp4')
  await api('/export', { path: full, settings })
  const rangeBody = { ...await snapshot(), settings, path: part, from: 0.5, to: 1.5, verify: false }
  const range = await wait(await api('/preview-render', rangeBody))
  assert.equal(range.revision, rangeBody.expectedRevision)
  const pixels = decode(full), segment = decode(part)
  assert.equal(pixels.length, stride * 48)
  assert.equal(segment.length, stride * 24)
  assert.ok(segment.equals(pixels.subarray(12 * stride, 36 * stride)), 'Locked range preview differs from full export')
  assert.equal((await api('/doc')).revision, rangeBody.expectedRevision)
  await api('/preview-render', { ...rangeBody, expectedSequenceId: 'wrong' }, 409)
  const lockedCut = { range: { start: 0.1, end: 0.2 } }
  for (const route of ['/command/preview', '/command']) {
    const failure = await api(route, { op: 'cutTranscript', ...lockedCut }, 400)
    assert.equal(failure.code, 'command_not_applied')
    assert.equal(failure.details.reason, 'locked_track')
    assert.equal(failure.commandResults[0].reason, 'locked_track')
  }
  const refused = await finish(await api('/preview-render', { ...rangeBody, transcriptCut: lockedCut }))
  assert.equal(refused.state, 'failed')
  assert.equal(refused.details.reason, 'locked_track')
  assert.equal((await api('/doc')).revision, rangeBody.expectedRevision)
  assert.ok(segment.equals(decode(part)), 'A rejected preview must preserve the previous render')

  await replace(doc)
  const words = ['Para', 'pues', 'cortar'].map((text, i) => ({ text, start: i / 2, end: (i + 1) / 2 }))
  await command({ op: 'addText', source: 'transcription', words, text: 'Para pues cortar', at: 0, duration: 1.5 })
  const transcript = await api('/transcript')
  assert.deepEqual(transcript.units.map(u => u.text), words.map(w => w.text))
  const partial = await api('/command/preview', { op: 'cutTranscript', range: { start: 0.25, end: 0.5 } }, 400)
  assert.equal(partial.details.reason, 'partial_word')
  const splice = path.join(profile, 'splice-proposal.mp4')
  const proposed = await propose('renderPreview', { settings, path: splice, verify: false,
    from: 0, to: 1.5, transcriptCut: { anchor: 1 } })
  assert.deepEqual(proposed.transcriptCut, { start: 0.5, end: 1 })
  assert.deepEqual(await api('/transcript'), transcript)
  const trimmed = await applyProposal(transcript, [{ op: 'cutTranscript', anchor: 1 }])
  assert.equal(trimmed.duration, 1.5)
  const committed = path.join(profile, 'splice-export.mp4')
  await api('/export', { path: committed, settings })
  const frames = decode(splice)
  assert.equal(frames.length, 36 * stride)
  assert.ok(frames.equals(decode(committed)), 'Splice preview and committed export must match')
  assert.deepEqual((await api('/transcript')).units.map(u => u.text), ['Para', 'cortar'])
  await command({ op: 'undo' })
  assert.deepEqual(await api('/transcript'), transcript)
  const byTime = await applyProposal(transcript, [{ op: 'cutTranscript', range: proposed.transcriptCut }])
  assert.equal(byTime.duration, trimmed.duration)
  await command({ op: 'undo' })

  const cameras = { ...doc, id: 'cameras', assets: [], tracks: [] }
  const sound = 'aevalsrc=sin(2*PI*410*t)*(0.2+0.14*sin(3*t*t)+0.05*cos(17*t)):s=48000:d=7'
  for (const id of ['A', 'B']) {
    const source = path.join(profile, 'api-' + id + '.mp4')
    ff('-f', 'lavfi', '-i', 'color=' + (id === 'A' ? 'red' : 'blue') + ':s=320x180:r=24:d=7',
      '-f', 'lavfi', '-i', sound, '-af', id === 'A' ? 'anull' : 'adelay=400:all=1',
      '-t', '7', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', source)
    cameras.assets.push({ id, path: source, duration: 7, type: 'video', hasAudio: true })
    cameras.tracks.push({ id: 'video-' + id, kind: 'video', clips: [{ id, assetId: id, inPoint: 0, outPoint: 7, start: 0 }] })
  }
  await replace(cameras)
  const clipIds = ['A', 'B']
  const synced = await propose('syncMulticam', { clipIds })
  assert.ok(Math.abs(synced.offsets.B - 0.4) <= 0.011)
  const grouped = await applyProposal(synced, [
    { op: 'createMulticam', clipIds, offsets: synced.offsets },
    { op: 'cutMulticam', clipId: 'B', angle: 2, at: 2 }
  ])
  const groupId = grouped.commandResults[0].groupId
  assert.ok(groupId && groupId === grouped.commandResults[1].groupId)
  const switched = await command({ op: 'cutMulticam', groupId, angle: 1, at: 4 })
  assert.deepEqual(switched.doc.tracks[0].clips.map(c => c.multicam.active), [true, false, true])
  await command({ op: 'undo' }, { op: 'undo' })
  assert.equal((await api('/doc')).revision, synced.revision)
  return { tracked: jobsByClip.map(r => r.kind), identicalLockedFrames: 24, identicalSpliceFrames: 36, transcript: 3, cameraOffset: synced.offsets.B }
}

module.exports = { agentEditing }
