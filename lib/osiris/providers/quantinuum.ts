/**
 * Quantinuum Nexus QCCD Provider Client (QNT-02 & QNT-03).
 *
 * Supports:
 * - Tier 1 Syntax Checkers: `H2-1SC`, `H2-2SC` (zero HQC, `hardware: false`, `SIMULATED`)
 * - Tier 2 Emulators:       `H2-1E`, `H2-2E`, `Helios-E` (`hardware: false`, `SIMULATED`)
 * - Tier 3 Live Hardware:   `H2-1`, `H2-2`, `Helios` (requires signed Tier 3 approvalToken;
 *                           `hardware: true`, `HARDWARE_ATTESTED` ONLY with real Nexus `jobId`)
 *
 * Strictly erasable TypeScript + `node:crypto` so `node --test` and Next.js both import it.
 */
import { createHash } from "node:crypto"
import { z } from "zod"
import { compileSource } from "../../quantum/engine.ts"
import { hashCommandArgs } from "../approval-token.ts"

export const QUANTINUUM_SYNTAX_TARGETS = ["H2-1SC", "H2-2SC"] as const
export const QUANTINUUM_EMULATOR_TARGETS = ["H2-1E", "H2-2E", "Helios-E"] as const
export const QUANTINUUM_HARDWARE_TARGETS = ["H2-1", "H2-2", "Helios"] as const

export const QUANTINUUM_TARGETS = [
  ...QUANTINUUM_SYNTAX_TARGETS,
  ...QUANTINUUM_EMULATOR_TARGETS,
  ...QUANTINUUM_HARDWARE_TARGETS,
] as const

export type QuantinuumTarget = (typeof QUANTINUUM_TARGETS)[number]

export const QUANTINUUM_APPROVAL_COMMAND = "quantinuum-submit"
export const HARD_MAX_QUANTINUUM_SHOTS = 10_000
export const DEFAULT_NEXUS_BASE_URL = "https://nexus.quantinuum.com"

export const QuantinuumTargetSchema = z.enum(QUANTINUUM_TARGETS)

export const QuantinuumCompilerOptionsSchema = z.object({
  "tket-opt-level": z.number().int().min(0).max(3).default(2),
  "no-opt": z.boolean().default(false),
  "no-reduce": z.boolean().default(false),
})

export type QuantinuumCompilerOptions = z.infer<typeof QuantinuumCompilerOptionsSchema>

export interface QuantinuumCredentials {
  apiToken: string
  baseUrl?: string
}

export interface QuantinuumTargetSpec {
  target: QuantinuumTarget
  kind: "syntax_checker" | "emulator" | "hardware"
  tier: 1 | 2 | 3
  maxQubits: number
  syntaxTwin: "H2-1SC" | "H2-2SC"
  hqcPer1kShotsBase: number
  usdPerHqc: number
}

const TARGET_SPECS: Record<QuantinuumTarget, QuantinuumTargetSpec> = {
  "H2-1SC": {
    target: "H2-1SC",
    kind: "syntax_checker",
    tier: 1,
    maxQubits: 56,
    syntaxTwin: "H2-1SC",
    hqcPer1kShotsBase: 0,
    usdPerHqc: 0,
  },
  "H2-2SC": {
    target: "H2-2SC",
    kind: "syntax_checker",
    tier: 1,
    maxQubits: 56,
    syntaxTwin: "H2-2SC",
    hqcPer1kShotsBase: 0,
    usdPerHqc: 0,
  },
  "H2-1E": {
    target: "H2-1E",
    kind: "emulator",
    tier: 2,
    maxQubits: 56,
    syntaxTwin: "H2-1SC",
    hqcPer1kShotsBase: 4.5,
    usdPerHqc: 1.0,
  },
  "H2-2E": {
    target: "H2-2E",
    kind: "emulator",
    tier: 2,
    maxQubits: 56,
    syntaxTwin: "H2-2SC",
    hqcPer1kShotsBase: 4.5,
    usdPerHqc: 1.0,
  },
  "Helios-E": {
    target: "Helios-E",
    kind: "emulator",
    tier: 2,
    maxQubits: 98,
    syntaxTwin: "H2-1SC",
    hqcPer1kShotsBase: 6.5,
    usdPerHqc: 1.0,
  },
  "H2-1": {
    target: "H2-1",
    kind: "hardware",
    tier: 3,
    maxQubits: 56,
    syntaxTwin: "H2-1SC",
    hqcPer1kShotsBase: 14.0,
    usdPerHqc: 10.0,
  },
  "H2-2": {
    target: "H2-2",
    kind: "hardware",
    tier: 3,
    maxQubits: 56,
    syntaxTwin: "H2-2SC",
    hqcPer1kShotsBase: 14.0,
    usdPerHqc: 10.0,
  },
  Helios: {
    target: "Helios",
    kind: "hardware",
    tier: 3,
    maxQubits: 98,
    syntaxTwin: "H2-1SC",
    hqcPer1kShotsBase: 22.0,
    usdPerHqc: 10.0,
  },
}

