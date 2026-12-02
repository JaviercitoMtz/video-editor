import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { convertReel, type PreviousReel } from '@shared/reel/convert'
import { IMAGE_EXTENSIONS, planReel, reelSource, SOUND_EXTENSIONS } from '@shared/reel/reel'
import { isRecord } from '@shared/document/validation'
import type { FileAsset, ProjectDocument } from '@shared/types/document'
import { probe } from './media'

async function isFile(path: string): Promise<boolean> {
  return (await fs.stat(path).catch(() => null))?.isFile() === true
}

function overlayFolder(): string {
  return app.isPackaged ? join(process.resourcesPath, 'reel') : join(__dirname, '../../resources/reel')
}

// Saved projects store absolute media paths. Restrict relocation to the four
// shipped overlays. If the installation moved, verify reel provenance too.
export async function restoreReelOverlayPaths(doc: ProjectDocument): Promise<void> {
  const legacy = /(?:^|[\\/])resources[\\/]clip-studio[\\/](vignette|speed-lines-[012])\.png$/i // Compatibility with v0.1.0 resources.
  const candidates = doc.assets.filter((a): a is FileAsset => a.type === 'image' && legacy.test(a.path))
  if (!candidates.length) return
  const folder = overlayFolder()
  const generated = new Set(doc.tracks.flatMap(track => track.kind === 'video'
    ? track.clips.filter(clip => clip.origin?.by === 'agent' && /^(vinetas:|titulo\/lineas\/)/.test(clip.origin.ref ?? '')).map(clip => clip.assetId)
    : []))
  await Promise.all(candidates.map(async asset => {
    const local = relative(dirname(dirname(asset.path)), dirname(folder)) === ''
    if ((local || generated.has(asset.id)) && !await isFile(asset.path)) {
      const [, name] = legacy.exec(asset.path)!
      asset.path = join(folder, name.toLowerCase() + '.png')
    }
  }))
}

async function existingFile(path: string, piece: string): Promise<string> {
  if (!await isFile(path)) throw new Error(`reel.json · ${piece}: no existe el archivo ${path}`)
  return fs.realpath(path)
}

function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path)
  return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

async function libraryFile(
  home: string, library: string, snapshot: string, name: string, extensions: string[], ref: string
): Promise<string> {
  for (const folder of [library, snapshot]) {
    for (const extension of extensions) {
      const path = join(folder, name + extension)
      if (await isFile(path)) return fs.realpath(path)
    }
    if (folder !== library || !extensions.includes('.png')) continue
    const index: unknown = await fs.readFile(join(home, 'memes-indice.json'), 'utf8').then(
      raw => { try { return JSON.parse(raw.replace(/^\uFEFF/, '')) } catch { return null } },
      () => null
    )
    if (!Array.isArray(index)) continue
    for (const entry of index) {
      if (!isRecord(entry) || entry.nombre !== name || typeof entry.archivo !== 'string') continue
      const path = resolve(home, entry.archivo)
      if (isInside(home, path) && extensions.includes(extname(path).toLowerCase()) && await isFile(path)) {
        const actual = await fs.realpath(path)
        if (isInside(home, actual)) return actual
      }
    }
  }
  throw new Error(`reel.json · ${ref}: «${name}» no existe en ${library} ni en ${snapshot}`)
}

export async function reelLibraryHome(env = process.env, userDir = homedir()): Promise<string> {
  const configured = env.MTZ_REEL_HOME ?? env.CLIP_STUDIO_HOME // Compatibility with older asset libraries.
  if (configured !== undefined) return resolve(configured)
  const preferred = join(userDir, '.mtz-reel')
  if ((await fs.stat(preferred).catch(() => null))?.isDirectory()) return preferred
  return join(userDir, '.clip-studio') // Compatibility with the original default library.
}

