import { randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { join } from 'path'

export interface AgentArtifactMeta {
  id: string
  type: string
  label: string
  createdAt: number
  revision?: string
  jobId?: string
  bytes: number
}

export interface AgentArtifact<T = unknown> {
  meta: AgentArtifactMeta
  data: T
}

export interface PutArtifactOptions {
  label?: string
  revision?: string
  jobId?: string
}

const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,159}$/
const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024

function safePart(value: string, fallback: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return normalized || fallback
}

function parseEnvelope(value: unknown): AgentArtifact | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const envelope = value as Partial<AgentArtifact>
  const meta = envelope.meta
  if (
    !meta ||
    typeof meta.id !== 'string' ||
    !SAFE_ID.test(meta.id) ||
    typeof meta.type !== 'string' ||
    typeof meta.label !== 'string' ||
    typeof meta.createdAt !== 'number' ||
    !Number.isFinite(meta.createdAt) ||
    typeof meta.bytes !== 'number' ||
    !Number.isFinite(meta.bytes)
  ) return null
  return { meta, data: envelope.data }
}

export class AgentArtifactStore {
  constructor(
    private readonly root: string,
    private readonly maxRetained = 200
  ) {}

  private pathFor(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error('Invalid artifact id')
    return join(this.root, `${id}.json`)
  }

  async put<T>(type: string, data: T, options: PutArtifactOptions = {}): Promise<AgentArtifactMeta> {
    const now = Date.now()
    const normalizedType = safePart(type, 'artifact')
    const id = `${normalizedType}_${now.toString(36)}_${randomUUID().replaceAll('-', '').slice(0, 12)}`
    const draftMeta: AgentArtifactMeta = {
      id,
      type: normalizedType,
      label: (options.label?.trim() || normalizedType).slice(0, 200),
      createdAt: now,
      revision: options.revision,
      jobId: options.jobId,
      bytes: 0
    }
    const first = JSON.stringify({ meta: draftMeta, data })
    const bytes = Buffer.byteLength(first)
    if (bytes > MAX_ARTIFACT_BYTES) throw new Error('Artifact exceeds the 20 MB limit')
    const meta = { ...draftMeta, bytes }
    const serialized = JSON.stringify({ meta, data })
    const destination = this.pathFor(id)
    const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`
    await fs.mkdir(this.root, { recursive: true })
    await fs.writeFile(temporary, serialized, 'utf8')
    await fs.rename(temporary, destination)
    await this.prune()
    return meta
  }

  async get<T = unknown>(id: string): Promise<AgentArtifact<T> | null> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.pathFor(id), 'utf8')) as unknown
      return parseEnvelope(parsed) as AgentArtifact<T> | null
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || error instanceof SyntaxError) return null
      throw error
    }
  }

  async list(): Promise<AgentArtifactMeta[]> {
    let names: string[]
    try {
      names = await fs.readdir(this.root)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const records: AgentArtifactMeta[] = []
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      try {
        const parsed = parseEnvelope(JSON.parse(await fs.readFile(join(this.root, name), 'utf8')))
        if (parsed) records.push(parsed.meta)
      } catch {
        // Ignore corrupt entries and files removed by a concurrent prune.
      }
    }
    return records.sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id))
  }

  async delete(id: string): Promise<boolean> {
    try {
      await fs.unlink(this.pathFor(id))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  private async prune(): Promise<void> {
    const records = await this.list()
    for (const record of records.slice(this.maxRetained)) {
      await this.delete(record.id)
    }
  }
}
