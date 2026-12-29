import { useMemo, useState } from 'react'
import { clipTimelineEnd } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { timelineLanes } from '@renderer/timeline/track-names'
import { Button, Field, Input, Select } from '@renderer/ui'
import { audibleClips, collectSpeech, previewDucking } from './audio-tools'

export function MusicDucking() {
  const doc = useEditorStore(s => s.doc)
  const sequenceId = useEditorStore(s => s.activeSequenceId)
  const [music, setMusic] = useState('')
  const [voice, setVoice] = useState<string>()
  const [duckVolume, setDuckVolume] = useState(25)
  const [fadeDuration, setFadeDuration] = useState(0.2)
  const [pad, setPad] = useState(0.1)
  const [notice, setNotice] = useState<{ doc: typeof doc; text: string }>()
  const status = notice?.doc === doc ? notice.text : ''
  const setStatus = (text: string) => setNotice({ doc: useEditorStore.getState().doc, text })
  const lanes = useMemo(() => timelineLanes(doc.tracks).flatMap(({ track, name, code }) => {
    const clips = audibleClips(doc, sequenceId, track.id)
    return clips.length ? [{ id: track.id, label: `${code} · ${name}`, clips, locked: track.locked }] : []
  }), [doc, sequenceId])
  const names = useMemo(() => new Map(doc.assets.map(a => [a.id, a.name ?? a.path?.split(/[\\/]/).pop()])), [doc.assets])
  const target = lanes.find(l => l.id === music) ??
    lanes.find(l => !l.locked && /música|musica|music|bgm|soundtrack/i.test([l.label, ...l.clips.map(c => names.get(c.assetId))].join(' '))) ??
    lanes.find(l => !l.locked && l.clips.every(c => !c.linkId)) ?? lanes[0]
  const musicId = target?.id
  const voices = lanes.filter(l => l.id !== musicId)
  const transcript = useMemo(() => collectSpeech(doc, sequenceId, musicId), [doc, sequenceId, musicId])
  const source = voice === '' ? undefined : voices.find(l => l.id === voice) ?? (!transcript.speech.length ? voices[0] : undefined)
  const updates = useMemo(() => {
    if (!musicId) return []
    const speech = source ? source.clips.map(c => ({ start: c.start, end: clipTimelineEnd(c) })) : transcript.speech
    return previewDucking(doc, sequenceId, musicId, speech, { duckVolume, fadeDuration, pad })
  }, [doc, sequenceId, musicId, source, transcript, duckVolume, fadeDuration, pad])
  const dips = updates.reduce((total, u) => total + u.dips, 0)
  const reason = target?.locked ? 'La pista de música está bloqueada.'
    : !source && !transcript.speech.length ? 'Transcribe el audio o elige otra pista como voz.'
    : !updates.length ? 'No hay nuevas bajadas en clips editables que coincidan con la voz.' : undefined

  function apply() {
    const state = useEditorStore.getState()
    if (reason || state.doc !== doc || state.activeSequenceId !== sequenceId || state.gestureBase || state.movePreviewActive) {
      setStatus('Revisa la vista previa y termina cualquier edición en curso.')
      return
    }
    state.beginGesture()
    try {
      for (const { clip, volumeKeyframes } of updates) {
        const result = state.updateClip(clip.id, { volumeKeyframes })
        if (!result.applied) {
          state.cancelGesture(doc, useEditorStore.getState().doc, state.future)
          setStatus('No se pudo actualizar la pista. No se aplicaron cambios.')
          return
        }
      }
    } finally {
      state.endGesture()
    }
    setStatus('Ducking aplicado. Ctrl+Z restaura la mezcla anterior.')
  }

  if (!target) return <p className="text-label text-tx2">Añade música a una pista de audio activa para ajustar el volumen durante la voz.</p>
  return <div className="flex flex-col gap-2.5 text-body text-tx1" role="group" aria-label="Bajar música al hablar"
    data-editor-shortcuts="off" onChange={() => setStatus('')}>
    <Field label="Pista de música">{p => <Select {...p} value={musicId} onChange={e => setMusic(e.target.value)}>
      {lanes.map(l => <option key={l.id} value={l.id}>{l.label}{l.locked ? ' (bloqueada)' : ''}</option>)}
    </Select>}</Field>
    <Field label="Origen de voz" help={source ? 'Se usa la duración completa de cada clip de voz.' : undefined}>
      {p => <Select {...p} value={source?.id ?? ''} onChange={e => setVoice(e.target.value)}>
        <option value="">Subtítulos y transcripción</option>
        {voices.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
      </Select>}
    </Field>
    <Field label="Volumen durante la voz" aside="% del original">{p => <Input {...p} type="number" min={0} max={99}
      value={duckVolume} onChange={e => setDuckVolume(Math.min(99, Math.max(0, Number(e.target.value))))} />}</Field>
    <div className="grid grid-cols-2 gap-2">
      <Field label="Rampa" aside="s">{p => <Input {...p} type="number" min={0.01} max={5} step={0.01}
        value={fadeDuration} onChange={e => setFadeDuration(Math.min(5, Math.max(0.01, Number(e.target.value))))} />}</Field>
      <Field label="Margen" aside="s">{p => <Input {...p} type="number" min={0} max={5} step={0.01}
        value={pad} onChange={e => setPad(Math.min(5, Math.max(0, Number(e.target.value))))} />}</Field>
    </div>
    <p role="status" className="text-label text-tx2">{status || reason ||
      `${dips} ${dips === 1 ? 'bajada' : 'bajadas'} en ${updates.length} ${updates.length === 1 ? 'clip' : 'clips'}`}</p>
    {!!updates.length && <>
      <ul aria-label="Clips que bajarán de volumen" className="max-h-32 overflow-y-auto text-label">
        {updates.map(({ clip, dips }) => <li key={clip.id} className="flex gap-2 py-1">
          <span className="min-w-0 flex-1 truncate" title={names.get(clip.assetId)}>{names.get(clip.assetId) || clip.id}</span>
          <span className="font-mono text-tx2">{clip.start.toFixed(2)} s · {dips} ↓</span>
        </li>)}
      </ul>
      {updates.some(u => u.clip.volumeKeyframes?.length) && <p className="text-label text-warn">Se reemplazarán los puntos de volumen de estos clips.</p>}
    </>}
    <Button disabled={!!reason} disabledReason={reason} onClick={apply}>Aplicar ducking</Button>
  </div>
}
