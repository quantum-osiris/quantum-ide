import "server-only"

import { createHash } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { compileSource, QUANTUM_TEMPLATES, simulateSource, type NoiseConfig } from "@/lib/quantum/engine"
import { ADAPTIVE_QEC_SOURCE } from "@/lib/quantum/adaptive-qec"
import {
  ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
  ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE,
  LAFLAMME_513_DNA_SOURCE,
  LAFLAMME_513_QASM_SOURCE,
} from "@/lib/quantum/laflamme-513"
import {
  assertSafeTenantWorkspacePath,
  buildCliArgv,
  COMMAND_TIERS,
  type CliRunResult,
  type CliStreamChunk,
  type OsirisCliCommand,
  type WorkerInput,
} from "./cli-contracts"
import { computeArtifactDigest, DEFAULT_WORKSPACE_ROOT, dispatchWorkerCli } from "./cli-worker-client"

export type { CliRunResult, CliStreamChunk }

const BUILTIN_FILES: Record<string, string> = {
  "adaptive_qec.dna": ADAPTIVE_QEC_SOURCE,
  "adaptive_qec_dynamic.qasm": ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
  "adaptive_qec_multiround.qasm": ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE,
  "laflamme_513.dna": LAFLAMME_513_DNA_SOURCE,
  "laflamme_513_dynamic.qasm": LAFLAMME_513_QASM_SOURCE,
  "bell.dna": QUANTUM_TEMPLATES[0]?.source ?? "",
  "bell_state.dna": QUANTUM_TEMPLATES[0]?.source ?? "",
  "scratch.dna": QUANTUM_TEMPLATES[0]?.source ?? "",
  "ghz_4q.dna": QUANTUM_TEMPLATES[1]?.source ?? QUANTUM_TEMPLATES[0]?.source ?? "",
  "steane_qec.dna":
    QUANTUM_TEMPLATES.find((t) => t.id.includes("steane"))?.source ?? QUANTUM_TEMPLATES[0]?.source ?? "",
  "h2_qccd_qec_starter.qasm": [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[5] q;",
    "bit[5] c;",
    "h q[0];",
    "cx q[0], q[1];",
    "cx q[0], q[2];",
    "x q[1];",
    "cx q[0], q[3];",
    "cx q[1], q[3];",
    "cx q[1], q[4];",
    "cx q[2], q[4];",
    "measure q -> c;",
  ].join("\n"),
  "bitflip_qec.qasm": [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[5] q;",
    "bit[5] c;",
    "// 3-qubit bit-flip QEC: data q[0..2], syndrome ancillas q[3..4] (Z0*Z1, Z1*Z2)",
    "h q[0];",
    "cx q[0], q[1];",
    "cx q[0], q[2];",
    "cx q[0], q[3];",
    "cx q[1], q[3];",
    "cx q[1], q[4];",
    "cx q[2], q[4];",
    "ccx q[3], q[4], q[1];",
    "x q[4];",
    "ccx q[3], q[4], q[0];",
    "x q[4];",
    "x q[3];",
    "ccx q[3], q[4], q[2];",
    "x q[3];",
    "measure q -> c;",
  ].join("\n"),
  "vqe_h2.qasm": [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[2] q;",
    "bit[2] c;",
    "x q[0];",
    "ry(0.38) q[0];",
    "cx q[0], q[1];",
    "rz(-0.22) q[1];",
    "cx q[0], q[1];",
    "measure q -> c;",
  ].join("\n"),
}

export const IN_PROCESS_EXECUTOR_LABEL = "in-process TypeScript engine (osiris-cli worker not configured; osiris-cli did not run)"
export const IN_PROCESS_FALLBACK_EXECUTOR_LABEL = "in-process TypeScript engine (osiris-cli worker capability fallback; osiris-cli did not run)"

