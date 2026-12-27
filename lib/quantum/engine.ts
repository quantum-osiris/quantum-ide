/**
 * Deterministic DNA-Lang + OpenQASM 3.0 Compiler, Statevector, Trajectory & Tableau Simulator,
 * Stabilizer/Bloch Analyzer, QEC Syndrome Decoder, and FIPS 180-4 SHA-256 Receipt Engine.
 *
 * Strictly erasable TypeScript with zero Node-only or browser-only imports so it runs
 * identically in Next.js serverless routes (Vercel), client components, and `node --test`.
 */

import { matchResearchSource } from "./prospective.ts"
import { matchTauSource } from "./tau-family.ts"
import { readIdleSchedule, type IdleSchedule } from "./idle-schedule.ts"

import { MAX_TABLEAU_QUBITS, sampleTableau, usesTableau, type SimulationMode } from "./tableau.ts"
export { MAX_TABLEAU_QUBITS, canUseTableau, usesTableau, type SimulationMode } from "./tableau.ts"

export type GateOp =
  | "h"
  | "x"
  | "y"
  | "z"
  | "s"
  | "sdg"
  | "t"
  | "tdg"
  | "sx"
  | "rx"
  | "ry"
  | "rz"
  | "p"
  | "cx"
  | "cz"
  | "swap"
  | "rzz"
  | "ccx"
  | "reset"
  | "measure"

export interface CompilerDiagnostic {
  line: number
  column: number
  severity: "error" | "warning"
  message: string
}

export interface ClassicalBitCheck {
  reg: string
  bit: number
  expected: 0 | 1
}

export interface ClassicalCondition {
  checks: ClassicalBitCheck[]
  expr: string
}

export interface CompiledGate {
  op: GateOp
  qubits: number[]
  params: number[]
  clbit?: string
  flatClbit?: number
  /** Further classical slots that receive this measurement's result through bit copies (`b[i] = a[j]`). */
  extraFlatClbits?: number[]
  condition?: ClassicalCondition
  column: number
  line: number
}

export interface CircuitMetrics {
  numQubits: number
  depth: number
  totalOps: number
  oneQubitGates: number
  twoQubitGates: number
  threeQubitGates: number
  measurements: number
  resets: number
  hasMidCircuitMeasurement: boolean
  couplingEdges: Array<[number, number]>
}

export interface CompileResult {
  /** Present only on the supported flat profile. gates is the ideal kernel. */
  schedule?: IdleSchedule
  fixtureId?: string
  ok: boolean
  language: "dna-lang" | "openqasm"
  programName: string
  numQubits: number
  gates: CompiledGate[]
  openqasm3: string
  metrics: CircuitMetrics
  diagnostics: CompilerDiagnostic[]
  sourceSha256: string
  qasmSha256: string
  hasClassicalFeedForward?: boolean
}

/** Editor-only coordinates. Never serialize them into the IR or evidence record. */
export interface GenomeCall {
  line: number
  column: number
  text: string
  name: string
  first: number
  count: number
}

export interface CompileOptions {
  /** Explicit local simulation profile. Hardware adapters retain the legacy 64-wire ceiling. */
  localTableau?: boolean
  /** Preserve classical destinations for exports that report bits rather than wire-indexed readout. */
  preserveClassicalSlots?: boolean
  onGenomeCall?: (call: GenomeCall) => void
  /** Allow classical `if`/`when` conditions on bits not preceded by a mid-circuit measurement. */
  allowUnmeasuredConditionals?: boolean
}

export interface NoiseConfig {
  depolarizing1Q: number
  depolarizing2Q: number
  readoutError: number
}

export interface QubitExpectation {
  qubit: number
  x: number
  y: number
  z: number
  p1: number
  /** Tr(ρ²) of the reduced one-qubit state from the same statevector as X, Y and Z. */
  purity: number
}

export interface PauliCorrelator {
  label: string
  value: number
}

export interface ExecutionReceipt {
  receipt_version: "1.0"
  receipt_id: string
  engine: string
  evidence_class: "SIMULATED"
  hardware: false
  timestamp: string
  source_sha256: string
  qasm_sha256: string
  output_sha256: string
  receipt_sha256: string
  shots: number
  seed: number
  noise: NoiseConfig
  /**
   * Number of reset operations in the compiled circuit, present only when there is at least one. It is fixed by the
   * circuit that `qasm_sha256` commits to, so it is left out of the `receipt_sha256` preimage: the legacy v1 hash
   * stays identical across the TypeScript engine, the TypeScript verifier and the Python worker.
   */
  reset_count?: number
}

export interface SimulationResult {
  ok: boolean
  status: "COMPLETED" | "REJECTED"
  compile: CompileResult
  shots: number
  seed: number
  noise: NoiseConfig
  executionMs: number
  counts: Record<string, number>
  topOutcomes: Array<{ bitstring: string; count: number; observedProb: number; exactProb: number | null }>
  shannonEntropyBits: number
  qubitExpectations: QubitExpectation[]
  correlators: PauliCorrelator[]
  bellWitness: {
    applicable: boolean
    xx: number
    yy: number
    zz: number
    exactBellFidelity: number
    note: string
  } | null
  scientificNote: string
  receipt: ExecutionReceipt | null
  /**
   * One entry per reset operation in the compiled circuit (empty when there is none). The counts histogram keys
   * each qubit by its last measurement, so a reset wire can show an old result there; this list says where the
   * resets were and what they discarded.
   */
  resetEvents: ResetEvent[]
}

export interface ResetEvent {
  qubit: number
  /** 0-based index of the reset in `compile.gates`. */
  step: number
  line: number
  /** Shots in which the reset ran (fewer than `shots` when it sits under a classical condition). */
  firedShots: number
  /** Probability of |1> on the qubit just before the reset, averaged over the shots in which it ran. */
  meanPreResetP1: number | null
  /** The qubit is |0> after every reset. */
  postReset: 0
}

export interface QuantumTemplate {
  id: string
  title: string
  language: "dna-lang" | "openqasm"
  qubits: number
  category: "Entanglement" | "Error Correction" | "Hamiltonian" | "Benchmark"
  summary: string
  source: string
}

export const MAX_QUBITS = 12
export const MAX_COMPILE_QUBITS = 64
export const MAX_SHOTS_EXACT = 50000
export const MAX_SHOTS_TRAJECTORY = 4096

// ── Pure FIPS 180-4 SHA-256 (identical across Browser & Node 24) ──────────────

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLen = bytes.length * 8
  const padLen = ((bytes.length + 9 + 63) & ~63)
  const buf = new Uint8Array(padLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const dv = new DataView(buf.buffer)
  dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false)
  dv.setUint32(padLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(off + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("")
}

// ── Deterministic Mulberry32 PRNG (zero Math.random) ──────────────────────────

export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ── Safe Angle Expression Evaluator (`pi`, `+`, `-`, `*`, `/`, variables) ─────

function evalAngleExpr(raw: string, env: Record<string, number>, line: number): { ok: true; value: number } | { ok: false; error: CompilerDiagnostic } {
  const expr = raw.trim()
  if (!expr) {
    return { ok: false, error: { line, column: 1, severity: "error", message: "Empty parameter expression" } }
  }
  const tokens = expr.match(/[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?(?:e[+-]?\d+)?|[+\-*/()]/gi)
  if (!tokens || tokens.join("") !== expr.replace(/\s+/g, "")) {
    return {
      ok: false,
      error: { line, column: 1, severity: "error", message: `Invalid angle expression '${expr}'` },
    }
  }
  let pos = 0
  const peek = (): string | undefined => tokens[pos]
  const consume = (): string => tokens[pos++]

  function parsePrimary(): number {
    const tok = peek()
    if (!tok) throw new Error("Unexpected end of expression")
    if (tok === "+") {
      consume()
      return parsePrimary()
    }
    if (tok === "-") {
      consume()
      return -parsePrimary()
    }
    if (tok === "(") {
      consume()
      const val = parseAddSub()
      if (peek() !== ")") throw new Error("Missing closing ')'")
      consume()
      return val
    }
    consume()
    if (tok.toLowerCase() === "pi") return Math.PI
    if (tok.toLowerCase() === "tau") return Math.PI * 2
    if (tok in env) return env[tok]
    const num = Number(tok)
    if (!Number.isFinite(num)) throw new Error(`Unknown identifier '${tok}'`)
    return num
  }

  function parseMulDiv(): number {
    let left = parsePrimary()
    while (peek() === "*" || peek() === "/") {
      const op = consume()
      const right = parsePrimary()
      if (op === "/" && right === 0) throw new Error("Division by zero in angle expression")
      left = op === "*" ? left * right : left / right
    }
    return left
  }

  function parseAddSub(): number {
    let left = parseMulDiv()
    while (peek() === "+" || peek() === "-") {
      const op = consume()
      const right = parseMulDiv()
      left = op === "+" ? left + right : left - right
    }
    return left
  }

  try {
    const val = parseAddSub()
    if (pos !== tokens.length || !Number.isFinite(val)) {
      throw new Error(`Malformed expression '${expr}'`)
    }
    return { ok: true, value: val }
  } catch (err) {
    return {
      ok: false,
      error: {
        line,
        column: 1,
        severity: "error",
        message: err instanceof Error ? err.message : `Invalid expression '${expr}'`,
      },
    }
  }
}

// ── Comment Stripping Preserving Line Numbers ─────────────────────────────────

export function stripCommentsPreserveLines(source: string, offsets?: number[]): string {
  let out = ""
  let i = 0
  while (i < source.length) {
    if (source[i] === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++
      continue
    }
    if (source[i] === "/" && source[i + 1] === "*") {
      i += 2
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") { offsets?.push(i); out += "\n" }
        i++
      }
      i += 2
      continue
    }
    offsets?.push(i)
    out += source[i]
    i++
  }
  return out
}

interface RawInstruction {
  op: GateOp
  qubits: number[]
  params: number[]
  clbit?: string
  clReg?: { reg: string; bit: number }
  extraClRegs?: Array<{ reg: string; bit: number }>
  implicitSlot?: boolean
  condition?: ClassicalCondition
  line: number
}

const DNA_OP_MAP: Record<string, { op: GateOp; qubits: number; params: number }> = {
  helix: { op: "h", qubits: 1, params: 0 },
  h: { op: "h", qubits: 1, params: 0 },
  flip: { op: "x", qubits: 1, params: 0 },
  bit_flip: { op: "x", qubits: 1, params: 0 },
  xflip: { op: "x", qubits: 1, params: 0 },
  x: { op: "x", qubits: 1, params: 0 },
  yflip: { op: "y", qubits: 1, params: 0 },
  y_flip: { op: "y", qubits: 1, params: 0 },
  y: { op: "y", qubits: 1, params: 0 },
  zflip: { op: "z", qubits: 1, params: 0 },
  phase_flip: { op: "z", qubits: 1, params: 0 },
  z: { op: "z", qubits: 1, params: 0 },
  sgate: { op: "s", qubits: 1, params: 0 },
  s: { op: "s", qubits: 1, params: 0 },
  sdggate: { op: "sdg", qubits: 1, params: 0 },
  sdg: { op: "sdg", qubits: 1, params: 0 },
  tgate: { op: "t", qubits: 1, params: 0 },
  t: { op: "t", qubits: 1, params: 0 },
  tdggate: { op: "tdg", qubits: 1, params: 0 },
  tdg: { op: "tdg", qubits: 1, params: 0 },
  sx: { op: "sx", qubits: 1, params: 0 },
  twist: { op: "rz", qubits: 1, params: 1 },
  rz: { op: "rz", qubits: 1, params: 1 },
  fold: { op: "ry", qubits: 1, params: 1 },
  ry: { op: "ry", qubits: 1, params: 1 },
  rx: { op: "rx", qubits: 1, params: 1 },
  phase: { op: "p", qubits: 1, params: 1 },
  p: { op: "p", qubits: 1, params: 1 },
  bond: { op: "cx", qubits: 2, params: 0 },
  cx: { op: "cx", qubits: 2, params: 0 },
  cnot: { op: "cx", qubits: 2, params: 0 },
  cz: { op: "cz", qubits: 2, params: 0 },
  swap: { op: "swap", qubits: 2, params: 0 },
  rzz: { op: "rzz", qubits: 2, params: 1 },
  ccx: { op: "ccx", qubits: 3, params: 0 },
  toffoli: { op: "ccx", qubits: 3, params: 0 },
  reset: { op: "reset", qubits: 1, params: 0 },
  recycle: { op: "reset", qubits: 1, params: 0 },
}

interface GeneDef {
  name: string
  params: string[]
  qubits: string[]
  bodyStatements: Array<{ text: string; line: number }>
  line: number
}

function lineAtOffset(text: string, offset: number): number {
  let ln = 1
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") ln++
  }
  return ln
}

/**
 * Splits a DNA-Lang block into top-level statements separated by `;` OR `\n`,
 * while keeping `{ ... }`, `( ... )`, and `[ ... ]` groups intact on one statement.
 */
function splitDnaStatementsWithLines(block: string, baseOffset: number, fullText: string): Array<{ text: string; line: number; column: number }> {
  const out: Array<{ text: string; line: number; column: number }> = []
  let start = 0
  let braceDepth = 0
  let parenDepth = 0
  let bracketDepth = 0

  const flush = (endIdx: number) => {
    const raw = block.slice(start, endIdx)
    const trimmed = raw.trim()
    if (trimmed) {
      const leadingWs = raw.length - raw.trimStart().length
      const offset = baseOffset + start + leadingWs
      out.push({ text: trimmed, line: lineAtOffset(fullText, offset), column: offset - fullText.lastIndexOf("\n", offset - 1) })
    }
  }

  for (let i = 0; i < block.length; i++) {
    const ch = block[i]
    if (ch === "{") braceDepth++
    else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1)
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
        flush(i + 1)
        start = i + 1
        continue
      }
    } else if (ch === "(") parenDepth++
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1)
    else if (ch === "[") bracketDepth++
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1)

    if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && (ch === ";" || ch === "\n")) {
      flush(i)
      start = i + 1
    }
  }
  flush(block.length)
  return out
}

/**
 * Splits an OpenQASM 2.0/3.0 block into top-level statements:
 * - Simple statements end at `;` when outside `{ ... }` and `( ... )`
 * - Compound block statements (`gate ... { ... }`, `def ... { ... }`, `if (...) { ... }`, `for ... { ... }`)
 *   end at their matching closing `}` when `braceDepth` returns to 0.
 */
function splitQasmStatementsWithLines(block: string, baseOffset: number, fullText: string): Array<{ text: string; line: number }> {
  const out: Array<{ text: string; line: number }> = []
  let start = 0
  let braceDepth = 0
  let parenDepth = 0

  const flush = (endIdx: number) => {
    const raw = block.slice(start, endIdx)
    const trimmed = raw.trim()
    if (trimmed) {
      const leadingWs = raw.length - raw.trimStart().length
      out.push({ text: trimmed, line: lineAtOffset(fullText, baseOffset + start + leadingWs) })
    }
  }

  for (let i = 0; i < block.length; i++) {
    const ch = block[i]
    if (ch === "(") parenDepth++
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1)
    else if (ch === "{") braceDepth++
    else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1)
      if (braceDepth === 0 && parenDepth === 0) {
        flush(i + 1)
        start = i + 1
        continue
      }
    } else if (ch === ";" && braceDepth === 0 && parenDepth === 0) {
      flush(i)
      start = i + 1
    }
  }
  flush(block.length)
  return out
}

function parseIntegerLiteral(raw: string): number | null {
  const s = raw.trim()
  if (/^0b[01]+$/i.test(s)) return Number.parseInt(s.slice(2), 2)
  if (/^0x[0-9a-f]+$/i.test(s)) return Number.parseInt(s.slice(2), 16)
  if (/^[+-]?\d+$/.test(s)) return Number.parseInt(s, 10)
  return null
}

