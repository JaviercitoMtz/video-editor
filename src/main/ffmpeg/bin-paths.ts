import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

// When the app is packaged into app.asar the bundled native binaries can't be
// spawned from inside the archive; electron-builder unpacks them to
// app.asar.unpacked (see asar.unpack in electron-builder.yml). Rewrite the path
// so child_process targets the real file on disk. This is a no-op in dev and in
// tests, where the path has no `app.asar` segment.
function unpacked(p: string): string {
  return p.replace('app.asar', 'app.asar.unpacked')
}

export const ffmpegBin: string | null = ffmpegStatic ? unpacked(ffmpegStatic) : null
export const ffprobeBin: string = unpacked(ffprobeStatic.path)
