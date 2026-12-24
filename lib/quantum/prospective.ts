/** Offline compiler records. Lookups must never interpret a URL as source code. */
import catalog from "./prospective-data.json" with { type: "json" }

export const PROSPECTIVE = Object.freeze(catalog.cases.map(item => Object.freeze(item)))
export type ResearchCase = typeof PROSPECTIVE[number]
export type ResearchFormat = "dna" | "qasm"
export const RESEARCH_BUILD = Object.freeze({
  compiler: catalog.compilerRevision, qiskit: catalog.qiskit, tolerance: catalog.tolerance,
  manifest: catalog.manifestSha256, verification: catalog.verificationSha256,
})

const indexed = new Map(PROSPECTIVE.map(item => [item.id, item]))
export function researchCase(id: string) {
  return indexed.get(id)
}

export function matchResearchSource(source: string) {
  const id = /^lang dna 0\.5;\norganism (P[456]_\w+) \{\n/.exec(source)?.[1]
  const entry = id ? researchCase(id) : undefined
  return entry && source === entry.dna ? entry : null
}

export function researchSelection(params: URLSearchParams) {
  if (["tau", "template", "project"].some(key => params.has(key)) ||
      params.getAll("research").length !== 1 || params.getAll("format").length !== 1) return null
  const item = researchCase(params.get("research") ?? "")
  const format = params.get("format")
  if (!item || (format !== "dna" && format !== "qasm")) return null
  return { item, format } as const
}

export function describeResearch({id, program}: ResearchCase) {
  const [, arm, basis] = id.split("_")
  if (program === "P4") {
    const deg = (41.843 + Number(arm.slice(1)) / 2).toFixed(3)
    return { title: deg + "° · " + basis.repeat(2) + (arm === "a20" ? " · target" : " · control"),
      ideal: basis === "X" ? "00 and 11 with equal probability" : "01 and 10 with equal probability" }
  }
  if (program === "P5") {
    const mode = arm === "idle" ? "Idle" : arm === "sync" ? "Synchronous" : "Staggered"
    return { title: mode + " · " + basis + " µs", ideal: "All eight bits return to zero" }
  }
  const name = arm === "plus" ? "GHZ+" : arm === "minus" ? "GHZ−" : arm === "one" ? "All ones" : "All zeros"
  const title = name + " · " + (basis === "Z" ? "Z basis" : basis === "0" ? "X basis" : "φ = " + basis + "π/18")
  if (arm === "one" || arm === "zero") return {title, ideal: basis === "Z" ? name : "Even and odd parity equally likely"}
  if (basis === "Z") return {title, ideal: "All zeros and all ones equally likely"}
  return {title, ideal: arm === "minus" || Number(basis) % 2 ? "Odd parity" : "Even parity"}
}
