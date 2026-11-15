/**
 * Syntax colouring for notebook cells, returned as an HTML string for dangerouslySetInnerHTML.
 *
 * The source is read once, left to right. Each token is escaped and wrapped at most once, and
 * the text between tokens is escaped, so the markup added here is never matched again and
 * nothing in the source can become markup.
 *
 * (The earlier version ran one regex after another over its own output. The string rule then
 * matched the style="..." attributes of the keyword spans, and a cell with a keyword in it was
 * shown with fragments of markup in the text.)
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export const HIGHLIGHT_STYLES = {
  keyword: "color:oklch(0.7 0.15 195);font-weight:700",
  dna: "color:oklch(0.65 0.18 160);font-weight:700",
  string: "color:oklch(0.75 0.18 85)",
  comment: "color:oklch(0.4 0.02 260);font-style:italic",
  number: "color:oklch(0.6 0.22 25)",
  sqlNumber: "color:oklch(0.65 0.18 160)",
} as const

const SQL_KEYWORDS = new Set(["SELECT","FROM","JOIN","ON","WHERE","AND","OR","ORDER","BY","LIMIT","DESC","ASC","AS","INSERT","UPDATE","DELETE","CREATE","DROP","ALTER","GROUP","HAVING","DISTINCT","LEFT","RIGHT","INNER","OUTER","COUNT","SUM","AVG","MAX","MIN","WITH"])
const CODE_KEYWORDS = new Set(["from","import","def","return","class","if","else","elif","for","while","try","except","with","as","in","and","or","not","True","False","None","print","yield","async","await","lambda"])
const DNA_KEYWORDS = new Set(["Organism","Codon","QuantumGate","CCCETracker","MolecularDock","ADMET","organism","evolve","allocate_qubits","measure","QuantumCircuit","qc"])

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

const span = (style: string, text: string): string => `<span style="${style}">${escapeHtml(text)}</span>`

// One alternative per token kind; the first group that matched says which kind it is.
const STRING = String.raw`f?"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`
const NUMBER = String.raw`\b\d+\.?\d*\b`
const WORD = String.raw`[A-Za-z_]\w*`
const HASH_COMMENTS = new RegExp(`(#[^\\n]*)|(${STRING})|(${NUMBER})|(${WORD})`, "g")
const HASH_AND_SLASH_COMMENTS = new RegExp(`(#[^\\n]*|//[^\\n]*)|(${STRING})|(${NUMBER})|(${WORD})`, "g")
const SQL = new RegExp(String.raw`(--[^\n]*)|('[^'\n]*')|(${NUMBER})|(${WORD})`, "g")

function colour(code: string, tokens: RegExp, word: (w: string) => string | undefined, numberStyle: string): string {
  let html = ""
  let last = 0
  for (const match of code.matchAll(tokens)) {
    const [text, comment, string, number] = match
    const start = match.index ?? 0
    html += escapeHtml(code.slice(last, start))
    if (comment !== undefined) html += span(HIGHLIGHT_STYLES.comment, text)
    else if (string !== undefined) html += span(HIGHLIGHT_STYLES.string, text)
    else if (number !== undefined) html += span(numberStyle, text)
    else {
      const style = word(text)
      html += style ? span(style, text) : escapeHtml(text)
    }
    last = start + text.length
  }
  return html + escapeHtml(code.slice(last))
}

/** `//` starts a comment in the organism DSL and in any cell that has a line beginning with it. */
function usesSlashComments(code: string): boolean {
  return /^\s*organism\s+\w+\s*\{/m.test(code) || /^\s*\/\//m.test(code)
}

/**
 * @param cellType the notebook's cell type: "markdown" is escaped and nothing else,
 *                 "genomic-query" is coloured as SQL, every other type as code.
 */
export function highlightCell(code: string, cellType: string): string {
  if (cellType === "markdown") return escapeHtml(code)
  if (cellType === "genomic-query") {
    return colour(code, SQL, (w) => (SQL_KEYWORDS.has(w.toUpperCase()) ? HIGHLIGHT_STYLES.keyword : undefined), HIGHLIGHT_STYLES.sqlNumber)
  }
  const tokens = usesSlashComments(code) ? HASH_AND_SLASH_COMMENTS : HASH_COMMENTS
  return colour(
    code,
    tokens,
    (w) => (CODE_KEYWORDS.has(w) ? HIGHLIGHT_STYLES.keyword : DNA_KEYWORDS.has(w) ? HIGHLIGHT_STYLES.dna : undefined),
    HIGHLIGHT_STYLES.number,
  )
}
