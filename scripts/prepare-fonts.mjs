// Checks the checked-in legacy font files and restores a missing source from
// Google Fonts. The current static faces and metrics are built separately by
// generate-font-metrics.py and are also checked in.

import { mkdir, writeFile, readFile } from 'fs/promises'
import { existsSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(here, '../resources/fonts')

const BASE = 'https://github.com/google/fonts/raw/main/ofl'
// family family-internal-name → { file: output name, url: source TTF }
const FONTS = [
  { out: 'bebas-neue.ttf', url: `${BASE}/bebasneue/BebasNeue-Regular.ttf` },
  { out: 'anton.ttf', url: `${BASE}/anton/Anton-Regular.ttf` },
  { out: 'oswald.ttf', url: `${BASE}/oswald/Oswald%5Bwght%5D.ttf` },
  { out: 'montserrat.ttf', url: `${BASE}/montserrat/Montserrat%5Bwght%5D.ttf` },
  { out: 'poppins.ttf', url: `${BASE}/poppins/Poppins-Regular.ttf` },
  { out: 'roboto.ttf', url: `${BASE}/roboto/Roboto%5Bwdth%2Cwght%5D.ttf` }
]

// Valid sfnt signatures: 0x00010000 (TTF), 'OTTO' (CFF/OTF), 'true', 'ttcf'.
function isSfnt(buf) {
  if (buf.length < 4) return false
  const sig = buf.readUInt32BE(0)
  return sig === 0x00010000 || sig === 0x4f54544f || sig === 0x74727565 || sig === 0x74746366
}

async function main() {
  await mkdir(outDir, { recursive: true })
  let ok = 0
  for (const f of FONTS) {
    const dest = resolve(outDir, f.out)
    if (existsSync(dest) && isSfnt(await readFile(dest))) {
      console.log(`✓ ${f.out} (cached)`)
      ok++
      continue
    }
    try {
      const res = await fetch(f.url, { redirect: 'follow' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buf = Buffer.from(await res.arrayBuffer())
      if (!isSfnt(buf)) throw new Error('not a TTF/OTF (got HTML or junk)')
      await writeFile(dest, buf)
      console.log(`✓ ${f.out} (${(buf.length / 1024).toFixed(0)} kB)`)
      ok++
    } catch (e) {
      console.warn(`✗ ${f.out}: ${e instanceof Error ? e.message : e}`)
    }
  }
  console.log(`\n${ok}/${FONTS.length} fonts ready in resources/fonts/`)
  if (ok !== FONTS.length) process.exitCode = 1
}

main()
