import { compileLocalSource, stripCommentsPreserveLines, type CompileResult, type GenomeCall, type QubitExpectation } from "../quantum/engine.ts"
import { extractGeneCostSummaries } from "../quantum/gene-costs.ts"

export function compileInspection(source: string) {
  const calls: GenomeCall[] = []
  const compiled = compileLocalSource(source, { onGenomeCall: call => calls.push(call) })
  // Compiler columns refer to the comment-stripped stream. Preserve its exact
  // semantics while mapping selections back to UTF-16 offsets in the textarea.
  if (compiled.ok && calls.length && source.includes("/*")) {
    const offsets: number[] = []
    const stripped = stripCommentsPreserveLines(source, offsets)
    const starts = [0]
    for (let i = 0; i < stripped.length; i++) if (stripped[i] === "\n") starts.push(i+1)
    for (const call of calls) {
      const start = starts[call.line-1] + call.column-1
      const original = offsets[start]
      call.column = original - source.lastIndexOf("\n", original-1)
      call.text = source.slice(original, offsets[start + call.text.length-1] + 1)
    }
  }
  const genes = compiled.ok ? extractGeneCostSummaries(source, compiled) : []
  return { compiled, calls: compiled.ok ? calls : [], genes }
}
export type InspectionModel = ReturnType<typeof compileInspection>
export type Selection = { kind: "gene", name: string } | { kind: "qubit" | "gate" | "call" | "line", index: number }

// Calls on the same line may lower to completely different sets of gates.
export function selectionAt(model: InspectionModel, line: number, column?: number): Selection | null {
  if (!model.compiled.ok) return null
  const index = model.calls.findIndex(c => {
    const parts = c.text.split("\n"), offset = line - c.line
    return offset >= 0 && offset < parts.length && (column == null ||
      ((offset > 0 || column >= c.column) &&
        (offset < parts.length - 1 || column <= (offset ? 1 : c.column) + parts[offset].length)))
  })
  if (index >= 0) return { kind: "call", index }
  const gene = model.genes.find(g => line >= g.startLine && line <= g.endLine)
  if (gene) return { kind: "gene", name: gene.name }
  return model.compiled.gates.some(g => g.line === line) ? { kind: "line", index: line } : null
}

export function resolveInspection({ compiled, calls, genes }: InspectionModel, pick: Selection | null) {
  const lines = new Set<number>(), gateIndices: number[] = [], selected = new Set<number>()
  if (pick && compiled.ok) {
    const call = pick.kind === "call" ? calls[pick.index] : null
    const gene = pick.kind === "gene" ? genes.find(g => g.name === pick.name) : null
    if (gene) for (let n = gene.startLine; n <= gene.endLine; n++) lines.add(n)
    if (pick.kind === "qubit") selected.add(pick.index)
    compiled.gates.forEach((g, i) => {
      if ((call && i >= call.first && i < call.first + call.count)
          || (gene && g.line >= gene.startLine && g.line <= gene.endLine)
          || (pick.kind === "line" && g.line === pick.index)
          || (pick.kind === "gate" && i === pick.index)
          || (pick.kind === "qubit" && g.qubits.includes(pick.index))) {
        gateIndices.push(i)
        lines.add(g.line)
        if (pick.kind !== "qubit") g.qubits.forEach(q => selected.add(q))
      }
    })
    const indices = new Set(gateIndices)
    for (const c of calls) {
      for (let i = c.first; i < c.first + c.count; i++) {
        if (!indices.has(i)) continue
        c.text.split("\n").forEach((_, j) => lines.add(c.line + j))
        break
      }
    }
  }
  return { lines, gateIndices, qubits: [...selected].sort((a, b) => a - b) }
}

export function qubitSummary(compiled: CompileResult, q: number, state: QubitExpectation[]) {
  const gates = compiled.gates.filter(g => g.qubits.includes(q))
  const degree = new Set(gates.filter(g => g.qubits.length === 2).flatMap(g => g.qubits).filter(i => i !== q)).size
  const row = state.find(e => e.qubit === q)
  return `q[${q}] · ${gates.length} ops · 2Q degree ${degree} · ⟨X, Y, Z⟩ ` +
    (row ? [row.x, row.y, row.z].map(v => (Math.abs(v) < .0005 ? 0 : v).toFixed(3)).join(", ") : "unavailable")
}
