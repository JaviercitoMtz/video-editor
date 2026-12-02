import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { createProject, normalizeProjectDocument } from '@shared/document/ops'
import { buildAss } from '@shared/subtitles/ass'
import { cssTextFont } from '@shared/subtitles/text-style'
import type { TextClip } from '@shared/types/document'
import { readProjectFile } from '../ipc/index'
import { ffmpegBin } from './bin-paths'

it('renders v1 and v2 subtitle files pixel identically after loading into v3', async () => {
  if (!ffmpegBin) throw new Error('Missing FFmpeg binary')
  const ffmpeg = ffmpegBin
  const work = mkdtempSync(join(tmpdir(), 'subtitle-schema-'))
  try {
    const doc = createProject({ name: 'Legacy typography', width: 640, height: 480 })
    const track = doc.tracks.find(t => t.kind === 'text')!
    const base: TextClip['style'] = {
      fontFamily: 'Montserrat', fontSize: 80.5, bold: true, italic: false,
      color: '#FFFFFF', outlineColor: '#000000', outlineWidth: 5.6,
      shadowColor: '#000000', shadowBlur: 8, shadowOffsetX: -2, shadowOffsetY: 4,
      x: 0.5, y: 0.25, align: 'center'
    }
    track.clips = [
      { id: 'a', start: 0, end: 1, text: 'Vámonos\nallá', style: base, source: 'manual' },
      { id: 'b', start: 0, end: 1, text: 'Caja', source: 'manual',
        style: { ...base, fontFamily: 'Poppins', fontSize: 64, background: '#FFEC3D', y: 0.8 } }
    ]
    const original = `[Script Info]
ScriptType: v4.00+
PlayResX: 640
PlayResY: 480
ScaledBorderAndShadow: yes
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: c0,Montserrat,81,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,6,8,5,0,0,0,1
Style: c1,Poppins,64,&H00FFFFFF,&H000000FF,&H003DECFF,&H00000000,-1,0,0,0,100,100,0,0,3,13,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,c0,,0,0,0,,{\\pos(320,120)}Vámonos\\Nallá
Dialogue: 0,0:00:00.00,0:00:01.00,c1,,0,0,0,,{\\pos(320,384)}Caja`
    const fonts = resolve('resources/fonts')
    mkdirSync(join(work, 'old-fonts'))
    for (const name of ['montserrat.ttf', 'poppins.ttf']) cpSync(join(fonts, name), join(work, 'old-fonts', name))
    cpSync(fonts, join(work, 'fonts'), { recursive: true })
    const render = (ass: string, fontsDir: string) => {
      writeFileSync(join(work, 'subs.ass'), ass)
      return execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=gray:s=640x480',
        '-vf', `ass=subs.ass:fontsdir=${fontsDir}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      { cwd: work, windowsHide: true, maxBuffer: 2 * 1024 * 1024 })
    }
    const before = render(original, 'old-fonts')
    expect(before.some(pixel => pixel > 240)).toBe(true)
    for (const schemaVersion of [undefined, 1, 2]) {
      const file = join(work, 'legacy.json')
      writeFileSync(file, JSON.stringify({ ...doc, schemaVersion }))
      const migrated = await readProjectFile(file)
      expect(migrated.schemaVersion).toBe(3)
      const clips = migrated.tracks.find(t => t.kind === 'text')!.clips
      expect(clips[0].style.fontSize).toBeCloseTo(80.5 / 1.562)
      expect(cssTextFont(clips[0].style, true)).toBe('700 80.5px "Montserrat"')
      expect(normalizeProjectDocument(migrated)).toEqual(migrated)
      expect(render(buildAss(clips, migrated.canvas), 'fonts').equals(before)).toBe(true)
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}, 60_000)