const NOISE_MAP: Record<string, NoiseConfig> = {
  ideal: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
  depolarizing: { depolarizing1Q: 0.001, depolarizing2Q: 0.005, readoutError: 0.01 },
  heron_r2: { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.012 },
  qccd: { depolarizing1Q: 0.0003, depolarizing2Q: 0.0015, readoutError: 0.003 },
}

export async function resolveWorkspaceFileSource(opts: {
  file: string
  activeFile?: string
  activeSource?: string
  supabase?: SupabaseClient | null
  orgId: string
}): Promise<string | null> {
  const baseName = opts.file.split("/").pop()?.trim() ?? opts.file.trim()

  if (opts.activeSource?.trim()) {
    if (!opts.activeFile || opts.activeFile === opts.file || opts.activeFile.endsWith(baseName)) {
      return opts.activeSource
    }
  }

  if (opts.supabase) {
    const stem = baseName.replace(/\.(dna|qasm|py)$/i, "")
    const { data: projects } = await opts.supabase
      .from("projects")
      .select("name, source_code")
      .eq("org_id", opts.orgId)
      .eq("archived", false)
      .in("name", [baseName, stem])
      .limit(1)
    const matched = Array.isArray(projects) ? projects[0] : null
    if (matched && typeof matched.source_code === "string" && matched.source_code.trim()) {
      return matched.source_code
    }
  }

  // Exact starter-template filenames only. A missing file is reported as missing, never
  // replaced by another project's source or a template whose name merely looks similar.
  if (BUILTIN_FILES[baseName]) return BUILTIN_FILES[baseName]
  return null
}