export function classifyQuantinuumTarget(target: QuantinuumTarget): QuantinuumTargetSpec {
  return TARGET_SPECS[target]
}

export function isQuantinuumHardwareTarget(target: QuantinuumTarget): boolean {
  return TARGET_SPECS[target].kind === "hardware"
}

/**
 * Computes Quantinuum H-Series HQC estimate using the published formula:
 *   HQC = 5 + C * (N_1q + 10 * N_2q + 5 * N_m) / 5000
 * where C = shots, N_1q = 1-qubit gates, N_2q = 2-qubit gates, N_m = measurements.
 * Syntax checkers (`H2-1SC`, `H2-2SC`) always cost 0 HQC.
 * Emulators apply an illustrative 0.35x emulator factor; Helios uses an illustrative 1.5x
 * multiplier until public Helios HQC pricing is published.
 */
export function estimateQuantinuumHqc(
  target: QuantinuumTarget,
  numQubits: number,
  twoQubitGates: number,
  shots: number,
  oneQubitGates?: number,
  measurements?: number,
): number {
  const spec = TARGET_SPECS[target]
  if (spec.kind === "syntax_checker") return 0
  const n1q = typeof oneQubitGates === "number" ? Math.max(0, oneQubitGates) : Math.max(1, numQubits)
  const n2q = Math.max(0, twoQubitGates)
  const nMeas = typeof measurements === "number" ? Math.max(0, measurements) : Math.max(1, numQubits)
  const baseHqc = 5 + (shots * (n1q + 10 * n2q + 5 * nMeas)) / 5000
  const multiplier = spec.kind === "emulator" ? 0.35 : target === "Helios" ? 1.5 : 1.0
  return Number((baseHqc * multiplier).toFixed(2))
}

export function quantinuumApprovalArgsHash(input: {
  orgId: string
  target: QuantinuumTarget
  sourceSha256: string
  shots: number
  maxHqc: number
}): string {
  return hashCommandArgs({
    cmd: QUANTINUUM_APPROVAL_COMMAND,
    orgId: input.orgId,
    target: input.target,
    sourceSha256: input.sourceSha256,
    shots: input.shots,
    maxHqc: input.maxHqc,
  })
}

