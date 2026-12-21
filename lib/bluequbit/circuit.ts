/**
 * Deliberately small CPU capability profile. Validate before compiling so a
 * general-purpose syntax feature cannot expand unboundedly or silently lose
 * timing, classical destinations or control in translation.
 */
import { compileSource, sha256Hex, type CompileResult } from "../quantum/engine.ts"
import { hasUnpairedSurrogate, jcsCanonicalize, jcsSha256Hex } from "../osiris/jcs.ts"

export type IR = {
  qubits: number
  ops: { op: string; qubits: number[]; params: number[] }[]
  measurements: number[] // physical wire i maps to the classical bit at index i
}
export type Frozen = {
  source: string
  sourceSha256: string
  qasm: string
  qasmSha256: string
  ir: IR
  irSha256: string
}

const arity = new Map<string, number>([
  ["x",1], ["y",1], ["z",1], ["h",1], ["s",1], ["sdg",1], ["t",1], ["tdg",1], ["sx",1],
  ["rx",1], ["ry",1], ["rz",1], ["p",1], ["cx",2], ["cz",2], ["swap",2], ["rzz",2], ["ccx",3],
])
const rotates = new Set(["rx","ry","rz","p","rzz"])
const mapError = "Measure every qubit once at the end in wire order. Keep q[i] mapped to c[i]."
const profileError = "Use a static circuit with 1–12 qubits and 1–2,000 unitary operations."
const syntaxError = "This source is outside the BlueQubit CPU profile. Check the editor diagnostics."

