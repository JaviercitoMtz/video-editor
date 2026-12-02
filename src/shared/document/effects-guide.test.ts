import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { EFFECTS } from './effects'

it('documents every supported timeline effect in AGENTS.md', () => {
  const guide = readFileSync(new URL('../../../AGENTS.md', import.meta.url), 'utf8')
  const list = guide.split('Types: ')[1]?.split(' (pixel).')[0]
  const documentedTypes = [...(list ?? '').matchAll(/`([a-z-]+(?: \| [a-z-]+)*)`/g)]
    .flatMap(([, types]) => types.split(' | '))
  expect(documentedTypes.sort()).toEqual(EFFECTS.map(effect => effect.type).sort())
})