function parseClassicalConditionExpr(
  rawCond: string,
  env: Record<string, number>,
  bitRegSizes: Map<string, number>,
  measuredBitsSoFar: Set<string>,
  allowUnmeasured: boolean,
  line: number,
): { ok: true; condition: ClassicalCondition } | { ok: false; error: CompilerDiagnostic } {
  const trimmed = rawCond.trim()
  if (!trimmed) {
    return {
      ok: false,
      error: { line, column: 1, severity: "error", message: "Empty classical feed-forward condition." },
    }
  }
  if (trimmed.includes("||")) {
    return {
      ok: false,
      error: {
        line,
        column: 1,
        severity: "error",
        message: `Disjunctive '||' in condition '${trimmed}' must be split into separate conditional branches.`,
      },
    }
  }

  const parts = trimmed.split("&&").map((p) => p.trim())
  const checks: ClassicalBitCheck[] = []

  for (const part of parts) {
    // Form 1: reg[idxExpr] == val or reg[idxExpr] != val
    const predicate = /^(!?)\s*([A-Za-z_][A-Za-z0-9_]*\s*\[[^\]]+\])$/.exec(part)
    const scalar = /^(!?)\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(part)
    const comparison = predicate ? predicate[2] + (predicate[1] ? " == 0" : " == 1")
      : scalar && bitRegSizes.get(scalar[2]) === 1 ? scalar[2] + (scalar[1] ? "[0] == 0" : "[0] == 1") : part
    const bitCmp = /^([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*([^\]]+)\s*\]\s*(==|!=)\s*([01]|true|false)$/i.exec(comparison)
    if (bitCmp) {
      const reg = bitCmp[1]
      const idxEv = evalAngleExpr(bitCmp[2], env, line)
      if (!idxEv.ok) return { ok: false, error: idxEv.error }
      const bit = idxEv.value
      if (!Number.isInteger(bit) || bit < 0) {
        return {
          ok: false,
          error: { line, column: 1, severity: "error", message: `Invalid classical bit index '${bitCmp[2]}' in '${part}'.` },
        }
      }
      const rawVal = bitCmp[4].toLowerCase()
      const rhs: 0 | 1 = rawVal === "1" || rawVal === "true" ? 1 : 0
      const expected: 0 | 1 = bitCmp[3] === "==" ? rhs : rhs === 1 ? 0 : 1
      checks.push({ reg, bit, expected })
      continue
    }

    // Form 2: whole-register integer mask comparison `s == 0b1000` or `s == 7`
    const regCmp = /^([A-Za-z_][A-Za-z0-9_]*)\s*==\s*(0b[01]+|0x[0-9a-f]+|\d+)$/i.exec(part)
    if (regCmp) {
      const reg = regCmp[1]
      const maskVal = parseIntegerLiteral(regCmp[2])
      const literalWidth = /^0b[01]+$/i.test(regCmp[2]) ? regCmp[2].length - 2 : 0
      const regWidth = bitRegSizes.get(reg) ?? Math.max(1, literalWidth, maskVal !== null && maskVal > 0 ? Math.floor(Math.log2(maskVal)) + 1 : 1)
      // Never expand an untrusted register width into unbounded checks.
      if (regWidth > MAX_TABLEAU_QUBITS) {
        return { ok: false, error: { line, column: 1, severity: "error", message: "Classical register comparison exceeds the supported width." } }
      }
      if (maskVal === null || maskVal < 0 || maskVal >= (1 << Math.min(30, regWidth))) {
        return {
          ok: false,
          error: {
            line,
            column: 1,
            severity: "error",
            message: `Syndrome mask '${regCmp[2]}' exceeds width ${regWidth} of register '${reg}'.`,
          },
        }
      }
      for (let k = 0; k < regWidth; k++) {
        checks.push({ reg, bit: k, expected: k < 30 ? ((maskVal >> k) & 1) as 0 | 1 : 0 })
      }
      continue
    }

    return {
      ok: false,
      error: {
        line,
        column: 1,
        severity: "error",
        message: `Classical feed-forward conditional '${trimmed}' could not parse clause '${part}'.`,
      },
    }
  }

  if (!allowUnmeasured) {
    for (const chk of checks) {
      if (!measuredBitsSoFar.has(`${chk.reg}:${chk.bit}`)) {
        return {
          ok: false,
          error: {
            line,
            column: 1,
            severity: "error",
            message: `Classical feed-forward conditional 'if (${trimmed})' references unmeasured bit '${chk.reg}[${chk.bit}]' (not supported without a preceding mid-circuit measurement).`,
          },
        }
      }
    }
  }

  const expr = checks.map((c) => `${c.reg}[${c.bit}] == ${c.expected}`).join(" && ")
  return { ok: true, condition: { checks, expr } }
}

function invertUnitaryInstructions(
  instructions: RawInstruction[],
  geneName: string,
  callLine: number,
): { ok: true; inverted: RawInstruction[] } | { ok: false; error: CompilerDiagnostic } {
  const out: RawInstruction[] = []
  for (let i = instructions.length - 1; i >= 0; i--) {
    const ins = instructions[i]
    if (ins.op === "measure" || ins.op === "reset" || ins.condition) {
      return {
        ok: false,
        error: {
          line: callLine,
          column: 1,
          severity: "error",
          message: `Cannot apply inverse(${geneName}): gene contains non-unitary '${ins.op}' or conditional feed-forward.`,
        },
      }
    }
    if (ins.op === "rx" || ins.op === "ry" || ins.op === "rz" || ins.op === "p" || ins.op === "rzz") {
      out.push({ ...ins, params: [-ins.params[0]], line: callLine })
    } else if (ins.op === "s") {
      out.push({ ...ins, op: "sdg", line: callLine })
    } else if (ins.op === "sdg") {
      out.push({ ...ins, op: "s", line: callLine })
    } else if (ins.op === "t") {
      out.push({ ...ins, op: "tdg", line: callLine })
    } else if (ins.op === "tdg") {
      out.push({ ...ins, op: "t", line: callLine })
    } else if (ins.op === "sx") {
      // SX^3 = X * SX = SX^\dagger (exact unitary inverse)
      out.push({ op: "x", qubits: [...ins.qubits], params: [], line: callLine })
      out.push({ op: "sx", qubits: [...ins.qubits], params: [], line: callLine })
    } else {
      // Self-inverse: h, x, y, z, cx, cz, swap, ccx
      out.push({ ...ins, qubits: [...ins.qubits], params: [...ins.params], line: callLine })
    }
  }
  return { ok: true, inverted: out }
}

// ── DNA-Lang `organism` Parser (v0.4 + v2 Dynamic QEC) ────────────────────────

function compileDnaLang(cleaned: string, sourceSha256: string, options?: CompileOptions): CompileResult {
  const wireLimit = options?.localTableau ? MAX_TABLEAU_QUBITS : MAX_COMPILE_QUBITS
  const diagnostics: CompilerDiagnostic[] = []
  const orgMatch = /^\s*organism\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([\s\S]*)\}\s*$/.exec(cleaned)
  if (!orgMatch) {
    diagnostics.push({
      line: 1,
      column: 1,
      severity: "error",
      message: "Expected `organism <Name> { gene ... genome { ... } }` declaration.",
    })
    return buildRejectedCompile("dna-lang", "InvalidOrganism", diagnostics, sourceSha256)
  }

  const programName = orgMatch[1]
  const innerStart = cleaned.indexOf("{") + 1
  const inner = orgMatch[2]

  const genes = new Map<string, GeneDef>()
  let genomeBody: { content: string; offset: number } | null = null
  let declaredQubits = 0
  const bitRegSizes = new Map<string, number>()

  let cursor = 0
  while (cursor < inner.length) {
    while (cursor < inner.length && /[\s;]/.test(inner[cursor])) cursor++
    if (cursor >= inner.length) break

    const rest = inner.slice(cursor)

    // DNA-Lang v2 header declarations: `qubits 6`, `syndromes 4`, `readouts 5`
    const headerDecl = /^(qubits|syndromes|readouts)\s+(\d+)(?=\s|;|$)/.exec(rest)
    if (headerDecl) {
      const kind = headerDecl[1]
      const count = Number(headerDecl[2])
      const declLine = lineAtOffset(cleaned, innerStart + cursor)
      if (!Number.isInteger(count) || count < 1 || count > wireLimit) {
        diagnostics.push({
          line: declLine,
          column: 1,
          severity: "error",
          message: `Declaration '${kind} ${count}' out of supported range 1..${wireLimit}.`,
        })
      } else if (kind === "qubits") {
        declaredQubits = Math.max(declaredQubits, count)
      } else if (kind === "syndromes") {
        bitRegSizes.set("s", count)
      } else if (kind === "readouts") {
        bitRegSizes.set("m", count)
        bitRegSizes.set("out", count)
      }
      cursor += headerDecl[0].length
      continue
    }

    // Supports both `gene name(params) on q0, q1 {` and `gene name(params) [q0, q1] {`
    const geneHead =
      /^gene\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*\(([^)]*)\))?\s*(?:on\s+([^\n[{]+)|\[\s*([^\]]+)\s*\])\s*\{/.exec(rest)
    if (geneHead) {
      const name = geneHead[1]
      const params = (geneHead[2] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
      const rawWireList = geneHead[3] ?? geneHead[4] ?? ""
      const qubits = rawWireList
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
      const braceOpen = cursor + geneHead[0].length - 1
      let depth = 1
      let p = braceOpen + 1
      while (p < inner.length && depth > 0) {
        if (inner[p] === "{") depth++
        else if (inner[p] === "}") depth--
        p++
      }
      if (depth !== 0) {
        diagnostics.push({
          line: lineAtOffset(cleaned, innerStart + cursor),
          column: 1,
          severity: "error",
          message: `Unclosed brace in gene '${name}'.`,
        })
        break
      }
      const bodyStr = inner.slice(braceOpen + 1, p - 1)
      genes.set(name, {
        name,
        params,
        qubits,
        bodyStatements: splitDnaStatementsWithLines(bodyStr, innerStart + braceOpen + 1, cleaned),
        line: lineAtOffset(cleaned, innerStart + cursor),
      })
      cursor = p
      continue
    }

    const genomeHead = /^genome\s*\{/.exec(rest)
    if (genomeHead) {
      const braceOpen = cursor + genomeHead[0].length - 1
      let depth = 1
      let p = braceOpen + 1
      while (p < inner.length && depth > 0) {
        if (inner[p] === "{") depth++
        else if (inner[p] === "}") depth--
        p++
      }
      if (depth !== 0) {
        diagnostics.push({
          line: lineAtOffset(cleaned, innerStart + cursor),
          column: 1,
          severity: "error",
          message: "Unclosed brace in `genome` block.",
        })
        break
      }
      genomeBody = { content: inner.slice(braceOpen + 1, p - 1), offset: innerStart + braceOpen + 1 }
      cursor = p
      continue
    }

    const badToken = rest.split(/\s+/)[0] || rest.slice(0, 16)
    diagnostics.push({
      line: lineAtOffset(cleaned, innerStart + cursor),
      column: 1,
      severity: "error",
      message: `Unexpected token '${badToken}' inside organism '${programName}'. Expected 'gene' or 'genome'.`,
    })
    break
  }

  if (!genomeBody) {
    diagnostics.push({
      line: 1,
      column: 1,
      severity: "error",
      message: `Organism '${programName}' has no 'genome { ... }' execution block.`,
    })
    return buildRejectedCompile("dna-lang", programName, diagnostics, sourceSha256)
  }

  const rawInstructions: RawInstruction[] = []
  const measuredBitsSoFar = new Set<string>()
  let maxQubitIndex = declaredQubits > 0 ? declaredQubits - 1 : -1
  const genomeStmts = splitDnaStatementsWithLines(genomeBody.content, genomeBody.offset, cleaned)

  if (genomeStmts.length === 0) {
    diagnostics.push({
      line: lineAtOffset(cleaned, genomeBody.offset),
      column: 1,
      severity: "error",
      message: "`genome` block contains no gene invocations.",
    })
  }

  const emitGeneBodyStatement = (
    bodyStmt: { text: string; line: number },
    geneName: string,
    declaredWires: string[],
    qubitMap: Record<string, number>,
    paramEnv: Record<string, number>,
    targetBuf: RawInstruction[],
    activeCondition?: ClassicalCondition,
  ) => {
    // 1. Dynamic `when (...) { ... }` block
    const whenMatch = /^when\s*\(([^)]+)\)\s*\{([\s\S]*)\}$/.exec(bodyStmt.text)
    if (whenMatch) {
      const condRes = parseClassicalConditionExpr(
        whenMatch[1],
        paramEnv,
        bitRegSizes,
        measuredBitsSoFar,
        Boolean(options?.allowUnmeasuredConditionals),
        bodyStmt.line,
      )
      if (!condRes.ok) {
        diagnostics.push(condRes.error)
        return
      }
      const mergedCondition: ClassicalCondition = activeCondition
        ? {
            checks: [...activeCondition.checks, ...condRes.condition.checks],
            expr: `${activeCondition.expr} && ${condRes.condition.expr}`,
          }
        : condRes.condition
      const innerStmts = splitDnaStatementsWithLines(whenMatch[2], 0, whenMatch[2]).map((s) => ({
        text: s.text,
        line: bodyStmt.line,
      }))
      for (const innerStmt of innerStmts) {
        emitGeneBodyStatement(innerStmt, geneName, declaredWires, qubitMap, paramEnv, targetBuf, mergedCondition)
      }
      return
    }

    // 2. `cleave qSym -> clName` or `cleave qSym -> s[slot]`
    const cleaveMatch =
      /^cleave\s+([A-Za-z_][A-Za-z0-9_]*)\s*->\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[\s*([^\]]+)\s*\])?$/.exec(
        bodyStmt.text,
      )
    if (cleaveMatch && activeCondition) {
      diagnostics.push({ line: bodyStmt.line, column: 1, severity: "error", message: "Measurement inside a classical condition is not supported: the compiler would run it unconditionally. Measure outside the conditional block." })
      return
    }
    if (cleaveMatch) {
      const qSym = cleaveMatch[1]
      const clName = cleaveMatch[2]
      const rawSlot = cleaveMatch[3]
      if (!(qSym in qubitMap)) {
        diagnostics.push({
          line: bodyStmt.line,
          column: 1,
          severity: "error",
          message: `Unknown qubit symbol '${qSym}' in cleave statement.`,
        })
        return
      }
      const physQ = qubitMap[qSym]
      if (rawSlot !== undefined) {
        const slotEv = evalAngleExpr(rawSlot, paramEnv, bodyStmt.line)
        if (!slotEv.ok) {
          diagnostics.push(slotEv.error)
          return
        }
        const bitIdx = slotEv.value
        if (!Number.isInteger(bitIdx) || bitIdx < 0) {
          diagnostics.push({
            line: bodyStmt.line,
            column: 1,
            severity: "error",
            message: `Classical bit index '${rawSlot}' in cleave must evaluate to a non-negative integer.`,
          })
          return
        }
        const prevWidth = bitRegSizes.get(clName) ?? 0
        if (bitIdx + 1 > prevWidth) bitRegSizes.set(clName, bitIdx + 1)
        measuredBitsSoFar.add(`${clName}:${bitIdx}`)
        targetBuf.push({
          op: "measure",
          qubits: [physQ],
          params: [],
          clbit: `${clName}_${bitIdx}`,
          clReg: { reg: clName, bit: bitIdx },
          line: bodyStmt.line,
        })
      } else {
        measuredBitsSoFar.add(`${clName}:0`)
        measuredBitsSoFar.add(`c:${physQ}`)
        targetBuf.push({
          op: "measure",
          qubits: [physQ],
          params: [],
          clbit: `${clName}_${physQ}`,
          ...(options?.preserveClassicalSlots ? { clReg: { reg: clName, bit: clName === "c" ? physQ : 0 }, implicitSlot: true } : {}),
          line: bodyStmt.line,
        })
      }
      return
    }

    // 3. Standard gate operation
    const opMatch = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*\(([^)]*)\))?\s+(.+)$/.exec(bodyStmt.text)
    if (!opMatch) {
      diagnostics.push({
        line: bodyStmt.line,
        column: 1,
        severity: "error",
        message: `Unrecognized statement '${bodyStmt.text}' in gene '${geneName}'.`,
      })
      return
    }
    const [, opToken, paramGroup, qubitGroup] = opMatch
    const spec = DNA_OP_MAP[opToken]
    if (!spec) {
      diagnostics.push({
        line: bodyStmt.line,
        column: 1,
        severity: "error",
        message: `Unknown DNA-Lang gate '${opToken}'. Supported: helix, bond, twist(θ), fold(θ), rx(θ), phase(φ), flip, yflip, zflip, phase_flip, sgate, tgate, cz, swap, rzz(θ), ccx, reset, recycle, cleave, when.`,
      })
      return
    }

    const parsedParams: number[] = []
    const rawParamList =
      paramGroup !== undefined && paramGroup.trim() ? paramGroup.split(",").map((s) => s.trim()) : []
    if (rawParamList.length !== spec.params) {
      diagnostics.push({
        line: bodyStmt.line,
        column: 1,
        severity: "error",
        message: `Gate '${opToken}' expects ${spec.params} parameter(s), got ${rawParamList.length}.`,
      })
      return
    }
    let pErr = false
    for (const pExpr of rawParamList) {
      const ev = evalAngleExpr(pExpr, paramEnv, bodyStmt.line)
      if (!ev.ok) {
        diagnostics.push(ev.error)
        pErr = true
      } else {
        parsedParams.push(ev.value)
      }
    }
    if (pErr) return

    const qSyms = qubitGroup.split(",").map((s) => s.trim()).filter(Boolean)
    if (qSyms.length !== spec.qubits) {
      diagnostics.push({
        line: bodyStmt.line,
        column: 1,
        severity: "error",
        message: `Gate '${opToken}' requires ${spec.qubits} qubit operand(s), got ${qSyms.length}.`,
      })
      return
    }
    const resolvedQubits: number[] = []
    const localSeen = new Set<number>()
    let qErr = false
    for (const sym of qSyms) {
      if (!(sym in qubitMap)) {
        diagnostics.push({
          line: bodyStmt.line,
          column: 1,
          severity: "error",
          message: `Unknown qubit wire '${sym}' in gene '${geneName}'. Declared wires: ${declaredWires.join(", ")}.`,
        })
        qErr = true
        break
      }
      const phys = qubitMap[sym]
      if (localSeen.has(phys)) {
        diagnostics.push({
          line: bodyStmt.line,
          column: 1,
          severity: "error",
          message: `Gate '${opToken}' cannot act on the same qubit twice.`,
        })
        qErr = true
        break
      }
      localSeen.add(phys)
      resolvedQubits.push(phys)
    }
    if (qErr) return

    targetBuf.push({
      op: spec.op,
      qubits: resolvedQubits,
      params: parsedParams,
      ...(activeCondition ? { condition: activeCondition } : {}),
      line: bodyStmt.line,
    })
  }

  const parseTargetWireList = (rawTargets: string, callName: string, line: number): number[] | null => {
    const parts = rawTargets.split(",").map((s) => s.trim()).filter(Boolean)
    const out: number[] = []
    const seen = new Set<number>()
    for (const part of parts) {
      const qIdx = Number(part)
      if (!Number.isInteger(qIdx) || qIdx < 0 || qIdx >= wireLimit || (declaredQubits > 0 && qIdx >= declaredQubits)) {
        diagnostics.push({
          line,
          column: 1,
          severity: "error",
          message: `Qubit index '${part}' must be an integer in 0..${(declaredQubits || wireLimit) - 1}.`,
        })
        return null
      }
      if (seen.has(qIdx)) {
        diagnostics.push({
          line,
          column: 1,
          severity: "error",
          message: `Duplicate qubit wire ${qIdx} in call to '${callName}'.`,
        })
        return null
      }
      seen.add(qIdx)
      out.push(qIdx)
      if (qIdx > maxQubitIndex) maxQubitIndex = qIdx
    }
    return out
  }

  for (const gStmt of genomeStmts) {
    // Support `inverse(geneName)(args) @ [q0, ...]`
    const invMatch =
      /^inverse\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)(?:\s*\(([^)]*)\))?\s*@\s*\[([^\]]+)\]$/.exec(gStmt.text)
    const callMatch = !invMatch
      ? /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*\(([^)]*)\))?\s*@\s*\[([^\]]+)\]$/.exec(gStmt.text)
      : null

    if (!invMatch && !callMatch) {
      diagnostics.push({
        line: gStmt.line,
        column: 1,
        severity: "error",
        message: `Invalid genome call '${gStmt.text}'. Expected \`geneName(args) @ [q0, q1]\`.`,
      })
      continue
    }

    const isInverse = Boolean(invMatch)
    const geneName = invMatch ? invMatch[1] : callMatch![1]
    const rawArgs = (invMatch ? invMatch[2] : callMatch![2]) ?? ""
    const rawTargets = invMatch ? invMatch[3] : callMatch![3]

    const first = rawInstructions.length
    const gene = genes.get(geneName)
    if (!gene) {
      // Built-in `readout() @ [0, 1, 2, ...]` convenience macro when not shadowed by a user gene
      if (!isInverse && geneName === "readout") {
        const wires = parseTargetWireList(rawTargets, "readout", gStmt.line)
        if (!wires) continue
        for (let i = 0; i < wires.length; i++) {
          measuredBitsSoFar.add(`c:${wires[i]}`)
          measuredBitsSoFar.add(`out:${i}`)
          rawInstructions.push({
            op: "measure",
            qubits: [wires[i]],
            params: [],
            clbit: `out_${wires[i]}`,
            ...(options?.preserveClassicalSlots ? { clReg: { reg: "out", bit: i }, implicitSlot: true } : {}),
            line: gStmt.line,
          })
        }
        options?.onGenomeCall?.({ ...gStmt, name: geneName, first, count: rawInstructions.length - first })
        continue
      }

      // Direct primitive invocation in genome: `recycle @ [5]`, `flip @ [2]`, `fold(pi/3) @ [0]`
      const primSpec = !isInverse ? DNA_OP_MAP[geneName] : undefined
      if (primSpec) {
        const wires = parseTargetWireList(rawTargets, geneName, gStmt.line)
        if (!wires) continue
        const argStrings = rawArgs.trim() ? rawArgs.split(",").map((s) => s.trim()) : []
        if (argStrings.length !== primSpec.params) {
          diagnostics.push({
            line: gStmt.line,
            column: 1,
            severity: "error",
            message: `Primitive '${geneName}' expects ${primSpec.params} parameter(s), got ${argStrings.length}.`,
          })
          continue
        }
        const parsedParams: number[] = []
        let pErr = false
        for (const aStr of argStrings) {
          const ev = evalAngleExpr(aStr, {}, gStmt.line)
          if (!ev.ok) {
            diagnostics.push(ev.error)
            pErr = true
          } else {
            parsedParams.push(ev.value)
          }
        }
        if (pErr) continue
        if (primSpec.qubits === 1 && wires.length >= 1) {
          for (const w of wires) {
            rawInstructions.push({ op: primSpec.op, qubits: [w], params: [...parsedParams], line: gStmt.line })
          }
        } else if (wires.length === primSpec.qubits) {
          rawInstructions.push({ op: primSpec.op, qubits: wires, params: parsedParams, line: gStmt.line })
        } else {
          diagnostics.push({
            line: gStmt.line,
            column: 1,
            severity: "error",
            message: `Primitive '${geneName}' requires ${primSpec.qubits} qubit wire(s), got ${wires.length}.`,
          })
        }
        options?.onGenomeCall?.({ ...gStmt, name: geneName, first, count: rawInstructions.length - first })
        continue
      }

      diagnostics.push({
        line: gStmt.line,
        column: 1,
        severity: "error",
        message: `Undefined gene '${geneName}' referenced in genome.`,
      })
      continue
    }

    const argStrings = rawArgs.trim() ? rawArgs.split(",").map((s) => s.trim()) : []
    if (argStrings.length !== gene.params.length) {
      diagnostics.push({
        line: gStmt.line,
        column: 1,
        severity: "error",
        message: `Gene '${geneName}' expects ${gene.params.length} parameter(s), got ${argStrings.length}.`,
      })
      continue
    }

    const paramEnv: Record<string, number> = {}
    let argErr = false
    for (let i = 0; i < gene.params.length; i++) {
      const ev = evalAngleExpr(argStrings[i], {}, gStmt.line)
      if (!ev.ok) {
        diagnostics.push(ev.error)
        argErr = true
      } else {
        paramEnv[gene.params[i]] = ev.value
      }
    }
    if (argErr) continue

    const wires = parseTargetWireList(rawTargets, geneName, gStmt.line)
    if (!wires) continue
    if (wires.length !== gene.qubits.length) {
      diagnostics.push({
        line: gStmt.line,
        column: 1,
        severity: "error",
        message: `Gene '${geneName}' requires ${gene.qubits.length} qubit wire(s), got ${wires.length}.`,
      })
      continue
    }

    const qubitMap: Record<string, number> = {}
    for (let i = 0; i < gene.qubits.length; i++) {
      qubitMap[gene.qubits[i]] = wires[i]
    }

    const localBuf: RawInstruction[] = []
    for (const bodyStmt of gene.bodyStatements) {
      emitGeneBodyStatement(bodyStmt, geneName, gene.qubits, qubitMap, paramEnv, localBuf)
    }

    if (isInverse) {
      const invRes = invertUnitaryInstructions(localBuf, geneName, gStmt.line)
      if (!invRes.ok) {
        diagnostics.push(invRes.error)
        continue
      }
      rawInstructions.push(...invRes.inverted)
    } else {
      rawInstructions.push(...localBuf)
    }
    options?.onGenomeCall?.({ ...gStmt, name: geneName, first, count: rawInstructions.length - first })
  }

  if (diagnostics.some((d) => d.severity === "error")) {
    return buildRejectedCompile("dna-lang", programName, diagnostics, sourceSha256)
  }

  return finalizeCompiledCircuit(
    "dna-lang",
    programName,
    Math.max(1, declaredQubits, maxQubitIndex + 1),
    rawInstructions,
    diagnostics,
    sourceSha256,
    options?.preserveClassicalSlots,
  )
}

