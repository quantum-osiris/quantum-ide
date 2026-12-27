import { verifyReceiptText } from "../bluequbit/receipt.ts"
import { jcsCanonicalize, parseJsonStrict } from "../osiris/jcs.ts"
import { isExcludedResearchItem } from "../osiris/research-exclusions.ts"
import { sha256Hex } from "../quantum/engine.ts"
import { DOI, MAX_LEDGER, privateText, type PaperSource } from "./research.ts"

export type Benchmark = {
  tier: "DRY-RUN" | "SIM" | "HW"
  run: string
  metric: string
  value: number | null
  uncertainty?: string | number | null
  n?: number
  seed?: number
  note?: string
}
type Ledger = { rows: Benchmark[], sha256: string, receipt?: string }
type Manuscript = {
  title: string
  author: string
  aim: string
  method: string
  discussion: string
  sources: PaperSource[]
  ledger?: Ledger
  artifact?: { doi: string, key: string, sha256: string }
}
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v)
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const text = (value: unknown, max: number): value is string => typeof value === "string" &&
  !!value.trim() && value.length <= max && !privateText.test(value) && !/[\p{Cc}\p{Cf}]/u.test(value)

const columns = ["tier", "run", "metric", "value", "uncertainty", "n", "seed", "note"]
// Experimental CSV uses one record per line, with quoted commas and doubled quotes.
// Keep the same strict row validation for both formats. An empty value is never zero.
function csvRows(raw: string) {
  function cells(line: string) {
    const fields: string[] = []
    const field = /(?:"((?:[^"]|"")*)"|([^",]*)),/gy
    const record = line + ","
    while (field.lastIndex < record.length) {
      const item = field.exec(record)
      if (!item || fields.length >= columns.length) throw Error()
      fields.push(item[1] === undefined ? item[2].trim() : item[1].replaceAll('""', '"'))
    }
    return fields
  }
  const lines = raw.trim().split(/\r?\n/)
  const keys = cells(lines[0])
  if (lines.length > 129 || keys.some(k => !columns.includes(k)) || new Set(keys).size !== keys.length) throw Error()
  return lines.slice(1).map(line => {
    const values = cells(line)
    if (values.length !== keys.length) throw Error()
    const row: Record<string, unknown> = {}
    keys.forEach((key, index) => {
      const value = values[index]
      if (!value) return
      if ((key === "value" || key === "uncertainty") && value === "null") row[key] = null
      else if (["value","uncertainty","seed","n"].includes(key) && /^-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/.test(value)) row[key] = Number(value)
      else row[key] = value
    })
    return row
  })
}

