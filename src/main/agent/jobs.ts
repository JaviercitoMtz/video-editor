import { InputError } from '@shared/document/validation-issue'

export type AgentJobState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface AgentJob<T = unknown> {
  id: string
  type: string
  state: AgentJobState
  progress: number
  message?: string
  createdAt: number
  startedAt?: number
  finishedAt?: number
  result?: T
  error?: string
  code?: string
  details?: unknown
}

export interface AgentJobContext {
  signal: AbortSignal
  report: (progress: number, message?: string) => void
  beginCommit: () => void
}

export type AgentJobRunner<T> = (context: AgentJobContext) => Promise<T>
export type AgentJobListener = (job: AgentJob) => void

interface InternalJob {
  value: AgentJob
  controller: AbortController
  committing?: boolean
}

function publicJob(job: AgentJob): AgentJob {
  return structuredClone(job)
}

export class AgentJobManager {
  private sequence = 0
  private readonly jobs = new Map<string, InternalJob>()
  private readonly listeners = new Set<AgentJobListener>()

  private active = 0
  private pending: (() => Promise<void>)[] = []
  constructor(private readonly maxRetained = 100, private readonly concurrency = 2) {}
  private drain(): void {
    while (this.active < this.concurrency && this.pending.length) {
      const run = this.pending.shift()!
      this.active++
      void run().finally(() => { this.active--; this.trim(); this.drain() })
    }
  }

  subscribe(listener: AgentJobListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(internal: InternalJob): void {
    const value = publicJob(internal.value)
    for (const listener of this.listeners) listener(value)
  }

  create<T>(type: string, runner: AgentJobRunner<T>): AgentJob {
    const now = Date.now()
    const id = `job_${now.toString(36)}_${(++this.sequence).toString(36)}`
    const internal: InternalJob = {
      value: { id, type, state: 'queued', progress: 0, createdAt: now },
      controller: new AbortController()
    }
    this.jobs.set(id, internal)
    this.trim()
    this.emit(internal)
    this.pending.push(() => this.run(internal, runner))
    queueMicrotask(() => this.drain())
    return publicJob(internal.value)
  }

  private async run<T>(internal: InternalJob, runner: AgentJobRunner<T>): Promise<void> {
    if (internal.controller.signal.aborted) {
      this.finishCancelled(internal)
      return
    }
    internal.value.state = 'running'
    internal.value.startedAt = Date.now()
    this.emit(internal)
    try {
      const result = await runner({
        signal: internal.controller.signal,
        beginCommit: () => {
          internal.controller.signal.throwIfAborted()
          internal.committing = true
        },
        report: (progress, message) => {
          if (internal.value.state !== 'running') return
          internal.value.progress = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0))
          internal.value.message = message
          this.emit(internal)
        }
      })
      if (internal.controller.signal.aborted) {
        this.finishCancelled(internal)
        return
      }
      internal.value.state = 'completed'
      internal.value.progress = 1
      internal.value.result = result
      internal.value.finishedAt = Date.now()
      this.emit(internal)
    } catch (error) {
      if (internal.controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        this.finishCancelled(internal)
        return
      }
      internal.value.state = 'failed'
      internal.value.error = error instanceof Error ? error.message : String(error)
      if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
        internal.value.code = error.code
      }
      if (error instanceof InputError) {
        internal.value.details = error.issue
      } else if (error instanceof Error && 'details' in error && error.details !== undefined) {
        internal.value.details = error.details
      }
      internal.value.finishedAt = Date.now()
      this.emit(internal)
    }
  }

  private finishCancelled(internal: InternalJob): void {
    if (internal.value.state === 'cancelled') return
    internal.value.state = 'cancelled'
    internal.value.message = 'Cancelled'
    internal.value.finishedAt = Date.now()
    this.emit(internal)
  }

  get(id: string): AgentJob | undefined {
    const job = this.jobs.get(id)
    return job ? publicJob(job.value) : undefined
  }

  list(includeResults = false): AgentJob[] {
    return [...this.jobs.values()]
      .map((job) => {
        if (includeResults) return publicJob(job.value)
        const { result: _result, ...summary } = job.value
        return publicJob(summary)
      })
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  cancel(id: string): AgentJob | undefined {
    const job = this.jobs.get(id)
    if (!job) return undefined
    if (!job.committing && (job.value.state === 'queued' || job.value.state === 'running')) {
      job.controller.abort()
      this.finishCancelled(job)
    }
    return publicJob(job.value)
  }

  private trim(): void {
    if (this.jobs.size <= this.maxRetained) return
    const removable = [...this.jobs.values()]
      .filter((job) => !['queued', 'running'].includes(job.value.state))
      .sort((a, b) => a.value.createdAt - b.value.createdAt)
    while (this.jobs.size > this.maxRetained && removable.length > 0) {
      this.jobs.delete(removable.shift()!.value.id)
    }
  }
}