// ── OpenQASM 2.0 / 3.0 Parser (with `gate`/`def`, slices, `for`, and dynamic `if`) ──

interface QasmSubroutineFormal {
  kind: "qubit_scalar" | "qubit_array" | "angle"
  name: string
  size?: number
}

interface QasmMacroDef {
  kind: "gate" | "def"
  name: string
  angleParams: string[]
  qubitFormals: QasmSubroutineFormal[]
  body: string
  line: number
}

function compileOpenQasm(cleaned: string, sourceSha256: string, options?: CompileOptions): CompileResult {
  const wireLimit = options?.localTableau ? MAX_TABLEAU_QUBITS : MAX_COMPILE_QUBITS
  const diagnostics: CompilerDiagnostic[] = []
  const stmts = splitQasmStatementsWithLines(cleaned, 0, cleaned)
  const qubitRegs = new Map<string, { offset: number; size: number }>()
  const bitRegSizes = new Map<string, number>()
  const macros = new Map<string, QasmMacroDef>()
  let declaredQubits = 0
  let primaryQregName = "q"
  const rawInstructions: RawInstruction[] = []
  const measuredBitsSoFar = new Set<string>()

  const declaredBits = new Map<string, number>()
  const validSlot = (reg: string, bit: number, line: number) => {
    if (!options?.preserveClassicalSlots) return true
    if (Number.isInteger(bit) && bit >= 0 && bit < (declaredBits.get(reg) ?? (declaredBits.size ? 0 : 65536))) return true
    diagnostics.push({ line, column: 1, severity: "error", message: `Classical bit ${reg}[${bit}] is outside the register.` })
    return false
  }

  const resolveQubitRef = (
    rawOperand: string,
    qubitEnv: Record<string, number[]>,
    angleEnv: Record<string, number>,
    line: number,
    expectedLen?: number,
  ): number[] | null => {
    const part = rawOperand.trim()
    // Slice: reg[start:end]
    const sliceMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*([^:\]]+)\s*:\s*([^\]]+)\s*\]$/.exec(part)
    if (sliceMatch) {
      const reg = sliceMatch[1]
      const sEv = evalAngleExpr(sliceMatch[2], angleEnv, line)
      const eEv = evalAngleExpr(sliceMatch[3], angleEnv, line)
      if (!sEv.ok) {
        diagnostics.push(sEv.error)
        return null
      }
      if (!eEv.ok) {
        diagnostics.push(eEv.error)
        return null
      }
      if (options?.preserveClassicalSlots && (!Number.isSafeInteger(sEv.value) || !Number.isSafeInteger(eEv.value))) {
        diagnostics.push({ line, column: 1, severity: "error", message: "Qubit slice indices must be integers." })
        return null
      }
      const start = Math.round(sEv.value)
      const end = Math.round(eEv.value)
      let base: number[]
      if (Object.hasOwn(qubitEnv, reg)) {
        base = qubitEnv[reg]
      } else if (qubitRegs.has(reg)) {
        const info = qubitRegs.get(reg)!
        base = Array.from({ length: info.size }, (_, idx) => info.offset + idx)
      } else {
        diagnostics.push({
          line,
          column: 1,
          severity: "error",
          message: `Unknown qubit register '${reg}' in slice '${part}'.`,
        })
        return null
      }
      let stopExclusive = end
      if (expectedLen !== undefined) {
        if (end - start === expectedLen) stopExclusive = end
        else if (end - start + 1 === expectedLen) stopExclusive = end + 1
      } else if (end < base.length && end >= start) {
        stopExclusive = end + 1
      }
      if (start < 0 || stopExclusive < start || stopExclusive > base.length) {
        diagnostics.push({
          line,
          column: 1,
          severity: "error",
          message: `Qubit slice '${part}' out of bounds for register '${reg}' (size ${base.length}).`,
        })
        return null
      }
      return base.slice(start, stopExclusive)
    }

    // Indexed: reg[idxExpr]
    const idxMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*([^\]]+)\s*\]$/.exec(part)
    if (idxMatch) {
      const reg = idxMatch[1]
      const iEv = evalAngleExpr(idxMatch[2], angleEnv, line)
      if (!iEv.ok) {
        diagnostics.push(iEv.error)
        return null
      }
      if (options?.preserveClassicalSlots && (!Number.isSafeInteger(iEv.value) ||
          (qubitRegs.size && !qubitRegs.has(reg) && !Object.hasOwn(qubitEnv, reg)))) {
        diagnostics.push({ line, column: 1, severity: "error", message: "Expected a declared qubit register and integer index." })
        return null
      }
      const idx = Math.round(iEv.value)
      if (Object.hasOwn(qubitEnv, reg)) {
        const arr = qubitEnv[reg]
        if (idx < 0 || idx >= arr.length) {
          diagnostics.push({
            line,
            column: 1,
            severity: "error",
            message: `Qubit index ${idx} exceeds parameter '${reg}' size (${arr.length}).`,
          })
          return null
        }
        return [arr[idx]]
      }
      const info = qubitRegs.get(reg)
      const offset = info ? info.offset : 0
      const limit = info ? info.size : declaredQubits || wireLimit
      if (idx < 0 || offset + idx >= wireLimit || (declaredQubits > 0 && idx >= limit)) {
        diagnostics.push({
          line,
          column: 1,
          severity: "error",
          message: `Qubit index ${idx} exceeds declared register size (${declaredQubits || wireLimit}).`,
        })
        return null
      }
      return [offset + idx]
    }

    // Bare identifier (formal wire inside `gate`/`def` or full register)
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) {
      if (Object.hasOwn(qubitEnv, part)) return qubitEnv[part]
      if (qubitRegs.has(part)) {
        const info = qubitRegs.get(part)!
        return Array.from({ length: info.size }, (_, idx) => info.offset + idx)
      }
    }

    diagnostics.push({
      line,
      column: 1,
      severity: "error",
      message: `Invalid qubit operand '${part}'. Expected \`q[index]\`.`,
    })
    return null
  }

  const evalCompileTimeBool = (rawCond: string, angleEnv: Record<string, number>): boolean | null => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*(==|!=|<=|>=|<|>)\s*([+-]?\d+)$/.exec(rawCond.trim())
    if (!m) return null
    const lhsName = m[1]
    if (!(lhsName in angleEnv)) return null
    const lhs = angleEnv[lhsName]
    const rhs = Number(m[3])
    switch (m[2]) {
      case "==":
        return lhs === rhs
      case "!=":
        return lhs !== rhs
      case "<":
        return lhs < rhs
      case "<=":
        return lhs <= rhs
      case ">":
        return lhs > rhs
      case ">=":
        return lhs >= rhs
      default:
        return null
    }
  }

  let expansions = 0
  const executeQasmStatement = (
    stmt: { text: string; line: number },
    qubitEnv: Record<string, number[]>,
    angleEnv: Record<string, number>,
    activeCondition: ClassicalCondition | undefined,
    callDepth: number,
  ): void => {
    // Bound nested loop and macro expansion independently of source byte size.
    if (++expansions > 32768 || rawInstructions.length > (options?.preserveClassicalSlots ? 8192 : 32768)) {
      if (!diagnostics.some(d => d.message === "OpenQASM expansion limit exceeded.")) {
        diagnostics.push({line: stmt.line, column: 1, severity: "error", message: "OpenQASM expansion limit exceeded."})
      }
      return
    }
    if (callDepth > 16) {
      diagnostics.push({
        line: stmt.line,
        column: 1,
        severity: "error",
        message: "OpenQASM subroutine expansion exceeded maximum call depth (16).",
      })
      return
    }

    const t = stmt.text.trim()
    if (!t) return
    if (/^OPENQASM\s+[23](?:\.\d+)?$/i.test(t)) return
    if (/^include\s+"[^"]+"$/i.test(t)) return
    if (/^barrier\b/i.test(t)) {
      // Outside the lossless schedule profile, validate operands before
      // omitting this compiler directive from the ideal kernel.
      const operands = t.slice(7).trim()
      const seen = new Set<number>()
      for (const operand of operands ? operands.split(",") : []) {
        const wires = resolveQubitRef(operand, qubitEnv, angleEnv, stmt.line)
        if (!wires) return
        for (const wire of wires) {
          if (seen.has(wire)) {
            diagnostics.push({ line: stmt.line, column: 1, severity: "error", message: "Duplicate barrier wire." })
            return
          }
          seen.add(wire)
        }
      }
      diagnostics.push({ line: stmt.line, column: 1, severity: "warning", message: "This barrier is omitted outside the flat schedule profile." })
      return
    }

    // 1. Qubit register declarations
    const q3 = /^qubit\b(?:\s*\[\s*(\d+)\s*\])?\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(t)
    const q2 = /^qreg\s+([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*(\d+)\s*\]$/.exec(t)
    if (q3 || q2) {
      const count = Number(q3 ? q3[1] ?? 1 : q2![2])
      const regName = q3 ? q3[2] : q2![1]
      if (qubitRegs.size === 0) primaryQregName = regName
      if (!Number.isInteger(count) || count < 1 || declaredQubits + count > wireLimit) {
        diagnostics.push({
          line: stmt.line,
          column: 1,
          severity: "error",
          message: `Qubit register size ${count} out of supported range 1..${wireLimit}.`,
        })
      } else {
        qubitRegs.set(regName, { offset: declaredQubits, size: count })
        declaredQubits += count
      }
      return
    }

    // 2. Classical bit register declarations
    const b3 = /^bit\b(?:\s*\[\s*(\d+)\s*\])?\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(t)
    const b2 = /^creg\s+([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*(\d+)\s*\]$/.exec(t)
    if (b3 || b2) {
      const count = Number(b3 ? b3[1] ?? 1 : b2![2])
      const regName = b3 ? b3[2] : b2![1]
      if (Number.isInteger(count) && count >= 1 && (!options?.preserveClassicalSlots || count <= 65536)) {
        bitRegSizes.set(regName, count)
        declaredBits.set(regName, count)
      } else {
        diagnostics.push({ line: stmt.line, column: 1, severity: "error", message: "Invalid classical register width." })
      }
      return
    }

    // 3. `gate name(params) q0, q1 { ... }` macro definition
    const gateDef = /^gate\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*\(([^)]*)\))?\s+([^{]+)\{([\s\S]*)\}$/.exec(t)
    if (gateDef) {
      const name = gateDef[1]
      const angleParams = (gateDef[2] ?? "").split(",").map((s) => s.trim()).filter(Boolean)
      const qubitFormals: QasmSubroutineFormal[] = gateDef[3]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((w) => ({ kind: "qubit_scalar", name: w }))
      macros.set(name, { kind: "gate", name, angleParams, qubitFormals, body: gateDef[4], line: stmt.line })
      return
    }

    // 4. `def name(qubit[5] d, ...) { ... }` OpenQASM 3.0 subroutine definition
    const subDef = /^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{([\s\S]*)\}$/.exec(t)
    if (subDef) {
      const name = subDef[1]
      const rawParams = subDef[2].split(",").map((s) => s.trim()).filter(Boolean)
      const angleParams: string[] = []
      const qubitFormals: QasmSubroutineFormal[] = []
      for (const rp of rawParams) {
        const qArr = /^qubit\s*\[\s*(\d+)\s*\]\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(rp)
        const qSc = /^qubit\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(rp)
        const numParam = /^(?:float|angle|int|uint)(?:\s*\[\s*\d+\s*\])?\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(rp)
        if (qArr) {
          qubitFormals.push({ kind: "qubit_array", name: qArr[2], size: Number(qArr[1]) })
        } else if (qSc) {
          qubitFormals.push({ kind: "qubit_scalar", name: qSc[1] })
        } else if (numParam) {
          angleParams.push(numParam[1])
        } else {
          diagnostics.push({
            line: stmt.line,
            column: 1,
            severity: "error",
            message: `Unsupported parameter '${rp}' in OpenQASM 3.0 subroutine '${name}'.`,
          })
          return
        }
      }
      macros.set(name, { kind: "def", name, angleParams, qubitFormals, body: subDef[3], line: stmt.line })
      return
    }

    // 5. `for int r in [start:end] { ... }` unrolled loop
    const forMatch =
      /^for\s+(?:int|uint)\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+\[\s*([^:\]]+)\s*:\s*([^\]]+)\s*\]\s*\{([\s\S]*)\}$/.exec(
        t,
      )
    if (forMatch) {
      const loopVar = forMatch[1]
      const sEv = evalAngleExpr(forMatch[2], angleEnv, stmt.line)
      const eEv = evalAngleExpr(forMatch[3], angleEnv, stmt.line)
      if (!sEv.ok) {
        diagnostics.push(sEv.error)
        return
      }
      if (!eEv.ok) {
        diagnostics.push(eEv.error)
        return
      }
      const start = Math.round(sEv.value)
      const end = Math.round(eEv.value)
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end - start + 1 > wireLimit) {
        diagnostics.push({
          line: stmt.line,
          column: 1,
          severity: "error",
          message: `Loop range [${start}:${end}] exceeds ${wireLimit}-round unrolling cap.`,
        })
        return
      }
      const bodyStmts = splitQasmStatementsWithLines(forMatch[4], 0, forMatch[4]).map((bs) => ({
        text: bs.text,
        line: stmt.line,
      }))
      for (let val = start; val <= end && expansions <= 32768; val++) {
        const nextAngleEnv = { ...angleEnv, [loopVar]: val }
        for (const bs of bodyStmts) {
          executeQasmStatement(bs, qubitEnv, nextAngleEnv, activeCondition, callDepth + 1)
        }
      }
      return
    }

    // 6. `if (...) { ... }` or `if (...) <single_stmt>`
    if (/^if\s*\(/i.test(t)) {
      const pos = t.indexOf("(")
      let pDepth = 0
      let closeParen = -1
      for (let i = pos; i < t.length; i++) {
        if (t[i] === "(") pDepth++
        else if (t[i] === ")") {
          pDepth--
          if (pDepth === 0) {
            closeParen = i
            break
          }
        }
      }
      if (closeParen < 0) {
        diagnostics.push({
          line: stmt.line,
          column: 1,
          severity: "error",
          message: `Malformed conditional statement '${t}'.`,
        })
        return
      }
      const condStr = t.slice(pos + 1, closeParen)
      const restBody = t.slice(closeParen + 1).trim()

      // Check compile-time loop variable guard first (e.g. `if (r < 2) { reset q[3]; }`)
      const ctBool = evalCompileTimeBool(condStr, angleEnv)
      if (ctBool !== null) {
        if (!ctBool) return
        const innerText = restBody.startsWith("{") && restBody.endsWith("}") ? restBody.slice(1, -1) : restBody
        for (const bs of splitQasmStatementsWithLines(innerText, 0, innerText)) {
          executeQasmStatement({ text: bs.text, line: stmt.line }, qubitEnv, angleEnv, activeCondition, callDepth + 1)
        }
        return
      }

      const condRes = parseClassicalConditionExpr(
        condStr,
        angleEnv,
        bitRegSizes,
        measuredBitsSoFar,
        Boolean(options?.allowUnmeasuredConditionals),
        stmt.line,
      )
      if (!condRes.ok) {
        diagnostics.push(condRes.error)
        return
      }
      const mergedCondition: ClassicalCondition = activeCondition
        ? {
            checks: [...activeCondition.checks, ...condRes.condition.checks],
            expr: `${activeCondition.expr} && ${condRes.condition.expr}`,
          }
        : condRes.condition
      const innerText = restBody.startsWith("{") && restBody.endsWith("}") ? restBody.slice(1, -1) : restBody
      for (const bs of splitQasmStatementsWithLines(innerText, 0, innerText)) {
        executeQasmStatement({ text: bs.text, line: stmt.line }, qubitEnv, angleEnv, mergedCondition, callDepth + 1)
      }
      return
    }

    // Fail closed: measurement and bit copies do not carry a classical condition (audit QAL-COMP-004).
    if (activeCondition && /(^|[\s=])measure\s/.test(t)) {
      diagnostics.push({ line: stmt.line, column: 1, severity: "error", message: "Measurement inside a classical condition is not supported: the compiler would run it unconditionally. Measure outside the conditional block." })
      return
    }
    if (activeCondition && /^[A-Za-z_][A-Za-z0-9_]*\s*\[[^\]]+\]\s*=\s*[A-Za-z_][A-Za-z0-9_]*\s*\[[^\]]+\]$/.test(t)) {
      diagnostics.push({ line: stmt.line, column: 1, severity: "error", message: "Classical bit copy inside a classical condition is not supported: the compiler would run it unconditionally. Copy outside the conditional block." })
      return
    }

    // 7. Measurement forms:
    //    `s[idxExpr] = measure q[qExpr]`
    //    `out = measure q[0:5]` or `c = measure q`
    //    `measure q[qExpr] -> c[idxExpr]`
    //    `measure q -> c` or `measure q[0:5] -> out`
    const mAssignBit =
      /^([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*([^\]]+)\s*\]\s*=\s*measure\s+(.+)$/.exec(t)
    if (mAssignBit) {
      const creg = mAssignBit[1]
      const cEv = evalAngleExpr(mAssignBit[2], angleEnv, stmt.line)
      if (!cEv.ok) {
        diagnostics.push(cEv.error)
        return
      }
      const cIdx = cEv.value
      if (!validSlot(creg, cIdx, stmt.line)) return
      const qs = resolveQubitRef(mAssignBit[3], qubitEnv, angleEnv, stmt.line, 1)
      if (!qs) return
      if (qs.length !== 1) {
        diagnostics.push({ line: stmt.line, column: 1, severity: "error", message: "A single classical bit requires exactly one measurement." })
        return
      }
      const prevW = bitRegSizes.get(creg) ?? 0
      if (cIdx + 1 > prevW) bitRegSizes.set(creg, cIdx + 1)
      measuredBitsSoFar.add(`${creg}:${cIdx}`)
      rawInstructions.push({
        op: "measure",
        qubits: [qs[0]],
        params: [],
        clbit: `${creg}_${cIdx}`,
        clReg: { reg: creg, bit: cIdx },
        line: stmt.line,
      })
      return
    }

    const mAssignSlice = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*measure\s+(.+)$/.exec(t)
    if (mAssignSlice) {
      const creg = mAssignSlice[1]
      const expectedW = bitRegSizes.get(creg)
      const qs = resolveQubitRef(mAssignSlice[2], qubitEnv, angleEnv, stmt.line, expectedW)
      if (!qs) return
      if (!validSlot(creg, qs.length - 1, stmt.line)) return
      const prevW = bitRegSizes.get(creg) ?? 0
      if (qs.length > prevW) bitRegSizes.set(creg, qs.length)
      for (let k = 0; k < qs.length; k++) {
        measuredBitsSoFar.add(`${creg}:${k}`)
        rawInstructions.push({
          op: "measure",
          qubits: [qs[k]],
          params: [],
          clbit: `${creg}_${k}`,
          clReg: { reg: creg, bit: k },
          line: stmt.line,
        })
      }
      return
    }

    const m2Single =
      /^measure\s+([A-Za-z_][A-Za-z0-9_]*\s*\[\s*[^:\]]+\s*\])(?:\s*->\s*([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*([^\]]+)\s*\])?$/.exec(
        t,
      )
    if (m2Single) {
      const qs = resolveQubitRef(m2Single[1], qubitEnv, angleEnv, stmt.line, 1)
      if (!qs || qs.length !== 1) return
      let creg = "c"
      let cIdx = qs[0]
      if (m2Single[2] && m2Single[3]) {
        creg = m2Single[2]
        const cEv = evalAngleExpr(m2Single[3], angleEnv, stmt.line)
        if (!cEv.ok) {
          diagnostics.push(cEv.error)
          return
        }
        cIdx = cEv.value
        if (!validSlot(creg, cIdx, stmt.line)) return
      }
      measuredBitsSoFar.add(`${creg}:${cIdx}`)
      rawInstructions.push({
        op: "measure",
        qubits: [qs[0]],
        params: [],
        clbit: `${creg}_${cIdx}`,
        clReg: { reg: creg, bit: cIdx },
        line: stmt.line,
      })
      return
    }

    const mAll = /^measure\s+(.+?)(?:\s*->\s*([A-Za-z_][A-Za-z0-9_]*))?$/.exec(t)
    if (mAll) {
      const creg = mAll[2] ?? "c"
      const expectedW = bitRegSizes.get(creg)
      const targetStr = mAll[1].trim()
      if (!options?.preserveClassicalSlots && targetStr === primaryQregName && declaredQubits > 0 && !(targetStr in qubitEnv)) {
        for (let q = 0; q < declaredQubits; q++) {
          measuredBitsSoFar.add(`${creg}:${q}`)
          rawInstructions.push({
            op: "measure",
            qubits: [q],
            params: [],
            clbit: `${creg}_${q}`,
            clReg: { reg: creg, bit: q },
            line: stmt.line,
          })
        }
        return
      }
      const qs = resolveQubitRef(targetStr, qubitEnv, angleEnv, stmt.line, expectedW)
      if (!qs || !validSlot(creg, qs.length - 1, stmt.line)) return
      for (let k = 0; k < qs.length; k++) {
        measuredBitsSoFar.add(`${creg}:${k}`)
        rawInstructions.push({
          op: "measure",
          qubits: [qs[k]],
          params: [],
          clbit: `${creg}_${k}`,
          clReg: { reg: creg, bit: k },
          line: stmt.line,
        })
      }
      return
    }

    // 8. Classical bit-to-bit copy (e.g. `syndrome_history[2 * r] = s[0]`)
    const clCopy =
      /^([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*([^\]]+)\s*\]\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*([^\]]+)\s*\]$/.exec(t)
    if (clCopy) {
      const dstReg = clCopy[1]
      const srcReg = clCopy[3]
      const dEv = evalAngleExpr(clCopy[2], angleEnv, stmt.line)
      const sEv = evalAngleExpr(clCopy[4], angleEnv, stmt.line)
      if (!dEv.ok) {
        diagnostics.push(dEv.error)
        return
      }
      if (!sEv.ok) {
        diagnostics.push(sEv.error)
        return
      }
      const dstBit = dEv.value
      const srcBit = sEv.value
      if (!validSlot(dstReg, dstBit, stmt.line) || !validSlot(srcReg, srcBit, stmt.line)) return
      for (let i = rawInstructions.length - 1; i >= 0; i--) {
        const prev = rawInstructions[i]
        const writes = (reg: string, bit: number) =>
          (prev.clReg?.reg === reg && prev.clReg.bit === bit) ||
          prev.extraClRegs?.some(dst => dst.reg === reg && dst.bit === bit)
        if (prev.op === "measure" && writes(srcReg, srcBit)) {
          if (!writes(dstReg, dstBit)) (prev.extraClRegs ??= []).push({ reg: dstReg, bit: dstBit })
          measuredBitsSoFar.add(`${dstReg}:${dstBit}`)
          return
        }
        // The IR expresses a copy on the producing measurement. Never move
        // that write across a read or a later write of its destination.
        if (options?.preserveClassicalSlots && (writes(dstReg, dstBit) ||
            prev.condition?.checks.some(c => c.reg === dstReg && c.bit === dstBit))) break
      }
      if (options?.preserveClassicalSlots) diagnostics.push({
        line: stmt.line, column: 1, severity: "error",
        message: "Bit copy requires a preceding measurement without intervening use of its destination.",
      })
      return
    }

    // 9. `def` subroutine call: `encode_513(q[0:5])`
    const subCall = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)$/.exec(t)
    if (subCall && macros.has(subCall[1])) {
      const macro = macros.get(subCall[1])!
      const rawArgs = subCall[2].trim() ? subCall[2].split(",").map((s) => s.trim()) : []
      const totalFormals = macro.qubitFormals.length + macro.angleParams.length
      if (rawArgs.length !== totalFormals) {
        diagnostics.push({
          line: stmt.line,
          column: 1,
          severity: "error",
          message: `Subroutine '${macro.name}' expects ${totalFormals} argument(s), got ${rawArgs.length}.`,
        })
        return
      }
      const nextQEnv: Record<string, number[]> = {}
      const nextAEnv: Record<string, number> = { ...angleEnv }
      let qCursor = 0
      let aCursor = 0
      // Match arguments in declaration order: in QASM 3 `def`, qubit & angle params may appear; check formal order
      for (let idx = 0; idx < rawArgs.length; idx++) {
        if (qCursor < macro.qubitFormals.length) {
          const formal = macro.qubitFormals[qCursor]
          const expectedSize = formal.kind === "qubit_array" ? formal.size : 1
          const resolved = resolveQubitRef(rawArgs[idx], qubitEnv, angleEnv, stmt.line, expectedSize)
          if (!resolved) return
          if (expectedSize !== undefined && resolved.length !== expectedSize) {
            diagnostics.push({
              line: stmt.line,
              column: 1,
              severity: "error",
              message: `Parameter '${formal.name}' in '${macro.name}' expects ${expectedSize} qubit(s), got ${resolved.length}.`,
            })
            return
          }
          nextQEnv[formal.name] = resolved
          qCursor++
        } else if (aCursor < macro.angleParams.length) {
          const ev = evalAngleExpr(rawArgs[idx], angleEnv, stmt.line)
          if (!ev.ok) {
            diagnostics.push(ev.error)
            return
          }
          nextAEnv[macro.angleParams[aCursor++]] = ev.value
        }
      }
      for (const bs of splitQasmStatementsWithLines(macro.body, 0, macro.body)) {
        executeQasmStatement({ text: bs.text, line: stmt.line }, nextQEnv, nextAEnv, activeCondition, callDepth + 1)
      }
      return
    }

    // 10. Built-in gate or user-defined `gate` macro invocation
    const gMatch = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*\(([^)]*)\))?\s+(.+)$/.exec(t)
    if (!gMatch) {
      diagnostics.push({
        line: stmt.line,
        column: 1,
        severity: "error",
        message: `Unrecognized OpenQASM statement '${t}'.`,
      })
      return
    }
    const [, rawOp, rawParams, rawOperands] = gMatch

    if (macros.has(rawOp)) {
      const macro = macros.get(rawOp)!
      const paramStrs = rawParams !== undefined && rawParams.trim() ? rawParams.split(",").map((s) => s.trim()) : []
      if (paramStrs.length !== macro.angleParams.length) {
        diagnostics.push({
          line: stmt.line,
          column: 1,
          severity: "error",
          message: `Gate '${rawOp}' expects ${macro.angleParams.length} parameter(s), got ${paramStrs.length}.`,
        })
        return
      }
      const nextAEnv: Record<string, number> = { ...angleEnv }
      for (let i = 0; i < paramStrs.length; i++) {
        const ev = evalAngleExpr(paramStrs[i], angleEnv, stmt.line)
        if (!ev.ok) {
          diagnostics.push(ev.error)
          return
        }
        nextAEnv[macro.angleParams[i]] = ev.value
      }
      const opParts = rawOperands.split(",").map((s) => s.trim()).filter(Boolean)
      if (opParts.length !== macro.qubitFormals.length) {
        diagnostics.push({
          line: stmt.line,
          column: 1,
          severity: "error",
          message: `Gate '${rawOp}' requires ${macro.qubitFormals.length} qubit operand(s), got ${opParts.length}.`,
        })
        return
      }
      const nextQEnv: Record<string, number[]> = {}
      for (let i = 0; i < opParts.length; i++) {
        const qs = resolveQubitRef(opParts[i], qubitEnv, angleEnv, stmt.line, 1)
        if (!qs || qs.length !== 1) return
        nextQEnv[macro.qubitFormals[i].name] = qs
      }
      for (const bs of splitQasmStatementsWithLines(macro.body, 0, macro.body)) {
        executeQasmStatement({ text: bs.text, line: stmt.line }, nextQEnv, nextAEnv, activeCondition, callDepth + 1)
      }
      return
    }

    const spec = DNA_OP_MAP[rawOp.toLowerCase()]
    if (!spec) {
      diagnostics.push({
        line: stmt.line,
        column: 1,
        severity: "error",
        message: `Unsupported OpenQASM gate '${rawOp}'.`,
      })
      return
    }

    const paramStrs = rawParams !== undefined && rawParams.trim() ? rawParams.split(",").map((s) => s.trim()) : []
    if (paramStrs.length !== spec.params) {
      diagnostics.push({
        line: stmt.line,
        column: 1,
        severity: "error",
        message: `Gate '${rawOp}' expects ${spec.params} parameter(s), got ${paramStrs.length}.`,
      })
      return
    }
    const params: number[] = []
    for (const ps of paramStrs) {
      const ev = evalAngleExpr(ps, angleEnv, stmt.line)
      if (!ev.ok) {
        diagnostics.push(ev.error)
        return
      }
      params.push(ev.value)
    }

    const opParts = rawOperands.split(",").map((s) => s.trim()).filter(Boolean)
    if (opParts.length !== spec.qubits) {
      diagnostics.push({
        line: stmt.line,
        column: 1,
        severity: "error",
        message: `Gate '${rawOp}' requires ${spec.qubits} qubit operand(s), got ${opParts.length}.`,
      })
      return
    }
    const qubits: number[] = []
    const localSeen = new Set<number>()
    for (const part of opParts) {
      const qs = resolveQubitRef(part, qubitEnv, angleEnv, stmt.line, 1)
      if (!qs) return
      if (qs.length !== 1) {
        if (spec.qubits === 1 && qs.length > 0) {
          for (const q of qs) rawInstructions.push({
            op: spec.op, qubits: [q], params, line: stmt.line, ...(activeCondition && { condition: activeCondition }),
          })
        } else {
          diagnostics.push({ line: stmt.line, column: 1, severity: "error", message: "Unsupported register gate broadcast." })
        }
        return
      }
      const qIdx = qs[0]
      if (localSeen.has(qIdx)) {
        diagnostics.push({
          line: stmt.line,
          column: 1,
          severity: "error",
          message: `Duplicate qubit operand q[${qIdx}] in '${rawOp}'.`,
        })
        return
      }
      localSeen.add(qIdx)
      qubits.push(qIdx)
    }

    rawInstructions.push({
      op: spec.op,
      qubits,
      params,
      ...(activeCondition ? { condition: activeCondition } : {}),
      line: stmt.line,
    })
  }

  for (const stmt of stmts) {
    executeQasmStatement(stmt, {}, {}, undefined, 0)
  }

  const inferredQubits = Math.max(
    declaredQubits,
    rawInstructions.reduce((acc, ins) => Math.max(acc, ...ins.qubits.map((q) => q + 1)), 0),
  )
  if (inferredQubits < 1) {
    diagnostics.push({
      line: 1,
      column: 1,
      severity: "error",
      message: "OpenQASM program declares no qubits or gate operations.",
    })
  }
  if (diagnostics.some((d) => d.severity === "error")) {
    return buildRejectedCompile("openqasm", "OpenQASM3Program", diagnostics, sourceSha256)
  }
  return finalizeCompiledCircuit("openqasm", "OpenQASM3Program", inferredQubits, rawInstructions, diagnostics, sourceSha256, options?.preserveClassicalSlots)
}

