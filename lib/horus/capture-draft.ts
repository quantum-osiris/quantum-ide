import { compileSource } from "../quantum/engine.ts"

export type CaptureMode = "research" | "code" | "circuit"
export const CAPTURE_EXAMPLE = "Prepare a Bell pair with YY readout."
const bytes = (value: string) => new TextEncoder().encode(value).length

function lineAt(text: string, position: number) {
  return 1 + (text.slice(0, position).match(/\r\n?|\n/g)?.length ?? 0)
}

// Only finite, unambiguous requests reach the compiler. Never treat text as instructions or code.
function circuit(text: string) {
  const request = text.trim().replace(/\s+/g, " ")
  const bell = /^(?:(?:prepare|create) )?(?:a )?bell (?:pair|state)(?: with)? (XX|YY|ZZ)(?: readout)?[.!]?$/i.exec(request)
  const ghz = /^(?:(?:prepare|create) )?(?:a )?GHZ state on ([3-9]|1[012]) qubits with Z readout[.!]?$/i.exec(request)
  if (!bell && !ghz) {
    throw new Error("Select one Bell pair with XX, YY or ZZ readout, or use “GHZ state on 4 qubits with Z readout” for a 3–12 qubit chain. Other instructions need manual review.")
  }
  const n = ghz ? Number(ghz[1]) : 2
  const basis = bell ? bell[1].toUpperCase() : "Z"
  const title = bell ? "Bell pair · " + basis : "GHZ · " + n + " qubits"
  const wires = Array.from({ length: n }, (_, i) => "q" + i)
  const gates = ["helix q0;", ...wires.slice(1).map((w, i) => "bond q" + i + ", " + w + ";")]
  for (const w of wires) {
    // S† = S³, followed by H to measure Y.
    if (basis === "YY") gates.push(...Array<string>(3).fill("s " + w + ";"))
    if (basis === "XX" || basis === "YY") gates.push("helix " + w + ";")
  }
  gates.push(...wires.map((w, i) => "cleave " + w + " -> c" + i + ";"))
  const code = [
    "organism " + (bell ? "BellPair" : "GHZChain") + " {",
    "  gene prepare() on " + wires.join(", ") + " {",
    ...gates.map(g => "    " + g),
    "  }", "", "  genome {", "    prepare() @ [" + wires.map((_, i) => i).join(", ") + "];", "  }", "}", "",
  ].join("\n")
  const compiled = compileSource(code)
  if (!compiled.ok || compiled.numQubits !== n || compiled.metrics.measurements !== n) {
    throw new Error("The local compiler rejected this proposal. No handoff is available.")
  }
  return { title, name: bell ? "bellpair.dna" : "ghz-chain.dna", code }
}

export function draftCapture(source: string, mode: CaptureMode, start = 0, end = source.length) {
  if (!["research", "code", "circuit"].includes(mode)) throw new Error("Choose a draft type.")
  if (!source.trim() || source.length > 300000 || bytes(source) > 300000 || source.includes("\0") || /[\ud800-\udfff]/u.test(source)) {
    throw new Error("Paste a passage of up to 300,000 UTF-8 bytes.")
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > source.length) {
    throw new Error("Select a nonempty passage.")
  }
  const excerpt = source.slice(start, end)
  if (!excerpt.trim() || /[\ud800-\udfff]/u.test(excerpt)) throw new Error("Select a complete passage.")
  if (/^https?:\/\/\S+$/i.test(excerpt.trim())) throw new Error("Paste the passage itself. Links are never opened.")
  const first = lineAt(source, start)
  const last = lineAt(source, end - 1)
  const lines = first === last ? "L" + first : "L" + first + "–L" + last
  const ref = lines + " in source.txt"
  const files: Record<string, string> = { "excerpt.txt": excerpt }
  let active: string
  let title: string
  let note: string
  if (mode === "circuit") {
    const result = circuit(excerpt)
    title = result.title
    active = result.name
    files[active] = result.code
    note = "Compiled locally. A single measurement basis cannot certify entanglement."
  } else if (mode === "research") {
    const bell = /\bbell (?:pair|state)\b/i.test(excerpt)
    active = "research.md"
    title = bell ? "Bell study" : "Research outline"
    files[active] = [
      "# " + title, "", "Source · " + ref + ". Review excerpt.txt before proceeding.", "",
      "## Question", bell ? "How does the Φ+ preparation compare with matched separable controls in XX, YY and ZZ?" : "What observation in the passage could be falsified?",
      "", "## Controls", bell ? "Compare |00⟩ and |++⟩ under matched conditions. Estimate (1 + XX − YY + ZZ) / 4 and its uncertainty for each preparation." : "Specify a baseline, an independent reference, and one negative control.",
      "", "## Before collecting data", "- Define the endpoint, units and rejection criterion.",
      "- Fix sample size, exclusions, randomization and analysis method.", "- Record provenance, missing data, failures and null outcomes.", "",
    ].join("\n")
    note = "Review the proposed question and controls before using this outline."
  } else {
    active = "inspect_excerpt.py"
    title = "Excerpt inspection"
    files[active] = [
      '"""Offline text inspection. Save beside excerpt.txt before use."""',
      "from pathlib import Path", "from hashlib import sha256", "",
      'raw = Path(__file__).with_name("excerpt.txt").read_bytes()',
      'text = raw.decode("utf-8")',
      'print({"bytes": len(raw), "lines": len(text.splitlines()), "words": len(text.split()),',
      '       "sha256": sha256(raw).hexdigest()})', "",
    ].join("\n")
    note = "Python template for text statistics and file integrity. The editor has not executed it."
  }
  const project = {
    schema: "horus.studio/1", id: crypto.randomUUID(), title, origin: "Quantum Agent Lab · pasted text",
    source, active, files, messages: [{ role: "assistant", text: "Draft from " + ref + ". " + note }],
  }
  if (bytes(JSON.stringify(project)) > 2097152) throw new Error("Choose a shorter passage to keep the project within 2 MiB.")
  return project
}