export async function runInProcessTier1(opts: {
  orgId: string
  workspaceId: string
  command: OsirisCliCommand
  activeFile?: string
  activeSource?: string
  supabase?: SupabaseClient | null
  onChunk?: (event: CliStreamChunk) => void | Promise<void>
  /** Frozen saved revision(s). When present, the file is taken from here only: no lookup, no fallback. */
  inputs?: WorkerInput[]
}): Promise<CliRunResult> {
  const startedAt = Date.now()
  const workspaceRoot = process.env.OSIRIS_WORKSPACE_ROOT ?? DEFAULT_WORKSPACE_ROOT

  try {
    assertSafeTenantWorkspacePath(workspaceRoot, opts.orgId, opts.workspaceId)
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid tenant workspace"
    return {
      ok: false,
      exitCode: -1,
      stdout: "",
      stderr: message,
      durationMs: Math.max(1, Date.now() - startedAt),
      artifactSha256: computeArtifactDigest([], "", message),
      truncated: false,
      timedOut: false,
      errorCode: "INVALID_WORKSPACE",
      error: message,
    }
  }

  const argv = buildCliArgv(opts.command)
  const cmd = opts.command
  // Say plainly which engine produced the output; osiris-cli did not run.
  const executorLabel = process.env.OSIRIS_CLI_WORKER_URL?.trim()
    ? IN_PROCESS_FALLBACK_EXECUTOR_LABEL
    : IN_PROCESS_EXECUTOR_LABEL
  let header = `[executor] ${executorLabel} · requested: osiris ${argv.join(" ")}`

  if (cmd.cmd !== "compile" && cmd.cmd !== "sim" && cmd.cmd !== "inspect") {
    const msg = `Command '${cmd.cmd}' requires an external OSIRIS CLI worker.`
    return {
      ok: false,
      exitCode: -1,
      stdout: "",
      stderr: msg,
      durationMs: Math.max(1, Date.now() - startedAt),
      artifactSha256: computeArtifactDigest(argv, "", msg),
      truncated: false,
      timedOut: false,
      errorCode: "BACKEND_REQUIRED",
      error: msg,
    }
  }

  let source: string | null
  let inputSha256: string | undefined
  if (opts.inputs && opts.inputs.length > 0) {
    // Same contract as the worker: run exactly the delivered bytes for this path, re-hashed here.
    const delivered = opts.inputs.find((i) => i.path === cmd.file)
    const recomputed = delivered ? createHash("sha256").update(delivered.content, "utf8").digest("hex") : null
    if (!delivered || recomputed !== delivered.sha256) {
      const stderr = delivered
        ? `Input ${cmd.file} failed its hash check (expected ${delivered.sha256}, got ${recomputed}). Nothing was run.\n`
        : `No input was delivered for ${cmd.file}. Nothing was run.\n`
      await opts.onChunk?.({ stream: "stderr", text: stderr, seq: 1 })
      return {
        ok: false, exitCode: 2, stdout: "", stderr, durationMs: Math.max(1, Date.now() - startedAt),
        artifactSha256: computeArtifactDigest(argv, "", stderr), truncated: false, timedOut: false,
        errorCode: "INPUT_REQUIRED", error: stderr.trim(),
      }
    }
    source = delivered.content
    inputSha256 = recomputed
    header += `\n[input] ${delivered.path} sha256=${recomputed} (recomputed by in-process engine)`
  } else {
    source = await resolveWorkspaceFileSource({
      file: cmd.file,
      activeFile: opts.activeFile,
      activeSource: opts.activeSource,
      supabase: opts.supabase,
      orgId: opts.orgId,
    })
  }

  if (!source) {
    const stderr = `File '${cmd.file}' was not found in workspace or built-in starter templates (try bell_state.dna, ghz_4q.dna, h2_qccd_qec_starter.qasm, or save your project first).\n`
    await opts.onChunk?.({ stream: "stderr", text: stderr, seq: 1 })
    return {
      ok: false,
      exitCode: 2,
      stdout: "",
      stderr,
      durationMs: Math.max(1, Date.now() - startedAt),
      artifactSha256: computeArtifactDigest(argv, "", stderr),
      truncated: false,
      timedOut: false,
    }
  }

  inputSha256 ??= createHash("sha256").update(source, "utf8").digest("hex")
  const compiled = compileSource(source)
  if (!compiled.ok) {
    const stderr = `${compiled.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("\n")}\n`
    await opts.onChunk?.({ stream: "stderr", text: stderr, seq: 1 })
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr,
      durationMs: Math.max(1, Date.now() - startedAt),
      artifactSha256: computeArtifactDigest(argv, "", stderr),
      truncated: false,
      timedOut: false,
      inputSha256,
    }
  }

  if (cmd.cmd === "compile") {
    const stdout = [
      header,
      `[compile] ok · ${compiled.numQubits} qubits · depth=${compiled.metrics.depth} · 2Q=${compiled.metrics.twoQubitGates} · gates=${compiled.gates.length}`,
      `[sha256] source=${compiled.sourceSha256} qasm=${compiled.qasmSha256}`,
      compiled.openqasm3,
      "",
    ].join("\n")
    await opts.onChunk?.({ stream: "stdout", text: stdout, seq: 1 })
    return {
      ok: true,
      exitCode: 0,
      stdout,
      stderr: "",
      durationMs: Math.max(1, Date.now() - startedAt),
      artifactSha256: computeArtifactDigest(argv, stdout, ""),
      truncated: false,
      timedOut: false,
      inputSha256,
    }
  }

  if (cmd.cmd === "inspect") {
    const summary = {
      file: cmd.file,
      qubits: compiled.numQubits,
      depth: compiled.metrics.depth,
      singleQubitGates: compiled.metrics.oneQubitGates,
      twoQubitGates: compiled.metrics.twoQubitGates,
      measurements: compiled.metrics.measurements,
      totalOperations: compiled.gates.length,
      sourceSha256: compiled.sourceSha256,
      qasmSha256: compiled.qasmSha256,
      evidenceClass: "SIMULATED",
      hardware: false,
    }
    const stdout = `${header}\n${JSON.stringify(summary, null, 2)}\n`
    await opts.onChunk?.({ stream: "stdout", text: stdout, seq: 1 })
    return {
      ok: true,
      exitCode: 0,
      stdout,
      stderr: "",
      durationMs: Math.max(1, Date.now() - startedAt),
      artifactSha256: computeArtifactDigest(argv, stdout, ""),
      truncated: false,
      timedOut: false,
      inputSha256,
    }
  }

  // cmd.cmd === "sim"
  const sim = simulateSource(source, {
    shots: cmd.shots,
    seed: cmd.seed ?? 20261121,
    noise: NOISE_MAP[cmd.noiseModel] ?? NOISE_MAP.ideal,
  })
  const effectiveNoise = NOISE_MAP[cmd.noiseModel] ?? NOISE_MAP.ideal
  const topLines = sim.topOutcomes
    .slice(0, 8)
    .map((o) => `  |${o.bitstring}⟩ : ${String(o.count).padStart(5, " ")} (${(o.observedProb * 100).toFixed(2)}%)`)
    .join("\n")
  const stdout = [
    header,
    `[compile] ${compiled.numQubits} qubits · depth=${compiled.metrics.depth} · 2Q=${compiled.metrics.twoQubitGates}`,
    `[evidence] SIMULATED (hardware=false, noise=${cmd.noiseModel}, shots=${cmd.shots}, bitstrings=q[n-1]..q[0])`,
    `[noise] requested=${cmd.noiseModel} effective=depolarizing1Q:${effectiveNoise.depolarizing1Q},depolarizing2Q:${effectiveNoise.depolarizing2Q},readoutError:${effectiveNoise.readoutError}`,
    `[counts]\n${topLines}`,
    `[receipt] sha256=${sim.receipt?.receipt_sha256 ?? compiled.sourceSha256}`,
    "",
  ].join("\n")
  await opts.onChunk?.({ stream: "stdout", text: stdout, seq: 1 })
  return {
    ok: sim.ok,
    exitCode: sim.ok ? 0 : 1,
    stdout,
    stderr: "",
    durationMs: Math.max(1, Date.now() - startedAt),
    artifactSha256: computeArtifactDigest(argv, stdout, ""),
    truncated: false,
    timedOut: false,
    inputSha256,
  }
}