function buildRejectedCompile(
  language: "dna-lang" | "openqasm",
  programName: string,
  diagnostics: CompilerDiagnostic[],
  sourceSha256: string,
): CompileResult {
  return {
    ok: false,
    language,
    programName,
    numQubits: 0,
    gates: [],
    openqasm3: "",
    metrics: {
      numQubits: 0,
      depth: 0,
      totalOps: 0,
      oneQubitGates: 0,
      twoQubitGates: 0,
      threeQubitGates: 0,
      measurements: 0,
      resets: 0,
      hasMidCircuitMeasurement: false,
      couplingEdges: [],
    },
    diagnostics,
    sourceSha256,
    qasmSha256: "",
  }
}

function formatQasmAngle(rad: number): string {
  return rad.toString()
}

function finalizeCompiledCircuit(
  language: "dna-lang" | "openqasm",
  programName: string,
  numQubits: number,
  rawInstructions: RawInstruction[],
  diagnostics: CompilerDiagnostic[],
  sourceSha256: string,
  preserveClassicalSlots = false,
): CompileResult {
  const qubitFreeCol = new Array<number>(numQubits).fill(0)
  const gates: CompiledGate[] = []
  let oneQ = 0
  let twoQ = 0
  let threeQ = 0
  let measCount = 0
  let resetCount = 0
  const measuredSoFar = new Set<number>()
  let hasMidCircuitMeasurement = false
  const hasClassicalFeedForward = rawInstructions.some((ins) => ins.condition !== undefined)
  if (hasClassicalFeedForward) hasMidCircuitMeasurement = true
  const edgeSet = new Set<string>()
  const couplingEdges: Array<[number, number]> = []

  // Classical readout must keep distinct syndrome destinations even if the same
  // ancilla is reused without an if. Legacy wire-indexed exports retain their hashes.
  const mapSlots = hasClassicalFeedForward || preserveClassicalSlots
  const flatSlotByRegBit = new Map<string, number>()
  let maxFlatBit = numQubits - 1
  if (mapSlots) {
    const occupied = new Set<number>()
    const preferred = new Map<string, number>()
    for (const ins of rawInstructions) {
      if (ins.clReg?.reg === "c") occupied.add(ins.clReg.bit)
      if (ins.implicitSlot && ins.clReg) preferred.set(`${ins.clReg.reg}:${ins.clReg.bit}`, ins.qubits[0])
      if (ins.clReg && ins.clReg.reg === "c" && ins.clReg.bit > maxFlatBit) {
        maxFlatBit = ins.clReg.bit
      }
      if (ins.condition) {
        for (const chk of ins.condition.checks) {
          if (chk.reg === "c" && chk.bit > maxFlatBit) maxFlatBit = chk.bit
        }
      }
    }
    const nonCNamedBits: Array<{ reg: string; bit: number }> = []
    const seenKeys = new Set<string>()
    const collectNamed = (reg: string, bit: number) => {
      if (reg === "c") return
      const key = `${reg}:${bit}`
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        nonCNamedBits.push({ reg, bit })
      }
    }
    for (const ins of rawInstructions) {
      if (ins.clReg) collectNamed(ins.clReg.reg, ins.clReg.bit)
      for (const extra of ins.extraClRegs ?? []) {
        if (extra.reg === "c") {
          occupied.add(extra.bit)
          if (extra.bit > maxFlatBit) maxFlatBit = extra.bit
        } else collectNamed(extra.reg, extra.bit)
      }
      if (ins.condition) {
        for (const chk of ins.condition.checks) collectNamed(chk.reg, chk.bit)
      }
    }
    // The browser and the server must agree even when their default locales differ.
    nonCNamedBits.sort((a, b) => a.reg.localeCompare(b.reg, preserveClassicalSlots ? "en" : undefined) || a.bit - b.bit)
    // Bare DNA cleaves traditionally use the physical wire number. Explicit
    // c[i] has priority. A second name on a recycled wire needs its own slot.
    for (const [key, slot] of preferred) {
      if (occupied.has(slot)) continue
      flatSlotByRegBit.set(key, slot)
      occupied.add(slot)
    }
    let nextSlot = hasClassicalFeedForward ? maxFlatBit + 1 : 0
    for (const { reg, bit } of nonCNamedBits) {
      const key = `${reg}:${bit}`
      if (flatSlotByRegBit.has(key)) continue
      // Keep named register indices when free, e.g. out[1] = measure q[0].
      while (occupied.has(nextSlot)) nextSlot++
      const slot = !hasClassicalFeedForward && !occupied.has(bit) ? bit : nextSlot
      occupied.add(slot)
      flatSlotByRegBit.set(key, slot)
      maxFlatBit = Math.max(maxFlatBit, slot)
    }
  }

  for (const ins of rawInstructions) {
    let col = 0
    for (const q of ins.qubits) {
      if (qubitFreeCol[q] > col) col = qubitFreeCol[q]
    }
    const minQ = Math.min(...ins.qubits)
    const maxQ = Math.max(...ins.qubits)
    for (let q = minQ; q <= maxQ; q++) {
      if (qubitFreeCol[q] > col) col = qubitFreeCol[q]
    }
    for (let q = minQ; q <= maxQ; q++) {
      qubitFreeCol[q] = col + 1
    }

    if (ins.op === "measure") {
      measCount++
      measuredSoFar.add(ins.qubits[0])
    } else if (ins.op === "reset") {
      resetCount++
      hasMidCircuitMeasurement = true
    } else {
      for (const q of ins.qubits) {
        if (measuredSoFar.has(q)) hasMidCircuitMeasurement = true
      }
      if (ins.qubits.length === 1) oneQ++
      else if (ins.qubits.length === 2) {
        twoQ++
        const a = Math.min(ins.qubits[0], ins.qubits[1])
        const b = Math.max(ins.qubits[0], ins.qubits[1])
        const key = `${a}-${b}`
        if (!edgeSet.has(key)) {
          edgeSet.add(key)
          couplingEdges.push([a, b])
        }
      } else if (ins.qubits.length === 3) {
        threeQ++
      }
    }

    let flatClbit: number | undefined
    if (mapSlots && ins.op === "measure") {
      if (ins.clReg) {
        if (ins.clReg.reg === "c") {
          flatClbit = ins.clReg.bit
        } else {
          const mapped = flatSlotByRegBit.get(`${ins.clReg.reg}:${ins.clReg.bit}`)
          flatClbit = mapped !== undefined ? mapped : ins.qubits[0]
        }
      } else {
        flatClbit = ins.qubits[0]
      }
      if (flatClbit > maxFlatBit) maxFlatBit = flatClbit
    } else if (
      language === "openqasm" && ins.op === "measure" &&
      ins.clReg?.reg === "c" && ins.clReg.bit >= 0 && ins.clReg.bit < numQubits
    ) {
      // Preserve explicit in-range output slots even without classical control.
      // The simulator's histogram remains indexed by qubit.
      flatClbit = ins.clReg.bit
    }
    let extraFlatClbits: number[] | undefined
    if (mapSlots && ins.op === "measure" && ins.extraClRegs?.length) {
      extraFlatClbits = []
      for (const extra of ins.extraClRegs) {
        const slot = extra.reg === "c" ? extra.bit : flatSlotByRegBit.get(`${extra.reg}:${extra.bit}`)
        if (slot !== undefined && slot !== flatClbit && !extraFlatClbits.includes(slot)) {
          extraFlatClbits.push(slot)
          if (slot > maxFlatBit) maxFlatBit = slot
        }
      }
      if (extraFlatClbits.length === 0) extraFlatClbits = undefined
    }

    let canonicalCondition: ClassicalCondition | undefined
    if (ins.condition) {
      const flatChecks: ClassicalBitCheck[] = ins.condition.checks.map((chk) => ({
        reg: "c",
        bit: chk.reg === "c" ? chk.bit : (flatSlotByRegBit.get(`${chk.reg}:${chk.bit}`) ?? chk.bit),
        expected: chk.expected,
      }))
      canonicalCondition = {
        checks: flatChecks,
        expr: flatChecks.map((c) => `c[${c.bit}] == ${c.expected}`).join(" && "),
      }
    }

    gates.push({
      op: ins.op,
      qubits: ins.qubits,
      params: ins.params,
      clbit: ins.clbit,
      ...(flatClbit !== undefined ? { flatClbit } : {}),
      ...(extraFlatClbits !== undefined ? { extraFlatClbits } : {}),
      ...(canonicalCondition !== undefined ? { condition: canonicalCondition } : {}),
      column: col,
      line: ins.line,
    })
  }

  // Emit canonical OpenQASM 3.0
  const declaredClbits = mapSlots
    ? Math.max(numQubits, measCount || numQubits, maxFlatBit + 1)
    : Math.max(numQubits, measCount || numQubits)
  const qasmLines: string[] = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    `qubit[${numQubits}] q;`,
    `bit[${declaredClbits}] c;`,
  ]
  let measIdx = 0
  for (const g of gates) {
    const condPrefix = g.condition ? `if (${g.condition.expr}) ` : ""
    if (g.op === "measure") {
      const targetBit =
        g.flatClbit !== undefined ? g.flatClbit : g.qubits[0] < numQubits ? g.qubits[0] : measIdx
      qasmLines.push(`c[${targetBit}] = measure q[${g.qubits[0]}];`)
      for (const extra of g.extraFlatClbits ?? []) qasmLines.push(`c[${extra}] = c[${targetBit}];`)
      measIdx++
    } else if (g.op === "reset") {
      qasmLines.push(`${condPrefix}reset q[${g.qubits[0]}];`)
    } else if (g.params.length > 0) {
      const pStr = g.params.map(formatQasmAngle).join(", ")
      const qStr = g.qubits.map((q) => `q[${q}]`).join(", ")
      qasmLines.push(`${condPrefix}${g.op}(${pStr}) ${qStr};`)
    } else {
      const qStr = g.qubits.map((q) => `q[${q}]`).join(", ")
      qasmLines.push(`${condPrefix}${g.op} ${qStr};`)
    }
  }
  const openqasm3 = qasmLines.join("\n")
  const depth = gates.length === 0 ? 0 : Math.max(...gates.map((g) => g.column)) + 1

  return {
    ok: true,
    language,
    programName,
    numQubits,
    gates,
    openqasm3,
    metrics: {
      numQubits,
      depth,
      totalOps: gates.length,
      oneQubitGates: oneQ,
      twoQubitGates: twoQ,
      threeQubitGates: threeQ,
      measurements: measCount,
      resets: resetCount,
      hasMidCircuitMeasurement,
      couplingEdges,
    },
    diagnostics,
    sourceSha256,
    qasmSha256: sha256Hex(openqasm3),
    ...(hasClassicalFeedForward ? { hasClassicalFeedForward: true } : {}),
  }
}

