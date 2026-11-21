/**
 * Zero-dependency, XSS-safe ANSI SGR escape-code parser for React rendering.
 * Converts standard/bright 16-color foreground codes + bold/dim/reset into
 * structured styled spans without `dangerouslySetInnerHTML`.
 *
 * Uses only erasable TypeScript so `node --test` can load it directly.
 */

export interface AnsiSpan {
  text: string
  color?: string
  bold?: boolean
  dim?: boolean
}

const ANSI_FG_COLORS: Record<number, string> = {
  30: "#52525b", // black / zinc-600
  31: "#f87171", // red-400
  32: "#34d399", // emerald-400
  33: "#fbbf24", // amber-400
  34: "#60a5fa", // blue-400
  35: "#c084fc", // purple-400
  36: "#22d3ee", // cyan-400
  37: "#e4e4e7", // zinc-200
  90: "#71717a", // bright black / zinc-500
  91: "#fca5a5", // bright red
  92: "#6ee7b7", // bright emerald
  93: "#fde68a", // bright amber
  94: "#93c5fd", // bright blue
  95: "#d8b4fe", // bright purple
  96: "#67e8f9", // bright cyan
  97: "#ffffff", // bright white
}

const SGR_REGEX = /\x1b\[([0-9;]*)m/g

export function parseAnsi(text: string, defaultColor?: string): AnsiSpan[] {
  const spans: AnsiSpan[] = []
  let color = defaultColor
  let bold = false
  let dim = false
  let lastIndex = 0

  SGR_REGEX.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = SGR_REGEX.exec(text)) !== null) {
    if (match.index > lastIndex) {
      spans.push({
        text: text.slice(lastIndex, match.index),
        color,
        bold,
        dim,
      })
    }

    const codes = (match[1] || "0")
      .split(";")
      .map((c) => Number.parseInt(c, 10))

    for (const code of codes) {
      if (Number.isNaN(code) || code === 0) {
        color = defaultColor
        bold = false
        dim = false
      } else if (code === 1) {
        bold = true
      } else if (code === 2) {
        dim = true
      } else if (code === 22) {
        bold = false
        dim = false
      } else if (code === 39) {
        color = defaultColor
      } else if (ANSI_FG_COLORS[code]) {
        color = ANSI_FG_COLORS[code]
      }
    }

    lastIndex = SGR_REGEX.lastIndex
  }

  if (lastIndex < text.length) {
    spans.push({
      text: text.slice(lastIndex),
      color,
      bold,
      dim,
    })
  }

  return spans
}

/** Strips ANSI SGR escape sequences for plain-text clipboard copy and `.txt` export. */
export function stripAnsi(text: string): string {
  return text.replace(SGR_REGEX, "")
}