export async function executeOsirisCli(opts: {
  orgId: string
  workspaceId: string
  runId: string
  command: OsirisCliCommand
  timeoutMs?: number
  activeFile?: string
  activeSource?: string
  supabase?: SupabaseClient | null
  onChunk?: (event: CliStreamChunk) => void | Promise<void>
  /** Frozen saved revision(s) for worker runs; see lib/osiris/run-inputs.ts. */
  inputs?: WorkerInput[]
}): Promise<CliRunResult> {
  const workerUrl = process.env.OSIRIS_CLI_WORKER_URL?.trim()
  if (!workerUrl && COMMAND_TIERS[opts.command.cmd] === 1) {
    return runInProcessTier1({
      orgId: opts.orgId,
      workspaceId: opts.workspaceId,
      command: opts.command,
      activeFile: opts.activeFile,
      activeSource: opts.activeSource,
      supabase: opts.supabase,
      onChunk: opts.onChunk,
      inputs: opts.inputs,
    }).then((r) => (opts.inputs?.length && r.exitCode === 0 ? { ...r, inputSha256: opts.inputs.find((i) => r.stdout.includes(`[input] ${i.path} `))?.sha256 } : r))
  }

  return dispatchWorkerCli({
    orgId: opts.orgId,
    workspaceId: opts.workspaceId,
    runId: opts.runId,
    command: opts.command,
    timeoutMs: opts.timeoutMs,
    onChunk: opts.onChunk,
    workerUrl: process.env.OSIRIS_CLI_WORKER_URL,
    workerToken: process.env.OSIRIS_CLI_WORKER_TOKEN,
    workspaceRoot: process.env.OSIRIS_WORKSPACE_ROOT ?? DEFAULT_WORKSPACE_ROOT,
    inputs: opts.inputs,
  })
}