export function compileLocalSource(source: string, options?: CompileOptions): CompileResult {
  return compileSource(source, { ...options, localTableau: true })
}

export function compileSource(source: string, options?: CompileOptions): CompileResult {
  const sourceSha256 = sha256Hex(source)
  if (!source || !source.trim()) {
    return buildRejectedCompile(
      "dna-lang",
      "EmptyProgram",
      [{ line: 1, column: 1, severity: "error", message: "Circuit source is empty." }],
      sourceSha256,
    )
  }
  if (source.length > 65536 || new TextEncoder().encode(source).length > 65536) {
    return buildRejectedCompile(
      "dna-lang",
      "OversizedProgram",
      [{ line: 1, column: 1, severity: "error", message: "Source exceeds 64 KiB compiler limit." }],
      sourceSha256,
    )
  }
  const research = matchResearchSource(source)
  if (research && (sourceSha256 !== research.sourceSha256 || sha256Hex(research.qasm) !== research.qasmSha256)) {
    return buildRejectedCompile("dna-lang", "InvalidCatalogPair", [{
      line: 1, column: 1, severity: "error", message: "Research source or OpenQASM failed its digest check.",
    }], sourceSha256)
  }
  const fixture = research ?? matchTauSource(source)
  if (!fixture && /^\s*lang\s+dna\b/.test(source)) {
    return buildRejectedCompile("dna-lang", "UnsupportedDialect", [{
      line: 1, column: 1, severity: "error",
      message: "Only exact research catalog sources are supported for versioned dna::}{::lang. Compile other files with dnalang-core and import the emitted OpenQASM.",
    }], sourceSha256)
  }
  const scheduledSource = fixture?.qasm ?? source
  const flat = readIdleSchedule(scheduledSource)
  if (research && !flat) {
    return buildRejectedCompile("dna-lang", "UnsupportedSchedule", [{
      line: 1, column: 1, severity: "error", message: "Research QASM requires a supported lossless schedule.",
    }], sourceSha256)
  }
  if (flat) {
    const result = compileOpenQasm(flat.kernel, sourceSha256, options)
    if (!result.ok) return result
    if (result.gates.length !== flat.gates) {
      return buildRejectedCompile("openqasm", "UnsupportedSchedule", [{
        line: 1, column: 1, severity: "error", message: "The ideal kernel does not match the scheduled operations.",
      }], sourceSha256)
    }
    return {
      ...result, ...(fixture ? { language: "dna-lang" as const, programName: fixture.id, fixtureId: fixture.id } : {}),
      schedule: flat.schedule, openqasm3: scheduledSource, qasmSha256: sha256Hex(scheduledSource),
      diagnostics: [...result.diagnostics, { line: 1, column: 1, severity: "warning",
        message: "Timing retained in QASM. The simulator treats idle time as identity. No physical schedule was verified." }],
    }
  }
  const cleaned = stripCommentsPreserveLines(source)
  if (/\bdelay\s*\[/i.test(cleaned)) {
    return buildRejectedCompile("openqasm", "UnsupportedSchedule", [{
      line: 1, column: 1, severity: "error",
      message: "Invalid or unsupported delay. Use the flat OpenQASM 3 schedule profile with positive ns waits and terminal measurements.",
    }], sourceSha256)
  }
  if (/^\s*OPENQASM\b/i.test(cleaned) || /^\s*(?:qubit\s*\[|qreg\s+)/m.test(cleaned)) {
    return compileOpenQasm(cleaned, sourceSha256, options)
  }
  return compileDnaLang(cleaned, sourceSha256, options)
}

// ── Exact Complex Statevector Evolution ───────────────────────────────────────

const INV_SQRT2 = Math.SQRT1_2

function apply1QMatrix(
  re: Float64Array,
  im: Float64Array,
  n: number,
  q: number,
  m00r: number,
  m00i: number,
  m01r: number,
  m01i: number,
  m10r: number,
  m10i: number,
  m11r: number,
  m11i: number,
): void {
  const dim = 1 << n
  const step = 1 << q
  for (let base = 0; base < dim; base += step << 1) {
    for (let j = 0; j < step; j++) {
      const i0 = base + j
      const i1 = i0 + step
      const a0r = re[i0]
      const a0i = im[i0]
      const a1r = re[i1]
      const a1i = im[i1]

      re[i0] = m00r * a0r - m00i * a0i + (m01r * a1r - m01i * a1i)
      im[i0] = m00r * a0i + m00i * a0r + (m01r * a1i + m01i * a1r)
      re[i1] = m10r * a0r - m10i * a0i + (m11r * a1r - m11i * a1i)
      im[i1] = m10r * a0i + m10i * a0r + (m11r * a1i + m11i * a1r)
    }
  }
}

/** Applies one unitary gate in place. Exported for the equivalence checker (lib/quantum/equivalence.ts). */
export function applyUnitaryGate(re: Float64Array, im: Float64Array, n: number, g: CompiledGate): void {
  const dim = 1 << n
  switch (g.op) {
    case "h":
      apply1QMatrix(re, im, n, g.qubits[0], INV_SQRT2, 0, INV_SQRT2, 0, INV_SQRT2, 0, -INV_SQRT2, 0)
      return
    case "x":
      apply1QMatrix(re, im, n, g.qubits[0], 0, 0, 1, 0, 1, 0, 0, 0)
      return
    case "y":
      apply1QMatrix(re, im, n, g.qubits[0], 0, 0, 0, -1, 0, 1, 0, 0)
      return
    case "z":
      apply1QMatrix(re, im, n, g.qubits[0], 1, 0, 0, 0, 0, 0, -1, 0)
      return
    case "s":
      apply1QMatrix(re, im, n, g.qubits[0], 1, 0, 0, 0, 0, 0, 0, 1)
      return
    case "sdg":
      apply1QMatrix(re, im, n, g.qubits[0], 1, 0, 0, 0, 0, 0, 0, -1)
      return
    case "t":
      apply1QMatrix(re, im, n, g.qubits[0], 1, 0, 0, 0, 0, 0, INV_SQRT2, INV_SQRT2)
      return
    case "tdg":
      apply1QMatrix(re, im, n, g.qubits[0], 1, 0, 0, 0, 0, 0, INV_SQRT2, -INV_SQRT2)
      return
    case "sx":
      apply1QMatrix(re, im, n, g.qubits[0], 0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5)
      return
    case "rx": {
      const c = Math.cos(g.params[0] / 2)
      const s = Math.sin(g.params[0] / 2)
      apply1QMatrix(re, im, n, g.qubits[0], c, 0, 0, -s, 0, -s, c, 0)
      return
    }
    case "ry": {
      const c = Math.cos(g.params[0] / 2)
      const s = Math.sin(g.params[0] / 2)
      apply1QMatrix(re, im, n, g.qubits[0], c, 0, -s, 0, s, 0, c, 0)
      return
    }
    case "rz": {
      const c = Math.cos(g.params[0] / 2)
      const s = Math.sin(g.params[0] / 2)
      apply1QMatrix(re, im, n, g.qubits[0], c, -s, 0, 0, 0, 0, c, s)
      return
    }
    case "p": {
      const c = Math.cos(g.params[0])
      const s = Math.sin(g.params[0])
      apply1QMatrix(re, im, n, g.qubits[0], 1, 0, 0, 0, 0, 0, c, s)
      return
    }
    case "cx": {
      const cMask = 1 << g.qubits[0]
      const tMask = 1 << g.qubits[1]
      for (let i = 0; i < dim; i++) {
        if ((i & cMask) !== 0 && (i & tMask) === 0) {
          const j = i | tMask
          const tr = re[i]
          const ti = im[i]
          re[i] = re[j]
          im[i] = im[j]
          re[j] = tr
          im[j] = ti
        }
      }
      return
    }
    case "cz": {
      const mask = (1 << g.qubits[0]) | (1 << g.qubits[1])
      for (let i = 0; i < dim; i++) {
        if ((i & mask) === mask) {
          re[i] = -re[i]
          im[i] = -im[i]
        }
      }
      return
    }
    case "swap": {
      const m0 = 1 << g.qubits[0]
      const m1 = 1 << g.qubits[1]
      for (let i = 0; i < dim; i++) {
        if ((i & m0) !== 0 && (i & m1) === 0) {
          const j = (i ^ m0) | m1
          const tr = re[i]
          const ti = im[i]
          re[i] = re[j]
          im[i] = im[j]
          re[j] = tr
          im[j] = ti
        }
      }
      return
    }
    case "rzz": {
      const m0 = 1 << g.qubits[0]
      const m1 = 1 << g.qubits[1]
      const c = Math.cos(g.params[0] / 2)
      const s = Math.sin(g.params[0] / 2)
      for (let i = 0; i < dim; i++) {
        const same = (((i & m0) !== 0) === ((i & m1) !== 0))
        const sign = same ? -1 : 1
        const ar = re[i]
        const ai = im[i]
        re[i] = ar * c - ai * sign * s
        im[i] = ar * sign * s + ai * c
      }
      return
    }
    case "ccx": {
      const cMask = (1 << g.qubits[0]) | (1 << g.qubits[1])
      const tMask = 1 << g.qubits[2]
      for (let i = 0; i < dim; i++) {
        if ((i & cMask) === cMask && (i & tMask) === 0) {
          const j = i | tMask
          const tr = re[i]
          const ti = im[i]
          re[i] = re[j]
          im[i] = im[j]
          re[j] = tr
          im[j] = ti
        }
      }
      return
    }
    default:
      return
  }
}

function collapseQubit(re: Float64Array, im: Float64Array, n: number, q: number, rng: () => number): 0 | 1 {
  const dim = 1 << n
  const mask = 1 << q
  let p1 = 0
  for (let i = 0; i < dim; i++) {
    if ((i & mask) !== 0) p1 += re[i] * re[i] + im[i] * im[i]
  }
  const outcome: 0 | 1 = rng() < p1 ? 1 : 0
  const norm = Math.sqrt(Math.max(1e-15, outcome === 1 ? p1 : 1 - p1))
  const inv = 1 / norm
  for (let i = 0; i < dim; i++) {
    const bit = (i & mask) !== 0 ? 1 : 0
    if (bit === outcome) {
      re[i] *= inv
      im[i] *= inv
    } else {
      re[i] = 0
      im[i] = 0
    }
  }
  return outcome
}

function applyDepolarizing1Q(re: Float64Array, im: Float64Array, n: number, q: number, p: number, rng: () => number): void {
  if (p <= 0) return
  const r = rng()
  if (r >= p) return
  const pick = Math.floor((r / p) * 3)
  const op: GateOp = pick === 0 ? "x" : pick === 1 ? "y" : "z"
  applyUnitaryGate(re, im, n, { op, qubits: [q], params: [], column: 0, line: 0 })
}

/** Workbench trajectory model. Apply only after a unitary that actually ran. */
export function applyGateNoise(re: Float64Array, im: Float64Array, n: number, wires: number[], noise: NoiseConfig, rng: () => number): void {
  const p = wires.length === 1 ? noise.depolarizing1Q : noise.depolarizing2Q / 2
  if (p > 0) for (const q of wires) applyDepolarizing1Q(re, im, n, q, p, rng)
}

function computeQubitExpectations(re: Float64Array, im: Float64Array, n: number): QubitExpectation[] {
  const dim = 1 << n
  const out: QubitExpectation[] = []
  for (let q = 0; q < n; q++) {
    const mask = 1 << q
    let ex = 0
    let ey = 0
    let ez = 0
    let p1 = 0
    for (let i = 0; i < dim; i++) {
      const p = re[i] * re[i] + im[i] * im[i]
      if ((i & mask) === 0) {
        ez += p
        const j = i | mask
        // <X> = 2 Re(a0* a1), <Y> = 2 Im(a0* a1)
        ex += 2 * (re[i] * re[j] + im[i] * im[j])
        ey += 2 * (re[i] * im[j] - im[i] * re[j])
      } else {
        ez -= p
        p1 += p
      }
    }
    out.push({
      qubit: q,
      x: Number(ex.toFixed(6)),
      y: Number(ey.toFixed(6)),
      z: Number(ez.toFixed(6)),
      p1: Number(p1.toFixed(6)),
      // ρ = (I + xX + yY + zZ)/2. Use full precision before rounding the expectations.
      purity: Number(Math.min(1, (1 + ex * ex + ey * ey + ez * ez) / 2).toFixed(6)),
    })
  }
  return out
}

function computeTwoQubitCorrelators(re: Float64Array, im: Float64Array, n: number): {
  correlators: PauliCorrelator[]
  bellWitness: SimulationResult["bellWitness"]
} {
  const dim = 1 << n
  const correlators: PauliCorrelator[] = []

  // Adjacent <Z_i Z_{i+1}>
  for (let q = 0; q < Math.min(n - 1, 6); q++) {
    const m0 = 1 << q
    const m1 = 1 << (q + 1)
    let zz = 0
    for (let i = 0; i < dim; i++) {
      const p = re[i] * re[i] + im[i] * im[i]
      const same = ((i & m0) !== 0) === ((i & m1) !== 0)
      zz += same ? p : -p
    }
    correlators.push({ label: `⟨Z_${q} Z_${q + 1}⟩`, value: Number(zz.toFixed(6)) })
  }

  // Global <X^{\otimes n}>
  const allMask = dim - 1
  let xGlobal = 0
  let zGlobal = 0
  for (let i = 0; i < dim; i++) {
    const j = i ^ allMask
    xGlobal += re[i] * re[j] + im[i] * im[j]
    const p = re[i] * re[i] + im[i] * im[i]
    let pop = 0
    let tmp = i
    while (tmp) {
      pop += tmp & 1
      tmp >>>= 1
    }
    zGlobal += pop % 2 === 0 ? p : -p
  }
  if (n >= 2) {
    correlators.push({ label: `⟨X⊗${n}⟩`, value: Number(xGlobal.toFixed(6)) })
    correlators.push({ label: `⟨Z⊗${n}⟩`, value: Number(zGlobal.toFixed(6)) })
  }

  if (n === 2) {
    let xx = 0
    let yy = 0
    let zz = 0
    for (let i = 0; i < 4; i++) {
      const p = re[i] * re[i] + im[i] * im[i]
      zz += i === 0 || i === 3 ? p : -p
      const j = i ^ 3
      xx += re[i] * re[j] + im[i] * im[j]
      const bits1 = ((i & 1) + ((i >> 1) & 1))
      const ySign = bits1 === 1 ? 1 : -1
      yy += ySign * (re[i] * re[j] + im[i] * im[j])
    }
    const fBell = 0.25 * (1 + xx - yy + zz)
    return {
      correlators,
      bellWitness: {
        applicable: true,
        xx: Number(xx.toFixed(6)),
        yy: Number(yy.toFixed(6)),
        zz: Number(zz.toFixed(6)),
        exactBellFidelity: Number(fBell.toFixed(6)),
        note: "Exact ⟨Φ⁺|ρ|Φ⁺⟩ = (1 + ⟨XX⟩ − ⟨YY⟩ + ⟨ZZ⟩)/4 from statevector. Z-basis shot counts alone bound diagonal population support only.",
      },
    }
  }

  return { correlators, bellWitness: null }
}

function indexToBitstring(idx: number, n: number): string {
  let s = ""
  for (let q = n - 1; q >= 0; q--) {
    s += (idx & (1 << q)) !== 0 ? "1" : "0"
  }
  return s
}

export function simulateSource(
  source: string,
  options?: {
    shots?: number
    seed?: number
    noise?: Partial<NoiseConfig>
    timestamp?: string
    /** Omit for byte-compatible statevector runs. Auto and tableau fall back for non-Clifford gates. */
    mode?: SimulationMode
  },
): SimulationResult {
  const t0 = Date.now()
  const compile = options?.mode ? compileLocalSource(source) : compileSource(source)
  const tableau = usesTableau(compile, options?.mode)
  const noise: NoiseConfig = {
    depolarizing1Q: Math.max(0, Math.min(0.5, options?.noise?.depolarizing1Q ?? 0)),
    depolarizing2Q: Math.max(0, Math.min(0.5, options?.noise?.depolarizing2Q ?? 0)),
    readoutError: Math.max(0, Math.min(0.45, options?.noise?.readoutError ?? 0)),
  }
  const hasNoise = noise.depolarizing1Q > 0 || noise.depolarizing2Q > 0 || noise.readoutError > 0
  const maxAllowedShots = hasNoise || compile.metrics.hasMidCircuitMeasurement || (tableau && compile.numQubits > MAX_QUBITS) ? MAX_SHOTS_TRAJECTORY : MAX_SHOTS_EXACT
  const shots = Math.max(1, Math.min(maxAllowedShots, Math.floor(options?.shots ?? 1024)))
  const seed = (options?.seed ?? 20261117) >>> 0

  if (!compile.ok || (!tableau && compile.numQubits > MAX_QUBITS)) {
    const overLimit = compile.ok && compile.numQubits > MAX_QUBITS
    const rejectedCompile: CompileResult = overLimit
      ? {
          ...compile,
          ok: false,
          diagnostics: [
            ...compile.diagnostics,
            {
              line: 1,
              column: 1,
              severity: "error",
              message: `BROWSER_QUBIT_LIMIT_EXCEEDED: Circuit requires ${compile.numQubits} qubits, exceeding the ${MAX_QUBITS}-qubit browser simulation cap. Use Run in osiris-cli capsule handoff.`,
            },
          ],
        }
      : compile
    return {
      ok: false,
      status: "REJECTED",
      compile: rejectedCompile,
      shots,
      seed,
      noise,
      executionMs: Math.max(1, Date.now() - t0),
      counts: {},
      topOutcomes: [],
      shannonEntropyBits: 0,
      qubitExpectations: [],
      correlators: [],
      bellWitness: null,
      resetEvents: [],
      scientificNote: overLimit
        ? `Circuit requires ${compile.numQubits} qubits (> ${MAX_QUBITS} browser statevector limit); route to osiris-cli execution capsule.`
        : "Rejected at compile validation; no quantum simulation was executed.",
      receipt: null,
    }
  }

  const rng = createSeededRng(seed)
  if (tableau) {
    const data = sampleTableau(compile, shots, noise, rng)
    return finishSimulation(compile, shots, seed, noise, t0, options?.timestamp, data, null, "STABILIZER_TABLEAU")
  }
  const n = compile.numQubits
  const dim = 1 << n
  const counts: Record<string, number> = {}

  // Ideal reference statevector (unitary prefix up to terminal measurements)
  const refRe = new Float64Array(dim)
  const refIm = new Float64Array(dim)
  refRe[0] = 1

  const useTrajectories = hasNoise || compile.metrics.hasMidCircuitMeasurement
  const resetStats = new Map<CompiledGate, { step: number; sumP1: number; fired: number }>()
  let exactProbs: Float64Array | null = null

  if (!useTrajectories) {
    for (const g of compile.gates) {
      if (g.op !== "measure" && g.op !== "reset") {
        applyUnitaryGate(refRe, refIm, n, g)
      }
    }
    const measuredSet = new Set<number>()
    for (const g of compile.gates) {
      if (g.op === "measure") measuredSet.add(g.qubits[0])
    }
    const activeMask =
      measuredSet.size > 0
        ? Array.from(measuredSet).reduce((m, q) => m | (1 << q), 0)
        : dim - 1

    exactProbs = new Float64Array(dim)
    const cdf = new Float64Array(dim)
    let running = 0
    for (let i = 0; i < dim; i++) {
      const p = refRe[i] * refRe[i] + refIm[i] * refIm[i]
      exactProbs[i] = p
      running += p
      cdf[i] = running
    }

    for (let s = 0; s < shots; s++) {
      const u = rng() * running
      let lo = 0
      let hi = dim - 1
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (u <= cdf[mid]) hi = mid
        else lo = mid + 1
      }
      const maskedIdx = lo & activeMask
      const bs = indexToBitstring(maskedIdx, n)
      counts[bs] = (counts[bs] ?? 0) + 1
    }
  } else {
    // Also evolve noiseless unitary approximation for reference Bloch display when no mid-circuit resets exist
    if (!compile.metrics.hasMidCircuitMeasurement) {
      for (const g of compile.gates) {
        if (g.op !== "measure") applyUnitaryGate(refRe, refIm, n, g)
      }
    }
    const trajRe = new Float64Array(dim)
    const trajIm = new Float64Array(dim)
    const hasExplicitMeasure = compile.gates.some((g) => g.op === "measure")
    let maxFlatSlot = n - 1
    for (const g of compile.gates) {
      if (g.flatClbit !== undefined && g.flatClbit > maxFlatSlot) maxFlatSlot = g.flatClbit
      for (const extra of g.extraFlatClbits ?? []) if (extra > maxFlatSlot) maxFlatSlot = extra
      if (g.condition) {
        for (const chk of g.condition.checks) {
          if (chk.bit > maxFlatSlot) maxFlatSlot = chk.bit
        }
      }
    }
    const flatCbits = new Uint8Array(Math.max(n, maxFlatSlot + 1))
    // Reset bookkeeping: pre-reset |1> probability per reset op. Reads the state only; consumes no randomness,
    // so counts are unchanged.
    for (let i = 0; i < compile.gates.length; i++) {
      if (compile.gates[i].op === "reset") resetStats.set(compile.gates[i], { step: i, sumP1: 0, fired: 0 })
    }

    for (let s = 0; s < shots; s++) {
      trajRe.fill(0)
      trajIm.fill(0)
      trajRe[0] = 1
      const cbits = new Uint8Array(n)
      flatCbits.fill(0)

      for (const g of compile.gates) {
        if (g.condition) {
          let fire = true
          for (const chk of g.condition.checks) {
            if (flatCbits[chk.bit] !== chk.expected) {
              fire = false
              break
            }
          }
          if (!fire) continue
        }

        if (g.op === "measure") {
          const q = g.qubits[0]
          let bit = collapseQubit(trajRe, trajIm, n, q, rng)
          if (noise.readoutError > 0 && rng() < noise.readoutError) {
            bit = bit === 1 ? 0 : 1
          }
          cbits[q] = bit
          flatCbits[g.flatClbit !== undefined ? g.flatClbit : q] = bit
          for (const extra of g.extraFlatClbits ?? []) flatCbits[extra] = bit
        } else if (g.op === "reset") {
          const q = g.qubits[0]
          const stat = resetStats.get(g)
          if (stat) {
            const mask = 1 << q
            let p1 = 0
            for (let i = 0; i < trajRe.length; i++) if (i & mask) p1 += trajRe[i] * trajRe[i] + trajIm[i] * trajIm[i]
            stat.sumP1 += p1
            stat.fired++
          }
          const bit = collapseQubit(trajRe, trajIm, n, q, rng)
          if (bit === 1) {
            applyUnitaryGate(trajRe, trajIm, n, { op: "x", qubits: [q], params: [], column: 0, line: 0 })
          }
        } else {
          applyUnitaryGate(trajRe, trajIm, n, g)
          applyGateNoise(trajRe, trajIm, n, g.qubits, noise, rng)
        }
      }

      if (!hasExplicitMeasure) {
        for (let q = 0; q < n; q++) {
          let bit = collapseQubit(trajRe, trajIm, n, q, rng)
          if (noise.readoutError > 0 && rng() < noise.readoutError) {
            bit = bit === 1 ? 0 : 1
          }
          cbits[q] = bit
        }
      }

      let bs = ""
      for (let q = n - 1; q >= 0; q--) bs += cbits[q] ? "1" : "0"
      counts[bs] = (counts[bs] ?? 0) + 1
    }

    if (compile.metrics.hasMidCircuitMeasurement) {
      refRe.set(trajRe)
      refIm.set(trajIm)
    }
  }

  const resetEvents: ResetEvent[] = Array.from(resetStats.entries())
    .map(([g, st]) => ({
      qubit: g.qubits[0],
      step: st.step,
      line: g.line,
      firedShots: st.fired,
      meanPreResetP1: st.fired > 0 ? Number((st.sumP1 / st.fired).toFixed(6)) : null,
      postReset: 0 as const,
    }))
    .sort((a, b) => a.step - b.step)

  return finishSimulation(compile, shots, seed, noise, t0, options?.timestamp,
    { counts, qubitExpectations: computeQubitExpectations(refRe, refIm, n),
      ...computeTwoQubitCorrelators(refRe, refIm, n), resetEvents }, exactProbs, "dna-lang-ts-statevector/1.0")
}

function finishSimulation(
  compile: CompileResult, shots: number, seed: number, noise: NoiseConfig, t0: number, time: string | undefined,
  data: Pick<SimulationResult, "counts" | "qubitExpectations" | "correlators" | "bellWitness" | "resetEvents">,
  exactProbs: Float64Array | null, engine: "STABILIZER_TABLEAU" | "dna-lang-ts-statevector/1.0",
): SimulationResult {
  const { counts, qubitExpectations, correlators, bellWitness, resetEvents } = data
  const n = compile.numQubits
  // Sort outcomes and compute Shannon entropy
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  let entropy = 0
  const topOutcomes = entries.slice(0, 16).map(([bitstring, count]) => {
    const obsP = count / shots
    const idx = parseInt(bitstring, 2)
    const exP = exactProbs ? Number(exactProbs[idx].toFixed(6)) : null
    return { bitstring, count, observedProb: Number(obsP.toFixed(6)), exactProb: exP }
  })
  for (const [, c] of entries) {
    const p = c / shots
    if (p > 0) entropy -= p * Math.log2(p)
  }

  const timestamp = time ?? new Date().toISOString()
  const canonicalOutput = JSON.stringify({
    counts: Object.fromEntries(Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]))),
    noise,
    numQubits: n,
    qasmSha256: compile.qasmSha256,
    seed,
    shots,
  })
  const outputSha256 = sha256Hex(canonicalOutput)
  const receiptPayload = JSON.stringify({
    engine,
    evidence_class: "SIMULATED",
    hardware: false,
    output_sha256: outputSha256,
    qasm_sha256: compile.qasmSha256,
    seed,
    shots,
    source_sha256: compile.sourceSha256,
    timestamp,
  })
  const receiptSha256 = sha256Hex(receiptPayload)
  const resetCount = compile.metrics.resets

  return {
    ok: true,
    status: "COMPLETED",
    compile,
    shots,
    seed,
    noise,
    executionMs: Math.max(1, Date.now() - t0),
    counts,
    topOutcomes,
    shannonEntropyBits: Number(entropy.toFixed(4)),
    qubitExpectations,
    correlators,
    bellWitness,
    scientificNote: engine === "STABILIZER_TABLEAU"
      ? "[SIM] STABILIZER_TABLEAU · SIMULATED · hardware=false. Seeded Clifford trajectories, MSB-first q[n-1]…q[0]. "
        + (compile.metrics.hasMidCircuitMeasurement ? "Dynamic results report measured bits and reset statistics." :
          "Expectations refer to the ideal state before measurement.")
        + (compile.schedule ? " Idle intervals act as identity." : "")
      : compile.schedule
      ? "SIMULATED · hardware=false. Timing and barriers are retained in QASM. Idle time has no physical evolution in this simulation."
      : !exactProbs
      ? "Executed via seeded Monte Carlo quantum trajectories with configured depolarizing/readout channels (SIMULATED, hardware=false). Bitstring order is MSB-first q[n-1]...q[0]."
      : "Executed via exact 2^N statevector evolution + deterministic seeded shot sampling (SIMULATED, hardware=false). Bitstring order is MSB-first q[n-1]...q[0].",
    receipt: {
      receipt_version: "1.0",
      receipt_id: `sim-${receiptSha256.slice(0, 12)}`,
      engine,
      evidence_class: "SIMULATED",
      hardware: false,
      timestamp,
      source_sha256: compile.sourceSha256,
      qasm_sha256: compile.qasmSha256,
      output_sha256: outputSha256,
      receipt_sha256: receiptSha256,
      shots,
      seed,
      noise,
      ...(resetCount > 0 ? { reset_count: resetCount } : {}),
    },
    resetEvents,
  }
}

