import { expect, it } from 'vitest'
import { WorkQueue, resourceBudget } from './resources'

it('reserves CPU capacity and caps composition threads by available memory', () => {
  expect(resourceBudget(24, 27.7, 'balanced')).toEqual({ threads: 18, filterThreads: 8 })
  expect(resourceBudget(24, 27.7, 'performance')).toEqual({ threads: 22, filterThreads: 12 })
  expect(resourceBudget(4, 4, 'performance')).toEqual({ threads: 2, filterThreads: 2 })
  expect(resourceBudget(1, 1, 'balanced')).toEqual({ threads: 1, filterThreads: 1 })
})
it('bounds simultaneous work and releases the next slot after a failed task', async () => {
  const queue = new WorkQueue(1)
  let release!: () => void
  let secondStarted = false
  const first = queue.run(async () => { await new Promise<void>(r => { release = r }); throw new Error('failure') })
  const second = queue.run(async () => { secondStarted = true; return 42 })
  expect(secondStarted).toBe(false)
  release()
  await expect(first).rejects.toThrow('failure')
  await expect(second).resolves.toBe(42)
})
