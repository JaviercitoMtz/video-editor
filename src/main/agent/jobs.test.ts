import { describe, expect, it, vi } from 'vitest'
import { AgentJobManager } from './jobs'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('AgentJobManager', () => {
  it('reports progress and completes with a result', async () => {
    const manager = new AgentJobManager()
    const events = vi.fn()
    manager.subscribe(events)
    const created = manager.create('analysis', async ({ report }) => {
      report(0.5, 'halfway')
      return { scenes: 3 }
    })
    await tick()
    await tick()
    expect(manager.get(created.id)).toMatchObject({
      state: 'completed',
      progress: 1,
      result: { scenes: 3 }
    })
    expect(events).toHaveBeenCalled()
  })

  it('lists job summaries without cloning their result payloads', async () => {
    const manager = new AgentJobManager()
    const created = manager.create('analysis', async () => ({ samples: [1, 2] }))
    await tick()
    const clone = vi.spyOn(globalThis, 'structuredClone')
    try {
      expect(manager.list()[0]).not.toHaveProperty('result')
      expect(clone).toHaveBeenCalledOnce()
      expect(clone.mock.calls[0][0]).not.toHaveProperty('result')
      expect(manager.list(true)[0].result).toEqual(manager.get(created.id)?.result)
    } finally {
      clone.mockRestore()
    }
  })

  it('cancels a running job through AbortSignal', async () => {
    const manager = new AgentJobManager()
    const created = manager.create('long', ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    )
    await tick()
    manager.cancel(created.id)
    await tick()
    expect(manager.get(created.id)?.state).toBe('cancelled')
  })

  it('reports the actual outcome when cancellation arrives during a timeline commit', async () => {
    const manager = new AgentJobManager()
    let finish!: () => void
    const created = manager.create('edit', async ({ beginCommit }) => {
      beginCommit()
      await new Promise<void>(resolve => { finish = resolve })
      return { applied: true }
    })
    await tick()
    expect(manager.cancel(created.id)?.state).toBe('running')
    finish()
    await tick()
    expect(manager.get(created.id)).toMatchObject({ state: 'completed', result: { applied: true } })
  })
})