// ── Interactive QEC Syndrome & Decoder Engine ─────────────────────────────────

export type QecCodeId = "steane_7_1_3" | "rep_d3" | "rep_d5" | "tesseract_16_6_4"

export interface QecDecodeResult {
  codeId: QecCodeId
  codeName: string
  n: number
  k: number
  d: number
  xErrorMask: number[]
  zErrorMask: number[]
  syndromeZ: number[] // detects X errors via H_Z * e_X mod 2
  syndromeX: number[] // detects Z errors via H_X * e_Z mod 2
  decodedXCorrection: number[]
  decodedZCorrection: number[]
  residualX: number[]
  residualZ: number[]
  status: "NO_ERROR" | "CORRECTED_LOGICAL_OK" | "DETECTED_UNCORRECTABLE" | "LOGICAL_FAILURE"
  explanation: string
}

const STEANE_H: number[][] = [
  [1, 0, 1, 0, 1, 0, 1],
  [0, 1, 1, 0, 0, 1, 1],
  [0, 0, 0, 1, 1, 1, 1],
]

function buildRepetitionH(d: number): number[][] {
  const rows: number[][] = []
  for (let i = 0; i < d - 1; i++) {
    const r = new Array<number>(d).fill(0)
    r[i] = 1
    r[i + 1] = 1
    rows.push(r)
  }
  return rows
}

