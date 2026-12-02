import 'electron' // Resolve the lazy-installed binary before Vitest starts concurrent workers.
import { spawnSync } from 'child_process'
import { existsSync } from 'fs'
import { resolve } from 'path'
import ffmpegPath from 'ffmpeg-static'

// The integration tests (media probe, export runner) need real media to run.
// The fixtures are gitignored (binary), so regenerate them here when missing —
// this keeps `npm test` reproducible on a fresh clone and in CI.
function run(args: string[], label: string): void {
  if (!ffmpegPath) throw new Error('ffmpeg-static binary not found; cannot generate test fixtures')
  const res = spawnSync(ffmpegPath, args, { stdio: 'ignore' })
  if (res.status !== 0) throw new Error(`Failed to generate test fixture: ${label}`)
}

export default function setup(): void {
  const dir = resolve(process.cwd(), 'tests/fixtures')

  const video = resolve(dir, 'sample.mp4')
  if (!existsSync(video)) {
    run(
      [
        '-y',
        '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=30',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
        '-shortest', '-pix_fmt', 'yuv420p', video
      ],
      'sample.mp4'
    )
  }

  const image = resolve(dir, 'sample.png')
  if (!existsSync(image)) {
    run(['-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x240', '-frames:v', '1', image], 'sample.png')
  }
}
