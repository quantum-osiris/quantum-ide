// Tests for the notebook's syntax colouring (lib/osiris/highlight.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { escapeHtml, highlightCell, highlightWithClasses, HIGHLIGHT_STYLES } from "../lib/osiris/highlight.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

const STYLES = Object.values(HIGHLIGHT_STYLES)
const OPEN = /<span style="([^"]*)">/g
const unescape = (html) =>
  html.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&")

/** The text a reader sees: the markup removed and the entities decoded. */
const visibleText = (html) => unescape(html.replace(OPEN, "").replace(/<\/span>/g, ""))

/** Every [style, text] the highlighter wrapped, in order. */
const spans = (html) => [...html.matchAll(/<span style="([^"]*)">([^<]*)<\/span>/g)].map((m) => [m[1], unescape(m[2])])

function assertWellFormed(html, label) {
  // Only <span style="one of ours"> and </span>, never nested, and no other markup characters.
  const rest = html.replace(/<span style="([^"]*)">[^<]*<\/span>/g, (whole, style) => {
    assert.ok(STYLES.includes(style), `${label}: unexpected style ${style}`)
    return ""
  })
  assert.doesNotMatch(rest, /[<>"']/, `${label}: markup outside a span: ${rest.slice(0, 80)}`)
}

const BELL = `// The smallest organism: one gene, one instance, a Bell pair.
organism Bell {
  meta { author: "Devin Phillip Davis", purpose: "smoke test" }

  gene bell_pair() on a, b {
    helix a;          // H
    bond a, b;        // CX
    cleave a -> ca;
    cleave b -> cb;
  }

  genome {
    bell_pair() @ [0, 1];
  }
}
`

const SAMPLES = {
  bell: [BELL, "code"],
  python: [`from qiskit import QuantumCircuit\n# a comment with "quotes" and if/else\nqc = QuantumCircuit(2)\nprint(f"shots={1024}", 'x')\nfor i in range(3): x = i // 2\n`, "code"],
  sql: [`-- top variants\nSELECT gene, COUNT(*) AS n FROM genomic_variants WHERE chrom = 'chr7' AND pos > 1000 ORDER BY n DESC LIMIT 10;`, "genomic-query"],
  html: [`<script>alert("x")</script> & <img src=x onerror='alert(1)'> </span><span style="color:red">`, "code"],
  style_text: [`style="color:oklch(0.65 0.18 160);font-weight:700" organism 0.75 "0.18 85"`, "code"],
  markdown: [`## Title\n\n<b>bold</b> & "quotes" organism 42`, "markdown"],
  unbalanced: [`it's an "open string\nnext line 'another\n`, "code"],
  sequence: [`SEQUENCE: ATGC\nCODON_MAP: {"ATG": "M"}\nFOLDING: 0.93`, "dna-sequence"],
  empty: ["", "code"],
  unicode: [`# caf\u00e9 \u91cf\u5b50 \u{1f9ec}\nname = "\u039b\u03a6"`, "code"],
}

test("what the reader sees is exactly the source, for every sample", () => {
  for (const [name, [code, type]] of Object.entries(SAMPLES)) {
    assert.equal(visibleText(highlightCell(code, type)), code, name)
  }
})

test("the output holds only our own spans, never nested, with everything else escaped", () => {
  for (const [name, [code, type]] of Object.entries(SAMPLES)) {
    assertWellFormed(highlightCell(code, type), name)
  }
})

test("the Bell organism is coloured without leaking markup (the regression)", () => {
  const html = highlightCell(BELL, "code")
  // Before, the reader saw text such as: 0.75 0.18 85)">"color:oklch(0.65 0.18 160);font-weight:700">organism
  assert.ok(!visibleText(html).includes("oklch"))
  const found = spans(html)
  assert.deepEqual(found[0], [HIGHLIGHT_STYLES.comment, "// The smallest organism: one gene, one instance, a Bell pair."])
  assert.deepEqual(found[1], [HIGHLIGHT_STYLES.dna, "organism"])
  assert.ok(found.some(([style, text]) => style === HIGHLIGHT_STYLES.string && text === '"Devin Phillip Davis"'))
  assert.ok(found.some(([style, text]) => style === HIGHLIGHT_STYLES.comment && text === "// CX"))
  assert.deepEqual(
    found.filter(([style]) => style === HIGHLIGHT_STYLES.number).map(([, text]) => text),
    ["0", "1"],
  )
})

test("a token inside a comment or a string is not coloured a second time", () => {
  const found = spans(highlightCell(SAMPLES.python[0], "code"))
  assert.ok(found.some(([style, text]) => style === HIGHLIGHT_STYLES.comment && text === '# a comment with "quotes" and if/else'))
  assert.ok(found.some(([style, text]) => style === HIGHLIGHT_STYLES.string && text === 'f"shots={1024}"'))
  assert.deepEqual(
    found.filter(([style]) => style === HIGHLIGHT_STYLES.keyword).map(([, text]) => text),
    ["from", "import", "print", "for", "in"],
  )
  assert.deepEqual(
    found.filter(([style]) => style === HIGHLIGHT_STYLES.dna).map(([, text]) => text),
    ["QuantumCircuit", "qc", "QuantumCircuit"],
  )
  // `//` is floor division here, not a comment: the cell has no line that starts with it.
  assert.ok(found.some(([style, text]) => style === HIGHLIGHT_STYLES.number && text === "2"))
})

test("SQL cells colour keywords in any case, strings, numbers and -- comments", () => {
  const found = spans(highlightCell("select a from t where b = 'x y' and c > 10 -- note FROM", "genomic-query"))
  assert.deepEqual(found, [
    [HIGHLIGHT_STYLES.keyword, "select"],
    [HIGHLIGHT_STYLES.keyword, "from"],
    [HIGHLIGHT_STYLES.keyword, "where"],
    [HIGHLIGHT_STYLES.string, "'x y'"],
    [HIGHLIGHT_STYLES.keyword, "and"],
    [HIGHLIGHT_STYLES.sqlNumber, "10"],
    [HIGHLIGHT_STYLES.comment, "-- note FROM"],
  ])
})

test("markup in a cell is shown as text, never interpreted", () => {
  const html = highlightCell(SAMPLES.html[0], "code")
  assert.ok(!/<(?!span style="|\/span>)/.test(html), html)
  assert.ok(html.includes("&lt;script&gt;"))
  const markdown = highlightCell(SAMPLES.markdown[0], "markdown")
  assert.equal(markdown, escapeHtml(SAMPLES.markdown[0]))
  assert.ok(!markdown.includes("<"))
})

test("an unclosed quote does not swallow the following lines", () => {
  const found = spans(highlightCell('x = "open\ny = 1\n', "code"))
  assert.deepEqual(found, [[HIGHLIGHT_STYLES.number, "1"]])
})

test("the notebook page uses this module and no longer colours its own output", () => {
  const page = read("app/dna-notebook/page.tsx")
  assert.match(page, /import \{ highlightCell \} from "@\/lib\/osiris\/highlight"/)
  assert.match(page, /dangerouslySetInnerHTML=\{\{ __html: highlightCell\(cell\.content, cell\.type\) \}\}/)
  assert.equal(page.match(/dangerouslySetInnerHTML/g).length, 1)
  assert.doesNotMatch(page, /function highlightSyntax/)
})

// --- the IDE editor: the same pass, with class names ---------------------------------------------

const EDITOR_PALETTE = {
  word: (w) => (["ORGANISM", "META", "GENOME"].includes(w) ? "text-primary font-medium" : ["habitat", "qubit"].includes(w) ? "text-secondary" : w === "LAMBDA_PHI" ? "text-accent" : undefined),
  string: "text-chart-5",
  comment: "text-muted-foreground italic",
  number: "text-chart-4",
}
const EDITOR_CLASSES = ["text-primary font-medium", "text-secondary", "text-accent", "text-chart-5", "text-muted-foreground italic", "text-chart-4"]
const classText = (html) => unescape(html.replace(/<span class="[^"]*">/g, "").replace(/<\/span>/g, ""))
const classSpans = (html) => [...html.matchAll(/<span class="([^"]*)">([^<]*)<\/span>/g)].map((m) => [m[1], unescape(m[2])])

const EDITOR_SAMPLE = `# DNA::}{::LANG Organism Definition
ORGANISM BellStateOrganism {
    META {
        version: "1.0.0"
        habitat: "ibm_brisbane"
        consciousness_target: 0.7734
        LAMBDA_PHI: 2.176435e-8
    }
    GENOME { qubit q[2] }  # two qubits, class="x" <b>
}`

test("the editor overlay shows exactly the characters of the source", () => {
  const html = highlightWithClasses(EDITOR_SAMPLE, EDITOR_PALETTE)
  assert.equal(classText(html), EDITOR_SAMPLE)
  // Only our own spans, never nested, and nothing else that could be markup.
  const rest = html.replace(/<span class="([^"]*)">[^<]*<\/span>/g, (whole, className) => {
    assert.ok(EDITOR_CLASSES.includes(className), `unexpected class ${className}`)
    return ""
  })
  assert.doesNotMatch(rest, /[<>"']/)
})

test("the editor colours each token once, with keywords, types, constants, strings, numbers and comments", () => {
  const found = classSpans(highlightWithClasses(EDITOR_SAMPLE, EDITOR_PALETTE))
  const has = (className, text) => assert.ok(found.some(([c, t]) => c === className && t === text), `${className}: ${text}`)
  has("text-muted-foreground italic", "# DNA::}{::LANG Organism Definition")
  has("text-primary font-medium", "ORGANISM")
  has("text-primary font-medium", "META")
  has("text-chart-5", '"1.0.0"')
  has("text-chart-5", '"ibm_brisbane"')
  has("text-secondary", "habitat")
  has("text-accent", "LAMBDA_PHI")
  has("text-chart-4", "0.7734")
  has("text-chart-4", "2.176435e-8")
  // The comment is one token: the markup-looking text inside it is not coloured again.
  has("text-muted-foreground italic", '# two qubits, class="x" <b>')
  assert.ok(!found.some(([, t]) => t === '"x"'))
})

test("the editor page uses the shared pass and no longer rewrites its own output", () => {
  const page = read("app/ide-platform/editor/page.tsx")
  // The page now colours with the DNA-Lang variant of the same single pass (// and /* */ comments).
  assert.match(page, /import \{ highlightDnaLang \} from "@\/lib\/osiris\/highlight"/)
  assert.match(page, /highlightDnaLang\(code, \{/)
  assert.doesNotMatch(page, /highlighted\.replace\(/)
})