// 4D hypercube face checks + global parity for [[16, 6, 4]] error-detecting code
const TESSERACT_H: number[][] = [
  Array.from({ length: 16 }, () => 1),
  Array.from({ length: 16 }, (_, i) => ((i & 1) === 0 ? 1 : 0)),
  Array.from({ length: 16 }, (_, i) => ((i & 2) === 0 ? 1 : 0)),
  Array.from({ length: 16 }, (_, i) => ((i & 4) === 0 ? 1 : 0)),
  Array.from({ length: 16 }, (_, i) => ((i & 8) === 0 ? 1 : 0)),
]

function matVecMod2(H: number[][], v: number[]): number[] {
  return H.map((row) => row.reduce((acc, h, idx) => acc ^ (h & (v[idx] ?? 0)), 0))
}

function decodeMinimumWeight(H: number[][], n: number, syndrome: number[], maxWeight: number): number[] | null {
  if (syndrome.every((b) => b === 0)) return new Array<number>(n).fill(0)
  // Weight 1
  for (let i = 0; i < n; i++) {
    const cand = new Array<number>(n).fill(0)
    cand[i] = 1
    const s = matVecMod2(H, cand)
    if (s.every((b, k) => b === syndrome[k])) return cand
  }
  if (maxWeight >= 2) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const cand = new Array<number>(n).fill(0)
        cand[i] = 1
        cand[j] = 1
        const s = matVecMod2(H, cand)
        if (s.every((b, k) => b === syndrome[k])) return cand
      }
    }
  }
  return null
}