export interface QuantinuumLowerResult {
  ok: boolean
  qasm2: string
  numQubits: number
  depth: number
  twoQubitGates: number
  hasMidCircuitMeasurement: boolean
  hasReset: boolean
  hasClassicalControl: boolean
  compilerOptions: QuantinuumCompilerOptions
  sourceSha256: string
  qasm2Sha256: string
  diagnostics: Array<{ line: number; message: string }>
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

/**
 * Lowers DNA-Lang or OpenQASM 3.0 source into Quantinuum-compatible OpenQASM 2.0
 * while explicitly preserving mid-circuit measurement, `reset`, and classical control
 * (`if(c==k) ...` / `if (c[i] == 1) ...`).
 */
export function lowerToQuantinuumQasm(
  source: string,
  language: "dna-lang" | "openqasm3" | "auto" = "auto",
  rawOptions?: Partial<QuantinuumCompilerOptions>,
): QuantinuumLowerResult {
  const compilerOptions = QuantinuumCompilerOptionsSchema.parse(rawOptions ?? {})
  const sourceSha256 = sha256Hex(source)
  const trimmed = source.trim()

  const looksOpenQasm =
    language === "openqasm3" ||
    (language === "auto" && /(?:OPENQASM|qreg\s|qubit\[)/i.test(trimmed))

  const hasClassicalControl = /\bif\s*\([^)]+\)/.test(trimmed)
  const hasResetRaw = /\breset\s+[a-zA-Z_][a-zA-Z0-9_]*\s*\[\s*\d+\s*\]/.test(trimmed)

  if (looksOpenQasm && hasClassicalControl) {
    // Preserve OpenQASM 2.0 / 3.0 classical-control statements directly when lowering to QASM 2.0
    const lines = trimmed.split(/\r?\n/)
    let numQubits = 0
    let twoQubitGates = 0
    let measureSeen = false
    let gateAfterMeasure = false
    let resetSeen = hasResetRaw
    const bodyLines: string[] = []
    const diagnostics: Array<{ line: number; message: string }> = []

    lines.forEach((rawLine, idx) => {
      const line = rawLine.replace(/\/\/.*$/, "").trim()
      if (!line) return
      if (/^OPENQASM\s+/i.test(line) || /^include\s+/i.test(line)) return

      const q3 = /^qubit\s*\[\s*(\d+)\s*\]\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*;?$/.exec(line)
      const q2 = /^qreg\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\[\s*(\d+)\s*\]\s*;?$/.exec(line)
      if (q3) {
        numQubits = Math.max(numQubits, Number(q3[1]))
        return
      }
      if (q2) {
        numQubits = Math.max(numQubits, Number(q2[2]))
        return
      }
      if (/^(?:bit\s*\[\s*\d+\s*\]|creg\s+)/.test(line)) return

      const normalized = line.endsWith(";") ? line : `${line};`
      // Convert OpenQASM 3 `c[0] = measure q[0];` -> OpenQASM 2 `measure q[0] -> c[0];`
      const m3 = /^([a-zA-Z_]\w*)\s*\[\s*(\d+)\s*\]\s*=\s*measure\s+([a-zA-Z_]\w*)\s*\[\s*(\d+)\s*\]\s*;$/.exec(
        normalized,
      )
      if (m3) {
        measureSeen = true
        bodyLines.push(`measure ${m3[3]}[${m3[4]}] -> ${m3[1]}[${m3[2]}];`)
        return
      }

      const ifConverted = normalized.replace(
        /^if\s*\(\s*([a-zA-Z_]\w*)(?:\s*\[\s*(\d+)\s*\])?\s*==\s*(\d+)\s*\)\s*\{\s*([^}]+)\s*\}\s*;?$/,
        (_m, reg: string, bit: string | undefined, val: string, stmt: string) => {
          const rhs = stmt.trim().replace(/;$/, "")
          const cond = bit !== undefined ? `${reg}[${bit}]==${val}` : `${reg}==${val}`
          return `if(${cond}) ${rhs};`
        },
      )

      if (/\bmeasure\b/.test(ifConverted)) {
        measureSeen = true
      } else if (measureSeen) {
        gateAfterMeasure = true
      }
      if (/\breset\b/.test(ifConverted)) resetSeen = true
      if (/\b(?:cx|cz|swap|rzz|ccx)\b/.test(ifConverted)) twoQubitGates += 1
      bodyLines.push(ifConverted)

      if (numQubits === 0 && /\bq\[(\d+)\]/.test(ifConverted)) {
        diagnostics.push({ line: idx + 1, message: "Qubit register must be declared before gate operations" })
      }
    })

    if (numQubits <= 0) {
      diagnostics.push({ line: 1, message: "No qubit register declared" })
    }

    const ok = diagnostics.length === 0 && numQubits > 0
    const qasm2 = ok
      ? [
          "OPENQASM 2.0;",
          'include "qelib1.inc";',
          `qreg q[${numQubits}];`,
          `creg c[${numQubits}];`,
          ...bodyLines,
        ].join("\n")
      : ""

    return {
      ok,
      qasm2,
      numQubits,
      depth: Math.max(1, bodyLines.length),
      twoQubitGates,
      hasMidCircuitMeasurement: gateAfterMeasure,
      hasReset: resetSeen,
      hasClassicalControl: true,
      compilerOptions,
      sourceSha256,
      qasm2Sha256: sha256Hex(qasm2),
      diagnostics,
    }
  }