function preflight(source: string) {
  if (typeof source !== "string" || !source.trim() || source.length > 65536 ||
      hasUnpairedSurrogate(source) || new TextEncoder().encode(source).length > 65536) {
    throw new Error("Use a nonempty UTF-8 source up to 64 KiB.")
  }
  const text = source.replace(/\/\/[^\n]*/g, "").trim()
  if (/\/\*|\*\/|\b(?:__proto__|prototype|constructor)\b/.test(text)) throw new Error(syntaxError)
  if (/\b(?:wait|delay|barrier|reset|recycle|if|when|while|for|switch|def|gate|inverse|ctrl|syndromes|readouts)\b/i.test(text)) {
    throw new Error("This CPU profile cannot preserve timing, barriers, resets, loops or classical control.")
  }
  if (/^OPENQASM\b/.test(text)) {
    // A flat register declaration and explicit operands avoid the general
    // reader's implicit registers, slot rounding and register-copy semantics.
    const lines = text.split(";").map(line => line.trim())
    const version = lines.shift()
    if ((version !== "OPENQASM 3.0" && version !== "OPENQASM 3") || lines.pop() !== "") throw new Error(syntaxError)
    if (lines[0] === 'include "stdgates.inc"') lines.shift()
    const n = /^qubit\[(\d+)\]\s+q$/.exec(lines.shift() ?? "")?.[1]
    if (!n || Number(n) > 12 || Number(n) < 1 || /^bit\[(\d+)\]\s+c$/.exec(lines.shift() ?? "")?.[1] !== n) {
      throw new Error("Declare matching qubit[n] q and bit[n] c registers for up to 12 qubits.")
    }
    if (lines.length > 2012) throw new Error(profileError)
    for (const line of lines) {
      if (line === "c = measure q" || line === "measure q -> c") continue
      if (/^c\[\d+\]\s*=\s*measure\s+q\[\d+\]$|^measure\s+q\[\d+\]\s*->\s*c\[\d+\]$/.test(line)) continue
      const match = /^([a-z]+)(?:\([0-9eEpi+*./\s-]+\))?\s+q\[\d+\](?:\s*,\s*q\[\d+\]){0,2}$/.exec(line)
      if (!match || !arity.has(match[1])) throw new Error(syntaxError)
    }
    return
  }
  if (!/^organism\b/.test(text) || (text.match(/\bgenome\s*\{/g) ?? []).length !== 1) throw new Error(syntaxError)
  const symbols = new Set<string>()
  for (const decl of text.matchAll(/\bgene\s+(\w+)\s*(?:\(([^)]*)\))?\s*(?:on\s+([^\n[{]+)|\[([^\]]+)\])\s*\{/g)) {
    const [, name, args, on, bracket] = decl
    if (symbols.has(name)) throw new Error("Gene names must be unique.")
    symbols.add(name)
    for (const list of [args?.trim(), on ?? bracket]) {
      if (!list) continue
      const names = list.split(",").map(s => s.trim())
      if (names.some(x => !/^[a-zA-Z_]\w*$/.test(x)) || new Set(names).size !== names.length) throw new Error(syntaxError)
    }
  }
  if ((text.match(/\bgene\b/g) ?? []).length !== symbols.size) throw new Error(syntaxError)
  // A gene may be expanded repeatedly, even from a very small genome.
  const statements = text.split(/[;\n]/).filter(x => x.trim()).length
  const calls = (text.match(/@/g) ?? []).length
  if (calls * Math.max(1, statements - calls) > 50000 || calls > 2012 || statements > 5000) throw new Error(profileError)
  for (const [, name, index] of text.matchAll(/->\s*(\w+)(?:\s*\[([^\]]*)\])?/g)) {
    if (index === undefined ? ["c", "out"].includes(name) : name !== "c" || !/^\d+$/.test(index.trim())) {
      throw new Error(mapError)
    }
  }
  if (/\[\s*,|,\s*,|,\s*\]|\breadout\s*\(\s*[^\s)]/.test(text)) throw new Error(syntaxError)
}

function normalized(c: CompileResult): IR {
  if (!c.ok || c.diagnostics.length || c.hasClassicalFeedForward || c.schedule || c.metrics.hasMidCircuitMeasurement || c.metrics.resets) {
    throw new Error(syntaxError)
  }
  const n = c.numQubits
  if (!Number.isInteger(n) || n < 1 || n > 12 || c.gates.length > 2000 + n) throw new Error(profileError)
  const ops: IR["ops"] = []
  const measurements: number[] = []
  const labels = new Set<string>()
  for (const g of c.gates) {
    if (g.condition || g.extraFlatClbits?.length || g.qubits.some(q => !Number.isSafeInteger(q) || q < 0 || q >= n)) {
      throw new Error(syntaxError)
    }
    if (g.op === "measure") {
      const q = g.qubits[0]
      const match = /^(\w+)_(\d+)$/.exec(g.clbit ?? "")
      if (g.qubits.length !== 1 || q !== measurements.length || !match || Number(match[2]) !== q ||
          (g.flatClbit !== undefined && g.flatClbit !== q)) throw new Error(mapError)
      const name = match[1]
      if (c.language === "openqasm" && name !== "c") throw new Error(mapError)
      if (c.language === "dna-lang") {
        const ordinal = /^c(\d+)$/.exec(name)
        if (ordinal && Number(ordinal[1]) !== q) throw new Error(mapError)
        if (/^c[a-l]$/.test(name) && name.charCodeAt(1) - 97 !== q) throw new Error(mapError)
        if (name !== "c" && name !== "out" && labels.has(name)) throw new Error(mapError)
        labels.add(name)
      }
      measurements.push(q)
      continue
    }
    if (measurements.length || arity.get(g.op) !== g.qubits.length || new Set(g.qubits).size !== g.qubits.length ||
        g.params.length !== (rotates.has(g.op) ? 1 : 0) || g.params.some(p => !Number.isFinite(p))) throw new Error(syntaxError)
    ops.push({op:g.op, qubits:[...g.qubits], params:[...g.params]})
  }
  if (measurements.length !== n) throw new Error(mapError)
  if (!ops.length || ops.length > 2000) throw new Error(profileError)
  return {qubits:n, ops, measurements}
}

export function prepareCircuit(source: string): Frozen {
  preflight(source)
  try {
    const c = compileSource(source)
    const ir = normalized(c)
    const qasm = c.openqasm3
    if (sha256Hex(source) !== c.sourceSha256 || sha256Hex(qasm) !== c.qasmSha256 ||
        jcsCanonicalize(normalized(compileSource(qasm))) !== jcsCanonicalize(ir)) throw new Error(syntaxError)
    return {source, sourceSha256:c.sourceSha256, qasm, qasmSha256:c.qasmSha256, ir, irSha256:jcsSha256Hex(ir)}
  } catch (err) {
    if (err instanceof Error && [mapError, profileError].includes(err.message)) throw err
    throw new Error(syntaxError)
  }
}
