// Pure greedy word-wrap shared by the canvas preview and the export path.
// The measurer is injected (canvas measureText in the renderer) so this stays
// testable and both engines wrap identically from the same input.

export const DEFAULT_TEXT_MAX_WIDTH = 0.9 // fraction of canvas width

// Wrap a single paragraph (no newlines) to maxPx. Words longer than maxPx are
// broken by characters so nothing can run off the canvas.
function wrapParagraph(text: string, maxPx: number, measure: (s: string) => number): string[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0)
  if (words.length === 0) return ['']
  const lines: string[] = []
  let line = ''

  const pushWord = (word: string): void => {
    const candidate = line ? `${line} ${word}` : word
    if (measure(candidate) <= maxPx) {
      line = candidate
      return
    }
    if (line) {
      lines.push(line)
      line = ''
    }
    if (measure(word) <= maxPx) {
      line = word
      return
    }
    // Oversized word: hard-break by characters.
    let chunk = ''
    for (const ch of word) {
      if (chunk && measure(chunk + ch) > maxPx) {
        lines.push(chunk)
        chunk = ch
      } else {
        chunk += ch
      }
    }
    line = chunk
  }

  for (const w of words) pushWord(w)
  if (line) lines.push(line)
  return lines
}

// Wrap full clip text: explicit newlines are preserved as paragraph breaks.
export function wrapText(
  text: string,
  maxPx: number,
  measure: (s: string) => number
): string[] {
  if (maxPx <= 0) return text.split(/\r?\n/)
  return text.split(/\r?\n/).flatMap((p) => wrapParagraph(p, maxPx, measure))
}