  // Standard DNA-Lang / OpenQASM 3.0 AST compilation + lowering to Quantinuum OpenQASM 2.0
  const compiled = compileSource(source)
  if (!compiled.ok) {
    return {
      ok: false,
      qasm2: "",
      numQubits: compiled.numQubits,
      depth: 0,
      twoQubitGates: 0,
      hasMidCircuitMeasurement: false,
      hasReset: false,
      hasClassicalControl: false,
      compilerOptions,
      sourceSha256,
      qasm2Sha256: sha256Hex(""),
      diagnostics: compiled.diagnostics.map((d) => ({ line: d.line, message: d.message })),
    }
  }

  const emitted: string[] = [
    "OPENQASM 2.0;",
    'include "qelib1.inc";',
    `qreg q[${compiled.numQubits}];`,
    `creg c[${compiled.numQubits}];`,
  ]

  for (const gate of compiled.gates) {
    const qArgs = gate.qubits.map((q) => `q[${q}]`).join(", ")
    if (gate.op === "measure") {
      emitted.push(`measure q[${gate.qubits[0]}] -> c[${gate.qubits[0]}];`)
    } else if (gate.op === "reset") {
      emitted.push(`reset q[${gate.qubits[0]}];`)
    } else if (gate.params.length > 0) {
      const opName = gate.op === "p" ? "u1" : gate.op
      emitted.push(`${opName}(${gate.params.join(", ")}) ${qArgs};`)
    } else {
      emitted.push(`${gate.op} ${qArgs};`)
    }
  }

  const qasm2 = emitted.join("\n")
  return {
    ok: true,
    qasm2,
    numQubits: compiled.numQubits,
    depth: compiled.metrics.depth,
    twoQubitGates: compiled.metrics.twoQubitGates,
    hasMidCircuitMeasurement: compiled.metrics.hasMidCircuitMeasurement,
    hasReset: compiled.metrics.resets > 0,
    hasClassicalControl: false,
    compilerOptions,
    sourceSha256,
    qasm2Sha256: sha256Hex(qasm2),
    diagnostics: [],
  }
}

function nexusBaseUrl(credentials: QuantinuumCredentials): string {
  return (credentials.baseUrl ?? process.env.QUANTINUUM_NEXUS_BASE_URL ?? DEFAULT_NEXUS_BASE_URL)
    .trim()
    .replace(/\/$/, "")
}

export async function checkQuantinuumConnection(
  credentials: QuantinuumCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean
  status: number
  targets: string[]
  error?: string
}> {
  if (!credentials.apiToken || credentials.apiToken.trim().length < 8) {
    return { ok: false, status: 401, targets: [], error: "Quantinuum Nexus token is missing or too short" }
  }

  try {
    const res = await fetchImpl(`${nexusBaseUrl(credentials)}/api/v1/backends`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${credentials.apiToken.trim()}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8_000),
    })

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        targets: [],
        error: `Quantinuum Nexus returned HTTP ${res.status}`,
      }
    }

    const body = (await res.json().catch(() => null)) as
      | { backends?: Array<{ name?: string } | string> }
      | Array<{ name?: string } | string>
      | null

    const rawList = Array.isArray(body) ? body : Array.isArray(body?.backends) ? body.backends : []
    const targets = rawList
      .map((item) => (typeof item === "string" ? item : typeof item?.name === "string" ? item.name : ""))
      .filter(Boolean)

    return {
      ok: true,
      status: res.status,
      targets: targets.length > 0 ? targets : [...QUANTINUUM_TARGETS],
    }
  } catch (err) {
    return {
      ok: false,
      status: 502,
      targets: [],
      error: err instanceof Error ? err.message : "Network error contacting Quantinuum Nexus",
    }
  }
}