export function getQecCodeSpec(codeId: QecCodeId): {
  name: string
  n: number
  k: number
  d: number
  hz: number[][]
  hx: number[][]
  logicalX: number[]
  logicalZ: number[]
} {
  if (codeId === "steane_7_1_3") {
    return {
      name: "Steane [[7, 1, 3]] CSS Code",
      n: 7,
      k: 1,
      d: 3,
      hz: STEANE_H,
      hx: STEANE_H,
      logicalX: [1, 1, 1, 1, 1, 1, 1],
      logicalZ: [1, 1, 1, 1, 1, 1, 1],
    }
  }
  if (codeId === "rep_d3") {
    const h = buildRepetitionH(3)
    return {
      name: "Bit-Flip Repetition Code [3, 1, 3]",
      n: 3,
      k: 1,
      d: 3,
      hz: h,
      hx: [],
      logicalX: [1, 1, 1],
      logicalZ: [1, 0, 0],
    }
  }
  if (codeId === "rep_d5") {
    const h = buildRepetitionH(5)
    return {
      name: "Bit-Flip Repetition Code [5, 1, 5]",
      n: 5,
      k: 1,
      d: 5,
      hz: h,
      hx: [],
      logicalX: [1, 1, 1, 1, 1],
      logicalZ: [1, 0, 0, 0, 0],
    }
  }
  return {
    name: "Tesseract [[16, 6, 4]] Hypercube Detection Code",
    n: 16,
    k: 6,
    d: 4,
    hz: TESSERACT_H,
    hx: TESSERACT_H,
    logicalX: [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    logicalZ: [1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  }
}

export function runQecSyndromeCheck(
  codeId: QecCodeId,
  xErrors: number[],
  zErrors: number[],
): QecDecodeResult {
  const spec = getQecCodeSpec(codeId)
  const ex = Array.from({ length: spec.n }, (_, i) => (xErrors[i] ? 1 : 0))
  const ez = Array.from({ length: spec.n }, (_, i) => (zErrors[i] ? 1 : 0))

  const syndromeZ = matVecMod2(spec.hz, ex)
  const syndromeX = spec.hx.length > 0 ? matVecMod2(spec.hx, ez) : []

  const hasAnyError = ex.some((b) => b === 1) || ez.some((b) => b === 1)
  if (codeId === "tesseract_16_6_4") {
    const detected = syndromeZ.some((b) => b === 1) || syndromeX.some((b) => b === 1)
    const zero = new Array<number>(spec.n).fill(0)
    if (!hasAnyError) {
      return {
        codeId,
        codeName: spec.name,
        n: spec.n,
        k: spec.k,
        d: spec.d,
        xErrorMask: ex,
        zErrorMask: ez,
        syndromeZ,
        syndromeX,
        decodedXCorrection: zero,
        decodedZCorrection: zero,
        residualX: ex,
        residualZ: ez,
        status: "NO_ERROR",
        explanation: "Zero syndrome across all 4D hypercube face checks; code state is clean.",
      }
    }
    return {
      codeId,
      codeName: spec.name,
      n: spec.n,
      k: spec.k,
      d: spec.d,
      xErrorMask: ex,
      zErrorMask: ez,
      syndromeZ,
      syndromeX,
      decodedXCorrection: zero,
      decodedZCorrection: zero,
      residualX: ex,
      residualZ: ez,
      status: detected ? "DETECTED_UNCORRECTABLE" : "LOGICAL_FAILURE",
      explanation: detected
        ? "[[16, 6, 4]] d=4 post-selection flag raised: error detected cleanly and shot discarded before logical corruption."
        : "Undetected weight ≥ 4 logical operator traversed the 4D hypercube without triggering face stabilizers.",
    }
  }

  const maxCorrWeight = Math.floor((spec.d - 1) / 2)
  const corrX = decodeMinimumWeight(spec.hz, spec.n, syndromeZ, maxCorrWeight) ?? new Array<number>(spec.n).fill(0)
  const corrZ =
    spec.hx.length > 0
      ? decodeMinimumWeight(spec.hx, spec.n, syndromeX, maxCorrWeight) ?? new Array<number>(spec.n).fill(0)
      : new Array<number>(spec.n).fill(0)

  const residualX = ex.map((b, i) => b ^ corrX[i])
  const residualZ = ez.map((b, i) => b ^ corrZ[i])

  // Check logical commutation: residualX anticommuting with logicalZ or residualZ anticommuting with logicalX
  const flipLogicalZ = residualX.reduce((acc, b, i) => acc ^ (b & spec.logicalZ[i]), 0)
  const flipLogicalX =
    spec.hx.length > 0
      ? residualZ.reduce((acc, b, i) => acc ^ (b & spec.logicalX[i]), 0)
      : ez.some((b) => b === 1)
        ? 1
        : 0

  if (!hasAnyError) {
    return {
      codeId,
      codeName: spec.name,
      n: spec.n,
      k: spec.k,
      d: spec.d,
      xErrorMask: ex,
      zErrorMask: ez,
      syndromeZ,
      syndromeX,
      decodedXCorrection: corrX,
      decodedZCorrection: corrZ,
      residualX,
      residualZ,
      status: "NO_ERROR",
      explanation: "Trivial syndrome s = 0; logical qubit state is intact.",
    }
  }

  const logicalOk = flipLogicalZ === 0 && flipLogicalX === 0
  return {
    codeId,
    codeName: spec.name,
    n: spec.n,
    k: spec.k,
    d: spec.d,
    xErrorMask: ex,
    zErrorMask: ez,
    syndromeZ,
    syndromeX,
    decodedXCorrection: corrX,
    decodedZCorrection: corrZ,
    residualX,
    residualZ,
    status: logicalOk ? "CORRECTED_LOGICAL_OK" : "LOGICAL_FAILURE",
    explanation: logicalOk
      ? `Minimum-weight syndrome decoder identified correction (wt ≤ ${maxCorrWeight}) and restored the logical state.`
      : spec.hx.length === 0 && ez.some((b) => b === 1)
        ? "Bit-flip repetition code has no X-stabilizer checks, so Z phase-flip errors pass through unmonitored."
        : `Injected error weight exceeded t = ${maxCorrWeight}; decoder mapped syndrome to a coset that differs by a logical operator.`,
  }
}

// ── Validated Built-In Circuit Templates ──────────────────────────────────────

export const QUANTUM_TEMPLATES: QuantumTemplate[] = [
  {
    id: "bell-2q",
    title: "Bell Pair |Φ⁺⟩ (2Q · DNA-Lang)",
    language: "dna-lang",
    qubits: 2,
    category: "Entanglement",
    summary: "Canonical 2-qubit maximally entangled Bell pair compiled from DNA-Lang organism syntax.",
    source: `organism BellPair {
  gene entangle() on a, b {
    helix a;
    bond a, b;
    cleave a -> ca;
    cleave b -> cb;
  }
  genome {
    entangle() @ [0, 1];
  }
}`,
  },
  {
    id: "ghz-4q",
    title: "Log-Depth GHZ-4 State (4Q · DNA-Lang)",
    language: "dna-lang",
    qubits: 4,
    category: "Entanglement",
    summary: "Tree-scheduled 2-layer CNOT fanout preparing (|0000⟩ + |1111⟩)/√2 in depth 3 instead of linear depth 4.",
    source: `organism LogDepthGHZ4 {
  gene tree_ghz() on q0, q1, q2, q3 {
    helix q0;
    bond q0, q2;
    bond q0, q1;
    bond q2, q3;
    cleave q0 -> c0;
    cleave q1 -> c1;
    cleave q2 -> c2;
    cleave q3 -> c3;
  }
  genome {
    tree_ghz() @ [0, 1, 2, 3];
  }
}`,
  },
  {
    id: "joint-stabilizer-4q",
    title: "Joint-Stabilizer Witness Pair (4Q · OpenQASM 3)",
    language: "openqasm",
    qubits: 4,
    category: "Benchmark",
    summary:
      "Four-qubit parallel Bell-pair circuit prepared for nine-basis stabilizer tomography (HP-004 F_joint > 0.5 witness certifying Schmidt number d_S ≥ 3; DOI 10.5281/zenodo.24486953, v2.1.0).",
    source: `OPENQASM 3.0;
include "stdgates.inc";
qubit[4] q;
bit[4] c;

// Prepare |Φ⁺⟩_01 ⊗ |Φ⁺⟩_23
h q[0];
cx q[0], q[1];
h q[2];
cx q[2], q[3];

// Rotate into X-basis for joint X⊗4 stabilizer parity check
h q[0];
h q[1];
h q[2];
h q[3];

c[0] = measure q[0];
c[1] = measure q[1];
c[2] = measure q[2];
c[3] = measure q[3];`,
  },
  {
    id: "steane-7q",
    title: "Steane [[7, 1, 3]] Logical |0_L⟩ Encoder (7Q · DNA-Lang)",
    language: "dna-lang",
    qubits: 7,
    category: "Error Correction",
    summary: "Encodes 1 logical qubit across 7 physical qubits into the 8-state even-weight Hamming superposition.",
    source: `organism Steane7Encoder {
  gene encode_zero_logical() on q0, q1, q2, q3, q4, q5, q6 {
    helix q0;
    helix q1;
    helix q3;
    bond q0, q2;
    bond q1, q2;
    bond q0, q4;
    bond q3, q4;
    bond q1, q5;
    bond q3, q5;
    bond q0, q6;
    bond q1, q6;
    bond q3, q6;
    cleave q0 -> c0;
    cleave q1 -> c1;
    cleave q2 -> c2;
    cleave q3 -> c3;
    cleave q4 -> c4;
    cleave q5 -> c5;
    cleave q6 -> c6;
  }
  genome {
    encode_zero_logical() @ [0, 1, 2, 3, 4, 5, 6];
  }
}`,
  },
  {
    id: "rep-d3-syndrome",
    title: "Repetition d=3 Syndrome Extraction w/ Injected X Flip (5Q · DNA-Lang)",
    language: "dna-lang",
    qubits: 5,
    category: "Error Correction",
    summary: "3 data qubits (0,1,2) + 2 syndrome ancillas (3,4) detecting a single X bit-flip on data qubit q1.",
    source: `organism RepetitionD3Syndrome {
  gene syndrome_round() on d0, d1, d2, a0, a1 {
    // Inject single physical bit-flip error on middle data qubit d1
    flip d1;
    // Parity check Z0*Z1 into ancilla a0 (q3)
    bond d0, a0;
    bond d1, a0;
    // Parity check Z1*Z2 into ancilla a1 (q4)
    bond d1, a1;
    bond d2, a1;
    cleave d0 -> cd0;
    cleave d1 -> cd1;
    cleave d2 -> cd2;
    cleave a0 -> s0;
    cleave a1 -> s1;
  }
  genome {
    syndrome_round() @ [0, 1, 2, 3, 4];
  }
}`,
  },
  {
    id: "bitflip-3q-recovery",
    title: "3-Qubit Bit-Flip QEC w/ Coherent Toffoli Recovery (5Q · OpenQASM 3)",
    language: "openqasm",
    qubits: 5,
    category: "Error Correction",
    summary:
      "Encodes |+_L⟩ across 3 data qubits, extracts Z0Z1 & Z1Z2 syndromes into 2 ancillas, and coherently corrects any single-qubit X error via Toffoli gates.",
    source: `OPENQASM 3.0;
include "stdgates.inc";
qubit[5] q;
bit[5] c;

// Prepare |+_L⟩ = (|000⟩ + |111⟩)/sqrt(2) across data qubits q[0..2]
h q[0];
cx q[0], q[1];
cx q[0], q[2];

// Parity syndrome extraction into ancillas q[3] (Z0*Z1) and q[4] (Z1*Z2)
cx q[0], q[3];
cx q[1], q[3];
cx q[1], q[4];
cx q[2], q[4];

// Coherent Toffoli recovery: (a0,a1)=(1,1)->q[1], (1,0)->q[0], (0,1)->q[2]
ccx q[3], q[4], q[1];
x q[4];
ccx q[3], q[4], q[0];
x q[4];
x q[3];
ccx q[3], q[4], q[2];
x q[3];

measure q -> c;`,
  },
  {
    id: "shor-9q",
    title: "Shor [[9, 1, 3]] Full Single-Pauli Coherent QEC (9Q · DNA-Lang)",
    language: "dna-lang",
    qubits: 9,
    category: "Error Correction",
    summary:
      "Concatenates 3-qubit phase-flip and bit-flip codes across 9 qubits to coherently correct arbitrary single-qubit X, Y, or Z errors on superposition states.",
    source: `organism Shor9Qec {
  gene shor_protect_superposition() on q0, q1, q2, q3, q4, q5, q6, q7, q8 {
    // Prepare logical |+⟩ superposition on q0
    helix q0;
    // Outer 3-qubit phase-flip encode across block leaders (q0, q3, q6)
    bond q0, q3;
    bond q0, q6;
    helix q0;
    helix q3;
    helix q6;
    // Inner 3-qubit bit-flip encode inside each 3-qubit block
    bond q0, q1;
    bond q0, q2;
    bond q3, q4;
    bond q3, q5;
    bond q6, q7;
    bond q6, q8;
    // Inner coherent bit-flip decode + Toffoli recovery per block
    bond q0, q1;
    bond q0, q2;
    ccx q1, q2, q0;
    bond q3, q4;
    bond q3, q5;
    ccx q4, q5, q3;
    bond q6, q7;
    bond q6, q8;
    ccx q7, q8, q6;
    // Outer coherent phase-flip decode + Toffoli recovery onto q0
    helix q0;
    helix q3;
    helix q6;
    bond q0, q3;
    bond q0, q6;
    ccx q3, q6, q0;
    // Read out logical wire q0 in X-basis (helix maps recovered |+⟩ -> |0⟩)
    helix q0;
    cleave q0 -> c0;
    cleave q1 -> c1;
    cleave q2 -> c2;
    cleave q3 -> c3;
    cleave q4 -> c4;
    cleave q5 -> c5;
    cleave q6 -> c6;
    cleave q7 -> c7;
    cleave q8 -> c8;
  }
  genome {
    shor_protect_superposition() @ [0, 1, 2, 3, 4, 5, 6, 7, 8];
  }
}`,
  },
  {
    id: "ising-trotter-4q",
    title: "Transverse-Field Ising Trotter Step (4Q · OpenQASM 3)",
    language: "openqasm",
    qubits: 4,
    category: "Hamiltonian",
    summary: "First-order Suzuki-Trotter step exp(-i dt Σ Z_i Z_{i+1}) exp(-i dt h_x Σ X_i) on a 4-spin chain.",
    source: `OPENQASM 3.0;
include "stdgates.inc";
qubit[4] q;
bit[4] c;

// Start in |++++⟩ paramagnetic state and apply ZZ + RX Trotter evolution
h q[0];
h q[1];
h q[2];
h q[3];

rzz(pi/3) q[0], q[1];
rzz(pi/3) q[2], q[3];
rzz(pi/3) q[1], q[2];

rx(pi/4) q[0];
rx(pi/4) q[1];
rx(pi/4) q[2];
rx(pi/4) q[3];

c[0] = measure q[0];
c[1] = measure q[1];
c[2] = measure q[2];
c[3] = measure q[3];`,
  },
]
