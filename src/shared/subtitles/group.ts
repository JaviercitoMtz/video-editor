// Regroup word-level Whisper timestamps into short, readable captions.
// Fixes the two failure modes of sentence chunks: several speakers crammed
// into one long caption, and captions whose window doesn't match the speech.

export interface Word {
  start: number
  end: number
  text: string
}

export interface Caption {
  start: number
  end: number
  text: string
}

export interface WordCaption extends Caption {
  words: Word[]
}

export interface GroupOptions {
  maxChars?: number // caption length cap (default 32 — phone-friendly)
  maxDuration?: number // seconds a caption may stay on screen
  maxGap?: number // silence between words that forces a new caption
}

export function groupWordsDetailed(words: Word[], opts: GroupOptions = {}): WordCaption[] {
  const maxChars = opts.maxChars ?? 32
  const maxDur = opts.maxDuration ?? 4.5
  const maxGap = opts.maxGap ?? 0.6

  const out: WordCaption[] = []
  let cur: Word[] = []
  const flush = (): void => {
    if (cur.length === 0) return
    const text = cur
      .map((w) => w.text.trim())
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (text) {
      out.push({
        start: cur[0].start,
        end: Math.max(cur[cur.length - 1].end, cur[0].start + 0.5),
        text,
        words: cur.map((word) => ({ ...word, text: word.text.trim() })).filter((word) => word.text)
      })
    }
    cur = []
  }

  for (const w of words) {
    if (!w.text.trim()) continue
    if (cur.length > 0) {
      const curText = cur.map((x) => x.text.trim()).join(' ')
      const gap = w.start - cur[cur.length - 1].end
      const dur = w.end - cur[0].start
      // Break on pauses, length, duration — and at sentence ends once the
      // caption is half full, so cuts land on natural boundaries.
      const sentenceEnd = /[.!?…]$/.test(cur[cur.length - 1].text.trim())
      if (
        gap > maxGap ||
        dur > maxDur ||
        curText.length + 1 + w.text.trim().length > maxChars ||
        (sentenceEnd && curText.length > maxChars * 0.5)
      ) {
        flush()
      }
    }
    cur.push(w)
  }
  flush()
  return out
}

export function groupWords(words: Word[], opts: GroupOptions = {}): Caption[] {
  return groupWordsDetailed(words, opts).map(({ words: _words, ...caption }) => caption)
}