export async function runSyntaxCheck(
  circuit: QuantinuumLowerResult,
  target: "H2-1SC" | "H2-2SC",
  credentials: QuantinuumCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean
  target: "H2-1SC" | "H2-2SC"
  tier: 1
  hardware: false
  evidenceClass: "SIMULATED"
  verifiedStatus: "PREVIEW_COMPLETE" | "FAILED_PARITY"
  hqcCost: 0
  diagnostics: Array<{ line: number; message: string }>
  jobId?: string
}> {
  if (!circuit.ok) {
    return {
      ok: false,
      target,
      tier: 1,
      hardware: false,
      evidenceClass: "SIMULATED",
      verifiedStatus: "FAILED_PARITY",
      hqcCost: 0,
      diagnostics: circuit.diagnostics,
    }
  }

  const spec = TARGET_SPECS[target]
  if (circuit.numQubits > spec.maxQubits) {
    return {
      ok: false,
      target,
      tier: 1,
      hardware: false,
      evidenceClass: "SIMULATED",
      verifiedStatus: "FAILED_PARITY",
      hqcCost: 0,
      diagnostics: [{ line: 1, message: `Circuit uses ${circuit.numQubits} qubits, exceeding ${target} (${spec.maxQubits}Q)` }],
    }
  }

  try {
    const res = await fetchImpl(`${nexusBaseUrl(credentials)}/api/v1/jobs`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credentials.apiToken.trim()}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        machine: target,
        language: "OPENQASM 2.0",
        program: circuit.qasm2,
        count: 1,
        options: {
          compiler_options: circuit.compilerOptions,
          syntax_check_only: true,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    })

    const data = (await res.json().catch(() => null)) as {
      job?: string
      id?: string
      error?: string
      diagnostics?: Array<{ line?: number; message?: string }>
    } | null

    if (!res.ok) {
      return {
        ok: false,
        target,
        tier: 1,
        hardware: false,
        evidenceClass: "SIMULATED",
        verifiedStatus: "FAILED_PARITY",
        hqcCost: 0,
        diagnostics: [{ line: 1, message: data?.error ?? `Nexus syntax check rejected (${res.status})` }],
      }
    }

    return {
      ok: true,
      target,
      tier: 1,
      hardware: false,
      evidenceClass: "SIMULATED",
      verifiedStatus: "PREVIEW_COMPLETE",
      hqcCost: 0,
      diagnostics: [],
      jobId: data?.job ?? data?.id,
    }
  } catch (err) {
    return {
      ok: false,
      target,
      tier: 1,
      hardware: false,
      evidenceClass: "SIMULATED",
      verifiedStatus: "FAILED_PARITY",
      hqcCost: 0,
      diagnostics: [{ line: 1, message: err instanceof Error ? err.message : "Syntax check network error" }],
    }
  }
}

export interface SubmitQuantinuumJobParams {
  target: QuantinuumTarget
  source: string
  language?: "dna-lang" | "openqasm3" | "auto"
  shots: number
  maxShots?: number
  maxHqc?: number
  compilerOptions?: Partial<QuantinuumCompilerOptions>
  approvedTier3: boolean
  credentials: QuantinuumCredentials
}

export interface SubmitQuantinuumJobResult {
  ok: boolean
  status: number
  target: QuantinuumTarget
  tier: 1 | 2 | 3
  hardware: boolean
  evidenceClass: "SIMULATED" | "HARDWARE_ATTESTED"
  verifiedStatus: "PREVIEW_COMPLETE" | "VERIFIED" | "FAILED_PARITY"
  providerJobId: string | null
  shotsRequested: number
  estimatedHqc: number
  sourceSha256: string
  qasm2Sha256: string
  syntaxCheckPassed: boolean
  counts?: Record<string, number>
  calibrationMetadata?: Record<string, unknown>
  error?: string
}

