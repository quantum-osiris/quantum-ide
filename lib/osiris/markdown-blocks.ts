/**
 * Pure, XSS-safe Markdown block & inline AST parser for OSIRIS Copilot and Research Radar responses.
 *
 * Produces plain structured data (never HTML strings), rejecting `javascript:`, `data:`, and `vbscript:` links.
 * Erasable TypeScript, no external dependencies, so `node --test` loads and verifies it directly.
 */

export type InlineSpan =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "bold"; children: InlineSpan[] }
  | { kind: "italic"; children: InlineSpan[] }
  | { kind: "link"; label: string; href: string }

export type MarkdownBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; spans: InlineSpan[] }
  | { kind: "paragraph"; spans: InlineSpan[] }
  | { kind: "code"; language: string; code: string }
  | { kind: "list"; ordered: boolean; items: InlineSpan[][] }
  | { kind: "blockquote"; spans: InlineSpan[] }
  | { kind: "table"; headers: InlineSpan[][]; rows: InlineSpan[][][] }
  | { kind: "hr" }

export function isSafeHref(rawHref: string): boolean {
  const trimmed = rawHref.trim()
  if (!trimmed) return false
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true
  if (trimmed.startsWith("#")) return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:"
  } catch {
    return false
  }
}

const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\s]+\))/g

export function parseInlineSpans(input: string): InlineSpan[] {
  if (!input) return []
  const out: InlineSpan[] = []
  let lastIdx = 0
  INLINE_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = INLINE_TOKEN_RE.exec(input)) !== null) {
    if (match.index > lastIdx) {
      out.push({ kind: "text", text: input.slice(lastIdx, match.index) })
    }
    const token = match[0]
    if (token.startsWith("`") && token.endsWith("`")) {
      out.push({ kind: "code", text: token.slice(1, -1) })
    } else if (token.startsWith("**") && token.endsWith("**")) {
      out.push({ kind: "bold", children: [{ kind: "text", text: token.slice(2, -2) }] })
    } else if (token.startsWith("*") && token.endsWith("*")) {
      out.push({ kind: "italic", children: [{ kind: "text", text: token.slice(1, -1) }] })
    } else if (token.startsWith("[")) {
      const closeBracket = token.indexOf("](")
      const label = token.slice(1, closeBracket)
      const href = token.slice(closeBracket + 2, -1)
      if (isSafeHref(href)) {
        out.push({ kind: "link", label, href })
      } else {
        out.push({ kind: "text", text: label })
      }
    }
    lastIdx = match.index + token.length
  }
  if (lastIdx < input.length) {
    out.push({ kind: "text", text: input.slice(lastIdx) })
  }
  return out
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "")
  return trimmed.split("|").map((c) => c.trim())
}

function isTableDivider(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false
  const cells = splitTableRow(trimmed)
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")
  const blocks: MarkdownBlock[] = []
  let i = 0

  while (i < lines.length) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const language = trimmed.slice(3).trim().toLowerCase() || "text"
      i++
      const codeLines: string[] = []
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // consume closing fence
      blocks.push({ kind: "code", language, code: codeLines.join("\n") })
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: "hr" })
      i++
      continue
    }

    // ATX Heading (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = Math.min(4, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3 | 4
      blocks.push({ kind: "heading", level, spans: parseInlineSpans(headingMatch[2].trim()) })
      i++
      continue
    }

    // GFM Pipe Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const headers = splitTableRow(rawLine).map(parseInlineSpans)
      i += 2
      const rows: InlineSpan[][][] = []
      while (i < lines.length && lines[i].trim().includes("|") && !lines[i].trim().startsWith("```")) {
        rows.push(splitTableRow(lines[i]).map(parseInlineSpans))
        i++
      }
      blocks.push({ kind: "table", headers, rows })
      continue
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""))
        i++
      }
      blocks.push({ kind: "blockquote", spans: parseInlineSpans(quoteLines.join(" ")) })
      continue
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: InlineSpan[][] = []
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(parseInlineSpans(lines[i].trim().replace(/^[-*•]\s+/, "")))
        i++
      }
      blocks.push({ kind: "list", ordered: false, items })
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: InlineSpan[][] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(parseInlineSpans(lines[i].trim().replace(/^\d+\.\s+/, "")))
        i++
      }
      blocks.push({ kind: "list", ordered: true, items })
      continue
    }

    // Paragraph (coalesce consecutive plain lines)
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !(lines[i].trim().includes("|") && i + 1 < lines.length && isTableDivider(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim())
      i++
    }
    blocks.push({ kind: "paragraph", spans: parseInlineSpans(paraLines.join(" ")) })
  }

  return blocks
}
