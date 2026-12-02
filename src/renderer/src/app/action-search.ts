// Tolerant search for the action search (Ctrl+K): no accents, no case, by
// words, with each action's own synonyms. Pure functions, unit-tested.

/** Lower case, no accents, anything that is not a letter or digit becomes a space. */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function words(text: string): string[] {
  const clean = normalize(text)
  return clean ? clean.split(' ') : []
}

export interface SearchableAction {
  id: string
  nombre: string
  grupo?: string
  palabras?: string[]
}

function tokenScore(token: string, nameWords: string[], name: string, keywordWords: string[][], groupWords: string[]): number {
  let best = 0
  for (const word of nameWords) {
    if (word === token) best = Math.max(best, 30)
    else if (word.startsWith(token)) best = Math.max(best, 22)
  }
  if (!best && token.length >= 3 && name.includes(token)) best = 12
  for (const keyword of keywordWords) {
    for (const word of keyword) {
      if (word === token) best = Math.max(best, 18)
      else if (word.startsWith(token)) best = Math.max(best, 14)
      else if (token.length >= 3 && word.includes(token)) best = Math.max(best, 6)
    }
  }
  if (!best && groupWords.some((word) => word.startsWith(token))) best = 4
  return best
}

/**
 * Score of an action for a query; 0 means it does not match. Every word of the
 * query must match a word of the name, a synonym or the group (prefix or, from
 * three letters on, inside a word). A name that starts with the query wins.
 */
export function scoreAction(action: SearchableAction, query: string): number {
  const tokens = words(query)
  if (!tokens.length) return 0
  const name = normalize(action.nombre)
  const nameWords = name.split(' ')
  const keywordWords = (action.palabras ?? []).map(words)
  const groupWords = action.grupo ? words(action.grupo) : []
  let total = 0
  for (const token of tokens) {
    const score = tokenScore(token, nameWords, name, keywordWords, groupWords)
    if (!score) return 0
    total += score
  }
  const whole = tokens.join(' ')
  if (name === whole) total += 60
  else if (name.startsWith(whole)) total += 40
  else if (keywordWords.some((keyword) => keyword.join(' ') === whole)) total += 8
  return total
}

/**
 * A match by a word of the name or by a whole synonym, as opposed to a loose
 * one (a synonym that only starts with the query, or the group).
 */
export function isStrongMatch(action: SearchableAction, query: string): boolean {
  return scoreAction(action, query) >= 20 * Math.max(1, words(query).length)
}

/** Matching actions, best first; ties keep the registry order. */
export function searchActions<T extends SearchableAction>(actions: readonly T[], query: string): T[] {
  return actions
    .map((action, index) => ({ action, index, score: scoreAction(action, query) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.action)
}

export interface SearchableText {
  id: string
  text: string
  start: number
}

/**
 * Text clips whose content holds every word of the query (inside words too:
 * «legen» finds «el legendario»). Texts that start with the query come first,
 * then by time.
 */
export function searchTexts<T extends SearchableText>(texts: readonly T[], query: string, limit = 8): T[] {
  const tokens = words(query)
  if (!tokens.length) return []
  const whole = tokens.join(' ')
  return texts
    .map((item) => ({ item, text: normalize(item.text) }))
    .filter(({ text }) => tokens.every((token) => text.includes(token)))
    .map(({ item, text }) => ({ item, rank: text.startsWith(whole) ? 0 : text.includes(whole) ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank || a.item.start - b.item.start)
    .slice(0, limit)
    .map((entry) => entry.item)
}

export interface SearchableMedia {
  id: string
  name: string
}

/** Media whose name holds every word of the query; names that start with it first. */
export function searchMedia<T extends SearchableMedia>(media: readonly T[], query: string, limit = 6): T[] {
  const tokens = words(query)
  if (!tokens.length) return []
  const whole = tokens.join(' ')
  return media
    .map((item, index) => ({ item, index, name: normalize(item.name) }))
    .filter(({ name }) => tokens.every((token) => name.includes(token)))
    .map((entry) => ({ ...entry, rank: entry.name.startsWith(whole) ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.item)
}

export interface UsageEntry {
  count: number
  /** Time of the last use (ms). */
  last: number
}
export type Usage = Record<string, UsageEntry>

export function recordUse(usage: Usage, id: string, now = Date.now()): Usage {
  return { ...usage, [id]: { count: (usage[id]?.count ?? 0) + 1, last: now } }
}

/**
 * What the empty search shows: the latest actions used and the most used ones
 * that are not already among the latest. Ids no longer known are dropped.
 */
export function rankUsage(usage: Usage, known: ReadonlySet<string>, recentLimit = 4, frequentLimit = 4): { recent: string[]; frequent: string[] } {
  const entries = Object.entries(usage).filter(([id]) => known.has(id))
  const recent = [...entries].sort((a, b) => b[1].last - a[1].last).slice(0, recentLimit).map(([id]) => id)
  const frequent = entries
    .filter(([id, entry]) => !recent.includes(id) && entry.count > 1)
    .sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last)
    .slice(0, frequentLimit)
    .map(([id]) => id)
  return { recent, frequent }
}