export async function submitQuantinuumJob(
  params: SubmitQuantinuumJobParams,
  fetchImpl: typeof fetch = fetch,
): Promise<SubmitQuantinuumJobResult> {
  const spec = TARGET_SPECS[params.target]
  const lowered = lowerToQuantinuumQasm(params.source, params.language ?? "auto", params.compilerOptions)

  const fail = (status: number, error: string, syntaxCheckPassed = false): SubmitQuantinuumJobResult => ({
    ok: false,
    status,
    target: params.target,
    tier: spec.tier,
    hardware: false,
    evidenceClass: "SIMULATED",
    verifiedStatus: "FAILED_PARITY",
    providerJobId: null,
    shotsRequested: params.shots,
    estimatedHqc: 0,
    sourceSha256: lowered.sourceSha256,
    qasm2Sha256: lowered.qasm2Sha256,
    syntaxCheckPassed,
    error,
  })

  if (!lowered.ok) {
    return fail(422, lowered.diagnostics.map((d) => `L${d.line}: ${d.message}`).join("; ") || "QASM lowering failed")
  }

  const effectiveShotCap = Math.min(HARD_MAX_QUANTINUUM_SHOTS, Math.max(1, params.maxShots ?? HARD_MAX_QUANTINUUM_SHOTS))
  if (params.shots < 1 || params.shots > effectiveShotCap) {
    return fail(400, `Shot count ${params.shots} exceeds hard Quantinuum cap (${effectiveShotCap})`)
  }

  if (lowered.numQubits > spec.maxQubits) {
    return fail(422, `Circuit requires ${lowered.numQubits} qubits, exceeding ${params.target} (${spec.maxQubits}Q)`)
  }

  // Tier 3 live hardware ALWAYS fails closed 403 without explicit verified Tier 3 approval.
  if (spec.kind === "hardware" && !params.approvedTier3) {
    return fail(403, `Target '${params.target}' is live Quantinuum hardware and requires a valid signed Tier 3 approvalToken.`)
  }

  const estimatedHqc = estimateQuantinuumHqc(params.target, lowered.numQubits, lowered.twoQubitGates, params.shots)
  if (typeof params.maxHqc === "number" && estimatedHqc > params.maxHqc) {
    return fail(400, `Estimated HQC cost (${estimatedHqc}) exceeds configured per-job HQC cap (${params.maxHqc})`)
  }

  // Tier 1 syntax checker direct path (free, hardware=false, SIMULATED)
  if (spec.kind === "syntax_checker") {
    const check = await runSyntaxCheck(
      lowered,
      params.target as "H2-1SC" | "H2-2SC",
      params.credentials,
      fetchImpl,
    )
    if (!check.ok) {
      return fail(422, check.diagnostics.map((d) => d.message).join("; ") || "Syntax check failed", false)
    }
    return {
      ok: true,
      status: 200,
      target: params.target,
      tier: 1,
      hardware: false,
      evidenceClass: "SIMULATED",
      verifiedStatus: "PREVIEW_COMPLETE",
      providerJobId: check.jobId ?? null,
      shotsRequested: 0,
      estimatedHqc: 0,
      sourceSha256: lowered.sourceSha256,
      qasm2Sha256: lowered.qasm2Sha256,
      syntaxCheckPassed: true,
    }
  }

  // Automatic H2-1SC / H2-2SC pre-flight BEFORE any paid emulator or live hardware submission.
  const preflight = await runSyntaxCheck(lowered, spec.syntaxTwin, params.credentials, fetchImpl)
  if (!preflight.ok) {
    return fail(
      422,
      `Pre-flight ${spec.syntaxTwin} syntax check failed before paid dispatch: ${preflight.diagnostics.map((d) => d.message).join("; ")}`,
      false,
    )
  }

  try {
    const res = await fetchImpl(`${nexusBaseUrl(params.credentials)}/api/v1/jobs`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.credentials.apiToken.trim()}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        machine: params.target,
        language: "OPENQASM 2.0",
        program: lowered.qasm2,
        count: params.shots,
        options: {
          compiler_options: lowered.compilerOptions,
        },
      }),
      signal: AbortSignal.timeout(12_000),
    })

    const data = (await res.json().catch(() => null)) as {
      job?: string
      id?: string
      cost?: number
      counts?: Record<string, number>
      calibration?: Record<string, unknown>
      error?: string
    } | null

    const providerJobId = data?.job ?? data?.id ?? null
    if (!res.ok || !providerJobId) {
      return fail(res.status >= 400 ? res.status : 502, data?.error ?? `Quantinuum submission failed (${res.status})`, true)
    }

    // Invariant: ONLY live hardware targets (`H2-1`, `H2-2`, `Helios`) with real providerJobId can be HARDWARE_ATTESTED.
    const isHardware = spec.kind === "hardware"
    return {
      ok: true,
      status: 201,
      target: params.target,
      tier: spec.tier,
      hardware: isHardware,
      evidenceClass: isHardware ? "HARDWARE_ATTESTED" : "SIMULATED",
      verifiedStatus: isHardware && data?.counts ? "VERIFIED" : "PREVIEW_COMPLETE",
      providerJobId,
      shotsRequested: params.shots,
      estimatedHqc: typeof data?.cost === "number" ? data.cost : estimatedHqc,
      sourceSha256: lowered.sourceSha256,
      qasm2Sha256: lowered.qasm2Sha256,
      syntaxCheckPassed: true,
      counts: data?.counts,
      calibrationMetadata: data?.calibration,
    }
  } catch (err) {
    return fail(502, err instanceof Error ? err.message : "Network error submitting Quantinuum job", true)
  }
}

