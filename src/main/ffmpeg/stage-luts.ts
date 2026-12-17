import { promises as fs } from 'fs'
import { join } from 'path'
import type { ProjectDocument } from '@shared/types/document'
import { invalidField } from '@shared/document/validation-issue'

export async function stageLuts(doc: ProjectDocument, work: string, signal?: AbortSignal): Promise<ProjectDocument> {
  // Stage external .cube files beside the filtergraph. Relative names avoid
  // Windows drive-letter/colon escaping inside ffmpeg's lut3d filter.
  let exportDoc = doc
  const lutPaths = [...new Set(
    doc.tracks
      .filter((track) => track.kind === 'video')
      .flatMap((track) => track.clips)
      .map((clip) => clip.adjust?.lutPath)
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
  )]
  if (lutPaths.length > 0) {
    const replacements = new Map<string, string>()
    for (let index = 0; index < lutPaths.length; index++) {
      signal?.throwIfAborted()
      const name = `lut-${index}.cube`
      const stat = await fs.stat(lutPaths[index])
      if (!stat.isFile() || stat.size <= 0 || stat.size > 64 * 1024 * 1024) {
        throw invalidField('export.doc.clips.adjust.lutPath', 'a non-empty .cube file no larger than 64 MiB', lutPaths[index], `Invalid LUT file: ${lutPaths[index]}`)
      }
      const handle = await fs.open(lutPaths[index], 'r')
      const headerBuffer = Buffer.alloc(Math.min(stat.size, 64 * 1024))
      try {
        await handle.read(headerBuffer, 0, headerBuffer.length, 0)
      } finally {
        await handle.close()
      }
      const header = headerBuffer.toString('utf8')
      if (!/(?:^|\n)\s*LUT_(?:1D|3D)_SIZE\s+\d+/i.test(header)) {
        throw invalidField('export.doc.clips.adjust.lutPath', 'a .cube file with a valid LUT size header', lutPaths[index], `Invalid .cube LUT: ${lutPaths[index]}`)
      }
      await fs.copyFile(lutPaths[index], join(work, name))
      replacements.set(lutPaths[index], name)
    }
    exportDoc = {
      ...doc,
      tracks: doc.tracks.map((track) =>
        track.kind === 'video'
          ? {
              ...track,
              clips: track.clips.map((clip) =>
                clip.adjust?.lutPath
                  ? {
                      ...clip,
                      adjust: {
                        ...clip.adjust,
                        lutPath: replacements.get(clip.adjust.lutPath) ?? clip.adjust.lutPath
                      }
                    }
                  : clip
              )
            }
          : track
      )
    }
  }
  return exportDoc
}
