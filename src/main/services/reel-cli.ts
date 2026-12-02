import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { verifyDocument } from '@shared/agent/verification'
import { projectDuration } from '@shared/document/ops'
import { allowDocumentPaths, writeProjectFile } from '../ipc'
import { readReelFolder } from './reel-import'

export async function importReelFromCommandLine(args: string[]): Promise<void> {
  let result: Record<string, unknown>
  let code = 1
  try {
    const profile = process.env.VIDEO_EDITOR_REEL_CLI_PROFILE
    if (!profile) throw new Error('Ejecuta scripts/import-reel.cjs para convertir el reel.')
    app.setPath('userData', profile)
    app.setPath('sessionData', profile)
    const { values } = parseArgs({ args, options: { reel: { type: 'string' }, project: { type: 'string' } } })
    if (!values.reel || !values.project || extname(values.project).toLowerCase() !== '.json') {
      throw new Error('Uso: import-reel.cjs --reel <carpeta> --project <proyecto.json>')
    }
    const path = resolve(values.project)
    const actual = await fs.realpath(path).catch(() => path)
    const spec = await fs.realpath(join(resolve(values.reel), 'reel.json')).catch(() => undefined)
    const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
    if (spec && samePath(actual, spec)) throw new Error('El proyecto de salida sobrescribiría el reel.json original.')
    const { doc, notices } = await readReelFolder(resolve(values.reel))
    const verification = verifyDocument(doc)
    allowDocumentPaths(doc)
    await writeProjectFile(path, doc)
    result = { ok: true, path, duration: projectDuration(doc), notices, verification }
    code = 0
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  process.stdout.write(`${JSON.stringify(result)}\n`, () => app.exit(code))
}
