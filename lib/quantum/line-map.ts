/**
 * Source-line ↔ OpenQASM 3.0-line mapping for the side-by-side diff view, built only from what the real
 * compiler reports: `CompiledGate.line` (the source line of the statement that produced the gate) and the
 * engine's lowering layout (four header lines, then exactly one OpenQASM line per compiled gate, in order).
 *
 * For DNA-Lang, a gene body line maps to one OpenQASM line per genome invocation of that gene.
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import type { CompileResult } from "./engine.ts"

export const QASM_HEADER_LINES = 4

export interface LineMapping {
  gateIndex: number
  op: string
  /** 1-based line in the editor source. */
  sourceLine: number
  /** 1-based line in compile.openqasm3. */
  qasmLine: number
}

export interface LineMap {
  mappings: LineMapping[]
  sourceToQasm: Map<number, number[]>
  qasmToSource: Map<number, number>
}

export function buildLineMap(compile: Pick<CompileResult, "ok" | "gates" | "openqasm3">): LineMap {
  const mappings: LineMapping[] = []
  const sourceToQasm = new Map<number, number[]>()
  const qasmToSource = new Map<number, number>()
  if (!compile.ok) return { mappings, sourceToQasm, qasmToSource }
  compile.gates.forEach((g, i) => {
    const qasmLine = QASM_HEADER_LINES + 1 + i
    mappings.push({ gateIndex: i, op: g.op, sourceLine: g.line, qasmLine })
    const list = sourceToQasm.get(g.line)
    if (list) list.push(qasmLine)
    else sourceToQasm.set(g.line, [qasmLine])
    qasmToSource.set(qasmLine, g.line)
  })
  return { mappings, sourceToQasm, qasmToSource }
}
