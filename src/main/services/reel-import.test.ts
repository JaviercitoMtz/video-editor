import { expect, it } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reelLibraryHome } from './reel-import'

it('prefers the configured reel library, then the new default directory', async () => {
  const userDir = await mkdtemp(join(tmpdir(), 'reel-library-'))
  try {
    const legacyEnv = { CLIP_STUDIO_HOME: join(userDir, 'custom') } // Compatibility with v0.1.0.
    const legacyDir = join(userDir, '.clip-studio') // Compatibility with existing libraries.
    const preferred = join(userDir, '.mtz-reel')
    await mkdir(legacyDir)
    expect(await reelLibraryHome({}, userDir)).toBe(legacyDir)
    await mkdir(preferred)
    expect(await reelLibraryHome({}, userDir)).toBe(preferred)
    expect(await reelLibraryHome(legacyEnv, userDir)).toBe(legacyEnv.CLIP_STUDIO_HOME) // Compatibility with the legacy override.
    const current = join(userDir, 'current')
    expect(await reelLibraryHome({ ...legacyEnv, MTZ_REEL_HOME: current }, userDir)).toBe(current)
  } finally {
    await rm(userDir, { recursive: true, force: true })
  }
})