export function readBenchmark(raw: string): Ledger {
  let input: unknown
  try {
    if (new TextEncoder().encode(raw).length > MAX_LEDGER) throw Error()
    input = /^[\[{]/.test(raw.trimStart()) ? parseJsonStrict(raw, { maxBytes: MAX_LEDGER, maxDepth: 24 }) : csvRows(raw)
  } catch { throw Error("Use UTF-8 JSON or CSV up to 160 KiB, without duplicate keys or columns.") }
  const sha256 = sha256Hex(raw)
  if (object(input) && input.schema_version === "osiris.evidence-receipt.bluequbit.v1") {
    const result = input.result
    if (!verifyReceiptText(raw) || !object(result) || !object(result.counts) ||
        !number(result.shots) || typeof input.receipt_sha256 !== "string") throw Error("Receipt integrity check failed.")
    const n = result.shots
    const rows = Object.entries(result.counts).map(([bits, count]): Benchmark => ({
      run: String(result.providerJobId), metric: "Count " + bits, value: Number(count), n,
      note: "CPU simulation. Independent agreement check " + String(input.agreement) + ".",
      tier: "SIM",
    }))
    if (rows.length > 128) throw Error("This receipt has more than 128 outcomes. Select a smaller experiment.")
    return { rows, sha256, receipt: input.receipt_sha256 }
  }
  const keys = object(input) ? ["runs", "benchmarks", "results"].filter(k => Object.hasOwn(input, k)) : []
  if (keys.length > 1) throw Error("Choose one benchmark collection to avoid omitting data.")
  const list = object(input) ? input[keys[0]] : input
  if (!Array.isArray(list) || !list.length || list.length > 128) throw Error("Provide 1–128 benchmark rows or a BlueQubit receipt.")
  const rows = list.map((entry, index): Benchmark => {
    const fail = () => Error("Check benchmark row " + (index + 1) + " against the example format.")
    if (!object(entry)) throw fail()
    const { tier, run, metric, value, uncertainty, n, seed, note } = entry
    if ((tier !== "DRY-RUN" && tier !== "SIM" && tier !== "HW") || !text(metric, 120) ||
      (run !== undefined && !text(run, 96)) || (value !== null && !number(value)) ||
      (uncertainty != null && !text(uncertainty, 120) && !(number(uncertainty) && uncertainty >= 0)) ||
      (n !== undefined && !(number(n) && Number.isSafeInteger(n) && n >= 0)) ||
      (seed !== undefined && !(number(seed) && Number.isSafeInteger(seed))) ||
      (note !== undefined && !text(note, 300)) ||
      Object.keys(entry).some(k => !columns.includes(k))) throw fail()
    return { tier, run: run ?? String(index + 1), metric, value, uncertainty, n, seed, note }
  })
  return { rows, sha256 }
}

const latexChar: Record<string, string> = {
  "\\": "\\textbackslash{}", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}",
  "<": "\\textless{}", ">": "\\textgreater{}",
}
const latex = (s: string) => s.replace(/[\\{}%$&#_^~<>]/g, c => latexChar[c] ?? "\\" + c)
const md = (s: string) => s.replace(/[\\`*_[\]<>|#!~]/g, c => "\\" + c)
// Allow long run identifiers, seeds and decimals to break within narrow table columns.
function texCell(value: string) {
  return latex(value).replace(/(?=[a-z0-9]*\d)[A-Za-z0-9]{5,}/gi, word => word.replace(/(.{4})(?=.)/g, "$1\\allowbreak{}"))
}
const compact = (s: string) => s.replace(/\s+/g, " ").trim()

/** Extract a complete, question-relevant sentence. Never present an abstract as an independent measurement. */
function terms(s: string) {
  const skip = new Set(["from", "that", "this", "with", "their", "which", "have", "been", "using", "into", "these", "show", "under", "between", "through", "present", "paper", "study"])
  return new Set((s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter(t => !skip.has(t)))
}

export function literatureReview(sources: PaperSource[], aim: string) {
  const target = terms(aim)
  const counts = new Map<string, number>()
  const excerpts = sources.map(s => {
    const words = terms(s.title + " " + s.summary)
    for (const term of words) counts.set(term, (counts.get(term) ?? 0) + 1)
    const relevance = (sentence: string) => [...terms(sentence)].filter(t => target.has(t)).length
    const sentences = s.summary.split(/(?<=[.!?])\s+/).filter(t => /[.!?]$/.test(t))
    const passage = sentences.map(compact).filter(sentence => sentence.length >= 12 && sentence.length <= 340 && !sentence.includes("SYS-025-REDACTED"))
      .sort((a, b) => relevance(b) - relevance(a))[0]
    return { source: s, passage, matches: [...target].filter(term => words.has(term)) }
  })
  const shared = [...counts].filter(([, n]) => n > 1)
    .sort(([a, x], [b, y]) => Number(target.has(b)) - Number(target.has(a)) || y - x).slice(0, 4)
  const gaps = [...target].filter(t => !counts.has(t)).slice(0, 3)
  const datasets = sources.filter(s => s.kind === "dataset").length
  const synthesis = [
    "The selected Zenodo records include " + datasets + " dataset" + (datasets === 1 ? "" : "s") +
      " and " + (sources.length - datasets) + " other record" + (sources.length - datasets === 1 ? "" : "s") + ".",
    shared.length ? "The records overlap on " + shared.map(([t, n]) => t + " (" + n + " records)").join(", ") + "." : "",
    gaps.length ? "The selected titles and description excerpts do not explicitly mention " + gaps.join(", ") + "." : "",
    "The excerpts below reflect the authors’ public descriptions. Comparing numerical results requires matching protocols, units and evidence tiers.",
  ].filter(Boolean).join(" ")
  return { excerpts, synthesis }
}

function relevanceText(matches: string[]) {
  return matches.length ? "The title or description addresses " + matches.slice(0, 4).join(", ") + "." : ""
}

function bibEntry(s: PaperSource) {
  const fields = [
    "  title = {{" + latex(s.title) + "}}",
    s.authors.length && "  author = {" + s.authors.map(latex).join(" and ") + "}",
    /^\d{4}/.test(s.date) && "  year = {" + s.date.slice(0, 4) + "}",
    "  publisher = {Zenodo}",
    "  doi = {" + s.doi + "}",
    "  note = {\\url{https://doi.org/" + s.doi + "}}",
  ].filter(Boolean)
  return "@misc{zenodo" + s.id + ",\n" + fields.join(",\n") + "\n}"
}

export function manuscript(input: Manuscript) {
  const { sources, ledger, artifact } = input
  const [title, author, aim, method, discussion] = [input.title, input.author, input.aim, input.method, input.discussion].map(compact)
  if (![title, author, aim, method].every(Boolean)) throw Error("Enter a title, author, research question and method.")
  if (![title, author, aim, method, discussion].every(s => !s || text(s, 4000))) throw Error("Check for private data or invalid characters.")
  if (!sources.length && !ledger) throw Error("Select a Zenodo source or add experimental evidence.")
  if (sources.length > 10 || sources.some(s => !DOI.test(s.doi) || !/^[1-9]\d{0,14}$/.test(s.id) ||
      isExcludedResearchItem({ ...s, id: "zenodo:" + s.id })) || new Set(sources.map(s => s.doi.toLowerCase())).size !== sources.length ||
      new Set(sources.map(s => s.id)).size !== sources.length) throw Error("Check the selected DOI references.")
  if (artifact && (!ledger || artifact.sha256 !== ledger.sha256 || !sources.some(s => s.doi === artifact.doi))) {
    throw Error("Keep the verified artifact’s source selected or remove the imported ledger.")
  }
  const rows = ledger?.rows ?? []
  const nulls = rows.filter(r => r.value === null).length
  const missing = rows.filter(r => r.uncertainty == null).length
  const comparison = (["DRY-RUN", "SIM", "HW"] as const).map(tier => {
    const n = rows.filter(r => r.tier === tier).length
    return n ? n + " [" + tier + "]" : ""
  }).filter(Boolean).join(", ")
  const findings = rows.length
    ? "The benchmark includes " + rows.length + (rows.length === 1 ? " observation (" : " observations (") + comparison +
      "). We retained " + nulls + (nulls === 1 ? " null value. " : " null values. ") +
      "Uncertainty was unreported or null for " + missing + (missing === 1 ? " row." : " rows.")
    : "This review reports no new experimental measurements."
  const abstract = [aim, method, findings].join(" ")
  const methodology = [method, sources.length ? "We reviewed titles and public descriptions from the cited Zenodo records, prioritizing sentences relevant to the question." : "",
    ledger?.receipt ? "We checked receipt integrity and recompiled the reported simulator circuit. The receipt does not authenticate provider identity." : "",
    artifact ? "The verified input file " + artifact.key + " came from DOI " + artifact.doi + "." : "",
  ].filter(Boolean).join(" ")
  const limits = [discussion, rows.length ? "Evidence labels describe the supplied records. A dry run establishes no measurement. Simulation does not establish hardware performance. Hardware labels require independent provider evidence. Null values were retained and excluded from numerical interpretation." : ""].filter(Boolean).join(" ")
  const review = literatureReview(sources, aim)
  const mdReview = sources.length ? ["## Literature review", md(review.synthesis), ...review.excerpts.map(({ source:s, passage, matches }) =>
    "**" + md(s.title) + "** ([DOI " + s.doi + "](<https://doi.org/" + s.doi + ">)) " + md(relevanceText(matches)) +
      (passage ? "\n\n> " + md(passage) : "\n\nNo complete description excerpt was available."))].join("\n\n") : ""
  const texReview = sources.length ? ["\\section{Literature review}", latex(review.synthesis), ...review.excerpts.map(({ source:s, passage, matches }) =>
    "\\textbf{" + latex(s.title) + "} \\cite{zenodo" + s.id + "} " + latex(relevanceText(matches)) + " " +
      (passage ? "\\begin{quote}" + latex(passage) + "\\end{quote}" : "No complete description excerpt was available."))].join("\n\n") : ""
  const header = ["Evidence", "Run", "Metric", "Value", "Uncertainty", "N", "Seed"]
  const cells = rows.map(r => ["[" + r.tier + "]", r.run, r.metric, String(r.value),
    r.uncertainty === undefined ? "Unreported" : String(r.uncertainty), String(r.n ?? "--"), String(r.seed ?? "--")])
  const notes = rows.flatMap((r, i) => r.note ? ["Row " + (i+1) + ". " + r.note] : [])
  const mdResults = ledger ? ["| " + header.join(" | ") + " |", "| " + header.map(()=>"---").join(" | ") + " |",
    ...cells.map(row => "| " + [row[0], ...row.slice(1).map(md)].join(" | ") + " |"), "", ...notes.map(t=>"- " + md(t)), "",
    "Input SHA-256 ``" + ledger.sha256 + "``"].join("\n") : ""
  const texResults = ledger ? ["\\begingroup\\small\\setlength{\\tabcolsep}{3pt}",
    "\\begin{longtable}{p{.14\\linewidth}p{.12\\linewidth}p{.2\\linewidth}p{.11\\linewidth}p{.17\\linewidth}p{.06\\linewidth}p{.08\\linewidth}}",
    "\\toprule " + header.join(" & ") + " \\\\ \\midrule\\endhead",
    ...cells.map(row => row.map(s => "{" + texCell(s) + "}").join(" & ") + " \\\\"),
    "\\bottomrule\\end{longtable}\\endgroup", ...notes.map(s=>latex(s)+"\\par"), "Input SHA-256 \\nolinkurl{" + ledger.sha256 + "}"].join("\n") : ""
  const markdown = ["# " + md(title), md(author), "## Abstract", md(abstract), mdReview, "## Methodology", md(methodology),
    "## Results", md(findings), mdResults, limits && "## Discussion and limitations", md(limits),
    sources.length && "## References", ...sources.map(s => "- " + [s.authors.join(", "), s.title, s.date].filter(Boolean).map(md).join(". ") + ". <https://doi.org/" + s.doi + ">"),
  ].filter(Boolean).join("\n\n")
  const tex = ["% For Unicode text, compile with LuaLaTeX and BibTeX.", "\\documentclass[11pt]{article}", "\\usepackage[margin=1in]{geometry}", "\\usepackage{longtable,booktabs,hyperref}",
    "\\title{" + latex(title) + "}\\author{" + latex(author) + "}\\date{}", "\\begin{document}\\maketitle",
    "\\begin{abstract}" + latex(abstract) + "\\end{abstract}", texReview, "\\section{Methodology}", latex(methodology),
    "\\section{Results}", latex(findings), texResults, limits && "\\section{Discussion and limitations}", latex(limits),
    sources.length && "\\bibliographystyle{plain}\\bibliography{references}", "\\end{document}"].filter(Boolean).join("\n\n")
  const metadata = { title, creators:[{name:author}], description: abstract, upload_type:"publication", publication_type:"preprint",
    related_identifiers:sources.map(s=>({identifier:s.doi, relation:"cites", scheme:"doi"})) }
  const files = [
    { path:"paper.md", content:markdown + "\n" },
    { path:"paper.tex", content:tex + "\n" },
    { path:"references.bib", content:sources.map(bibEntry).join("\n\n") + "\n" },
    { path:"zenodo.json", content:JSON.stringify({metadata}, null, 2) + "\n" },
    { path:"benchmark.json", content:jcsCanonicalize(JSON.parse(JSON.stringify({schema:"qal.benchmark.v1", runs:rows,
      inputSha256:ledger?.sha256, receiptSha256:ledger?.receipt, artifact}))) + "\n" },
  ]
  if (new TextEncoder().encode(files.map(f => f.content).join("")).length > 384 * 1024) {
    throw Error("The manuscript exceeds 384 KiB. Reduce the number of references or rows.")
  }
  return files
}