export async function pollQuantinuumJob(
  jobId: string,
  target: QuantinuumTarget,
  credentials: QuantinuumCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean
  jobId: string
  status: string
  target: QuantinuumTarget
  hardware: boolean
  evidenceClass: "SIMULATED" | "HARDWARE_ATTESTED"
  shotsExecuted: number
  hqcCost: number
  counts: Record<string, number>
  calibrationMetadata: Record<string, unknown>
  error?: string
}> {
  const spec = TARGET_SPECS[target]
  const isHardware = spec.kind === "hardware"

  try {
    const res = await fetchImpl(`${nexusBaseUrl(credentials)}/api/v1/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${credentials.apiToken.trim()}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    })

    const data = (await res.json().catch(() => null)) as {
      status?: string
      results?: Record<string, string[]>
      counts?: Record<string, number>
      cost?: number
      shots?: number
      calibration?: Record<string, unknown>
      error?: string
    } | null

    if (!res.ok || !data) {
      return {
        ok: false,
        jobId,
        status: "error",
        target,
        hardware: false,
        evidenceClass: "SIMULATED",
        shotsExecuted: 0,
        hqcCost: 0,
        counts: {},
        calibrationMetadata: {},
        error: data?.error ?? `Nexus poll failed (${res.status})`,
      }
    }

    const counts: Record<string, number> = {}
    if (data.counts && typeof data.counts === "object") {
      for (const [k, v] of Object.entries(data.counts)) {
        if (typeof v === "number") counts[k] = v
      }
    } else if (data.results && typeof data.results === "object") {
      const firstReg = Object.values(data.results)[0]
      if (Array.isArray(firstReg)) {
        for (const bitstring of firstReg) {
          counts[bitstring] = (counts[bitstring] ?? 0) + 1
        }
      }
    }

    const shotsExecuted =
      typeof data.shots === "number"
        ? data.shots
        : Object.values(counts).reduce((sum, n) => sum + n, 0)

    const completed = String(data.status ?? "").toLowerCase() === "completed"

    return {
      ok: true,
      jobId,
      status: String(data.status ?? "unknown"),
      target,
      hardware: isHardware && completed && shotsExecuted > 0,
      evidenceClass: isHardware && completed && shotsExecuted > 0 ? "HARDWARE_ATTESTED" : "SIMULATED",
      shotsExecuted,
      hqcCost: typeof data.cost === "number" ? data.cost : 0,
      counts,
      calibrationMetadata: data.calibration ?? {},
    }
  } catch (err) {
    return {
      ok: false,
      jobId,
      status: "error",
      target,
      hardware: false,
      evidenceClass: "SIMULATED",
      shotsExecuted: 0,
      hqcCost: 0,
      counts: {},
      calibrationMetadata: {},
      error: err instanceof Error ? err.message : "Network error polling Quantinuum Nexus",
    }
  }
}
