import { describe, expect, it } from 'vitest'
import { addSubtitleTrack, createProject, updateTrackState } from '../document/ops'
import { isProjectDocument } from '../document/validation'
import {
  fileSubtitleStyle, MAX_SUBTITLE_CHARS, MAX_SUBTITLE_CUES, parseSubtitles, serializeSubtitles,
  subtitleClips, SubtitleFileError, type SubtitleFormat
} from './files'

describe('subtitle files', () => {
  it('accepts BOM, CRLF, optional counters, multiline text and unsorted, overlapping SRT cues', () => {
    const srt = '\uFEFF4\r\n01:02:03,004 --> 01:02:04,005\r\n<b>¡Olé!</b>\r\nLínea dos\r\n  \r\n' +
      '01:02:02.100 --> 01:02:03.500\r\n<font color="#f00">A &amp; B</font><br>🎬'
    expect(parseSubtitles(srt, 'srt')).toEqual([
      { start: 3722.1, end: 3723.5, text: 'A & B\n🎬' },
      { start: 3723.004, end: 3724.005, text: '¡Olé!\nLínea dos' }
    ])
  })

  it('reads WebVTT metadata, identifiers, notes, settings and voice tags without rendering markup', () => {
    const vtt = [
      'WEBVTT - ES\nLanguage: es',
      'NOTE a note\nwith more lines',
      'STYLE\n::cue { color: pink }',
      'REGION\nid:example',
      'speaker A\n00:01.100 --> 00:02.500 align:start position:30%\n<v A><c.color>Hola</c> <00:01.200>tú</v>',
      '00:00:03.000 --> 00:01:00.000\n&lt;b&gt; 🎬 &amp; café'
    ].join('\n\n')
    expect(parseSubtitles(vtt, 'vtt')).toEqual([
      { start: 1.1, end: 2.5, text: 'Hola tú' }, { start: 3, end: 60, text: '<b> 🎬 & café' }
    ])
  })

  it.each(['srt', 'vtt'] as const)('round-trips original case, punctuation and Unicode in %s', format => {
    const cues = [
      { start: 0, end: 0.001, text: '2 < 3 & 3 > 1\nLiteral <b> y &lt;' },
      { start: 3600, end: 360001.006, text: '«Diálogo» 🎙️\nsegunda línea --> final' }
    ]
    const file = serializeSubtitles(cues, format)
    expect(parseSubtitles(file, format)).toEqual(cues)
    expect(serializeSubtitles([], format)).toBe('')
    expect(parseSubtitles(serializeSubtitles([{ start: 3599.9998, end: 3600.0001, text: 'uno\n\n\n dos' }], format), format))
      .toEqual([{ start: 3600, end: 3600.001, text: 'uno\n dos' }])
  })

  it('writes ordinary SubRip punctuation as-is and escapes WebVTT cue text', () => {
    const text = 'Pan & café · 1 < 2, 3 > 2'
    const cues = [{ start: 0, end: 1, text }]
    expect(serializeSubtitles(cues, 'srt')).toContain(text)
    expect(serializeSubtitles(cues, 'vtt')).toContain('Pan &amp; café · 1 &lt; 2, 3 &gt; 2')
  })

  it('reports malformed files before any import succeeds, without echoing caption text', () => {
    const cases: [SubtitleFormat, string, SubtitleFileError['problem'], number?][] = [
      ['vtt', '00:01.000 --> 00:02.000\nsecret', 'header', 1],
      ['vtt', 'WEBVTT\n00:01.000 --> 00:02.000\nsecret', 'header', 2],
      ['vtt', 'WEBVTT\n\nNOTE text', 'empty'],
      ['srt', '\uFEFF \n', 'empty'],
      ['srt', '00:00:00,001 --> 00:00:00,001\nsecret', 'timing', 1],
      ['srt', '1\n00:00:60,123 --> 00:01:02,000\nsecret', 'timing', 2],
      ['srt', '00:00:00,000 --> 00:00:01,000\nsecret\n\n2\nincorrect\nother', 'timing', 5],
      ['srt', '1\n00:00:00,000 --> 00:00:01,000\n', 'text', 3],
      ['srt', '00:00:00,000 --> 00:00:01,000\nsecret\n2\n00:00:01,000 --> 00:00:02,000\nmore', 'text', 2],
      ['srt', 'secret\0', 'encoding'],
      ['srt', 'x'.repeat(MAX_SUBTITLE_CHARS + 1), 'size'],
      ['srt', '00:00:00,000 --> 00:00:01,000\nx\n\n'.repeat(MAX_SUBTITLE_CUES + 1), 'size']
    ]
    for (const [format, content, problem, line] of cases) {
      const parse = () => parseSubtitles(content, format)
      expect(parse).toThrow(SubtitleFileError)
      expect(parse).toThrow(expect.objectContaining({ problem, line }))
      expect(parse).not.toThrow(/secret/)
    }
    expect(() => serializeSubtitles([{ text: 'one', start: 0, end: Infinity }], 'srt')).toThrow(SubtitleFileError)
  })

  it('exports visible captions by sequence and track, including locked captions but excluding titles by default', () => {
    const doc = createProject({ name: 'Captions', width: 1080, height: 1920 })
    const style = fileSubtitleStyle(doc.canvas)
    expect(style).toEqual(fileSubtitleStyle({ ...doc.canvas, width: 1920, height: 1080 }))
    const original = doc.tracks.find(t => t.kind === 'text')!
    original.clips = [
      { id: 'a', start: 0, end: 1, text: 'Intro', source: 'manual', style },
      { id: 'b', start: 3, end: 4, text: 'Voice', source: 'transcription', style },
      { id: 'c', start: 4, end: 5, text: ' \n ', source: 'agent', style }
    ]
    const cue = { start: 0, end: 1.5, text: 'File' }
    const main = addSubtitleTrack(doc, [cue], style, 1, null)
    expect(isProjectDocument(main)).toBe(true)
    const id = main.tracks.filter(t => t.kind === 'text').at(-1)!.id
    const locked = updateTrackState(main, id, { locked: true })
    const nested = addSubtitleTrack(locked, [cue], style, 1, 'nested')
    expect(subtitleClips(nested, null).map(c => c.text)).toEqual(['File', 'Voice'])
    expect(subtitleClips(nested, null, true).map(c => c.text)).toEqual(['Intro', 'File', 'Voice'])
    expect(subtitleClips(nested, null, true, id).map(c => c.text)).toEqual(['File'])
    expect(subtitleClips(nested, 'nested', true).map(c => c.text)).toEqual(['File'])
    expect(subtitleClips(updateTrackState(nested, id, { hidden: true }), null).map(c => c.text)).toEqual(['Voice'])
    expect(addSubtitleTrack(doc, [], style, 0, null)).toBe(doc)
    expect(() => addSubtitleTrack(doc, [cue], style, -1, null)).toThrow(/importSubtitles.at/)
    expect(() => addSubtitleTrack(doc, [cue], style, Number.MAX_VALUE, null)).toThrow(/importSubtitles.at/)
  })
})