export async function readReelFolder(folder: string, previous?: PreviousReel) {
  const path = await fs.realpath(folder).catch(() => { throw new Error(`No existe la carpeta del reel: ${folder}`) })
  const spec = await existingFile(join(path, 'reel.json'), 'lista de ediciones')
  let raw: unknown
  try { raw = JSON.parse((await fs.readFile(spec, 'utf8')).replace(/^\uFEFF/, '')) }
  catch (error) { throw new Error(`No se pudo leer ${spec}: ${(error as Error).message}`) }

  const cache = new Map<string, Promise<FileAsset>>()
  const media = (path: string, ref: string): Promise<FileAsset> => {
    if (!cache.has(path)) {
      cache.set(path, probe(path).catch((error: Error) => {
        throw new Error(`reel.json · ${ref}: no se pudo leer ${path}. ${error.message}`)
      }))
    }
    return cache.get(path)!
  }
  const sourcePath = await existingFile(resolve(path, reelSource(raw)), 'fuente')
  const source = await media(sourcePath, 'fuente')
  if (source.type !== 'video' || !source.width || !source.height || !source.duration) {
    throw new Error(`reel.json · fuente: no es un video válido (${sourcePath})`)
  }
  const plan = planReel(raw, { width: source.width, height: source.height, duration: source.duration })
  const home = await reelLibraryHome()
  const overlays = overlayFolder()
  const imagePromises = plan.images.map(async (image): Promise<[string, FileAsset]> => {
    let imagePath: string
    if (image.file) {
      imagePath = await existingFile(resolve(path, image.file), image.ref)
      if (!isInside(path, imagePath)) throw new Error(`reel.json · ${image.ref}: imagen fuera de la carpeta del reel.`)
    } else {
      imagePath = await libraryFile(home, join(home, 'imagenes'), join(path, 'assets', 'img'),
        image.name, IMAGE_EXTENSIONS, image.ref)
    }
    return [image.name, await media(imagePath, image.ref)]
  })
  const soundPromises = plan.sounds.map(async (sound): Promise<[string, FileAsset]> => {
    const soundPath = await libraryFile(home, join(home, 'sonidos'), join(path, 'assets', 'sfx'),
      sound.name, SOUND_EXTENSIONS, sound.ref)
    return [sound.name, await media(soundPath, sound.ref)]
  })
  const overlay = async (name: string) => media(await existingFile(join(overlays, name), 'recurso del editor'), name)
  const [images, sounds, vignette, speedLines] = await Promise.all([
    Promise.all(imagePromises), Promise.all(soundPromises),
    plan.vignettes.length ? overlay('vignette.png') : undefined,
    plan.title ? Promise.all([0, 1, 2].map(phase => overlay(`speed-lines-${phase}.png`))) : undefined
  ])
  const key = process.platform === 'win32' ? path.toLowerCase() : path
  const converted = convertReel(plan, { source, images: new Map(images), sounds: new Map(sounds), vignette, speedLines },
    { key, name: basename(path), previous })
  const html = await fs.readFile(join(path, 'index.html'), 'utf8').catch(() => '')
  if (html.includes('data-composition-id=') && !html.includes('Plantilla fija del reel estilo TikTok')) {
    converted.notices.push({
      ref: 'index.html', type: 'omitted',
      reason: 'La carpeta contiene una composición HyperFrames personalizada. Sus capas externas a reel.json quedan fuera del proyecto.'
    })
  }
  if (isRecord(raw) && raw.salida === undefined && plan.hold) {
    const previous: unknown = await fs.readFile(join(path, 'resultado.json'), 'utf8').then(
      raw => { try { return JSON.parse(raw.replace(/^\uFEFF/, '')) } catch { return null } },
      () => null
    )
    if (isRecord(previous) && typeof previous.duracion === 'number' &&
      Math.abs(previous.duracion - plan.duration) < 1 / 30) {
      converted.notices.push({
        ref: 'salida', type: 'warning',
        reason: 'resultado.json registra una duración anterior sin la cola. Se aplicó la salida por defecto de la plantilla actual.'
      })
    }
  }
  return converted
}
