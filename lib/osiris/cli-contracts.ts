/**
 * Typed Zod contracts, governance tiers, tokenized argv builder, and strict
 * tenant workspace path jail for the OSIRIS governed CLI runner (Sprint 1 / S1-02).
 *
 * Uses only erasable TypeScript so `node --test` and Next.js can import it directly.
 */
import path from "node:path"
import { z } from "zod"

export const GovernanceTier = z.union([z.literal(1), z.literal(2), z.literal(3)])
export type GovernanceTier = z.infer<typeof GovernanceTier>

export const ACTIVE_QPU_BACKENDS = [
  "ibm_fez",
  "ibm_marrakesh",
  "ibm_torino",
  "ionq_aria",
  "braket_sv1",
] as const

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Rejects path traversal, absolute paths, empty segments, hidden traversal, and shell metacharacters. */
export const SafePath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9._/-]+$/, "Path contains disallowed characters")
  .refine((p) => !p.startsWith("/") && !p.endsWith("/"), "Path must be relative")
  .refine(
    (p) => !p.split("/").some((seg) => seg === "" || seg === "." || seg === ".."),
    "Path traversal segments are forbidden",
  )

export const OsirisCliCommandSchema = z.discriminatedUnion("cmd", [
  // Tier 1: Auto-approved read-only / compile / simulation commands
  z.object({
    cmd: z.literal("compile"),
    file: SafePath,
    target: z.enum(["openqasm3", "qiskit", "ir"]).default("openqasm3"),
  }),
  z.object({
    cmd: z.literal("sim"),
    file: SafePath,
    shots: z.number().int().min(1).max(100_000).default(1024),
    noiseModel: z.enum(["ideal", "depolarizing", "heron_r2", "qccd"]).default("ideal"),
    seed: z.number().int().min(0).max(2_147_483_647).optional(),
  }),
  z.object({
    cmd: z.literal("qec-decode"),
    syndromeFile: SafePath,
    decoder: z.enum(["pymatching", "mwpm", "tesseract"]).default("pymatching"),
  }),
  z.object({
    cmd: z.literal("inspect"),
    file: SafePath,
  }),
  z.object({
    cmd: z.literal("test"),
    suite: SafePath.optional(),
  }),

  // Tier 2: Workspace mutation — requires explicit human approval
  z.object({
    cmd: z.literal("init"),
    template: z.enum(["bell", "ghz", "qft", "steane-qec", "vqe"]),
    name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  }),
  z.object({
    cmd: z.literal("plan"),
    intent: z.string().min(4).max(2000),
  }),
  z.object({
    cmd: z.literal("verify"),
    file: SafePath,
    claimId: z.string().regex(/^[A-Z0-9_-]{2,40}$/).optional(),
  }),

  // Tier 3: Hardware submission & multi-agent council — human approval + operator role
  z.object({
    cmd: z.literal("submit"),
    file: SafePath,
    backend: z.enum(ACTIVE_QPU_BACKENDS),
    shots: z.number().int().min(1).max(20_000).default(1024),
    dryRun: z.boolean().default(true),
  }),
  z.object({
    cmd: z.literal("agent-council"),
    objective: z.string().min(8).max(4000),
    allowCloud: z.boolean().default(false),
  }),
])

export type OsirisCliCommand = z.infer<typeof OsirisCliCommandSchema>

export const COMMAND_TIERS: Record<OsirisCliCommand["cmd"], GovernanceTier> = {
  compile: 1,
  sim: 1,
  "qec-decode": 1,
  inspect: 1,
  test: 1,
  init: 2,
  plan: 2,
  verify: 2,
  submit: 3,
  "agent-council": 3,
}

export const CliRequestSchema = z.object({
  runId: z.string().uuid().optional(),
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  /** SHA-256 of the saved source the browser believes it is running; required with projectId for file commands. */
  expectedInputSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  taskId: z.string().uuid().optional(),
  command: OsirisCliCommandSchema,
  approvedByHuman: z.boolean().default(false),
  approvalToken: z.string().min(16).max(2048).optional(),
})

export type CliRequest = z.infer<typeof CliRequestSchema>

export interface CliStreamChunk {
  stream: "stdout" | "stderr"
  text: string
  seq: number
}

export interface CliRunResult {
  ok: boolean
  exitCode: number
  stdout: string
  stderr: string
  durationMs: number
  artifactSha256: string
  truncated: boolean
  timedOut: boolean
  errorCode?:
    | "BACKEND_REQUIRED"
    | "WORKER_ERROR"
    | "WORKER_AUTH"
    | "WORKER_PROTOCOL"
    | "WORKER_STATUS_UNKNOWN"
    | "TIMEOUT"
    | "INVALID_WORKSPACE"
    | "INPUT_REQUIRED"
    | "UNSUPPORTED_CAPABILITY"
    | "SANDBOX_UNAVAILABLE"
  error?: string
  /** SHA-256 of the exact source bytes delivered to the worker for this run (input identity, not output). */
  inputSha256?: string
  /**
   * Set by the worker when its answer is about the run id rather than a fresh execution:
   *   replayed     the same request already finished; these are its recorded frames, nothing re-ran
   *   in_progress  the same request is still running; nothing new was started
   *   conflict     the run id was used for a different request; nothing ran
   *   interrupted  an earlier attempt was cut off by a worker restart; outcome unknown, never re-run
   */
  workerStatus?: "replayed" | "in_progress" | "conflict" | "interrupted"
}

/** One immutable input file, frozen when the run is submitted. The worker recomputes sha256 before use. */
export interface WorkerInput {
  path: string
  sha256: string
  content: string
}

/** Commands whose argv names a source file the worker must receive. */
export const FILE_INPUT_COMMANDS = new Set<OsirisCliCommand["cmd"]>(["compile", "sim", "inspect"])

/** Build a strictly tokenized argv vector (never a shell string). */
export function buildCliArgv(command: OsirisCliCommand): string[] {
  switch (command.cmd) {
    case "compile":
      return ["compile", command.file, "--target", command.target]
    case "sim":
      return [
        "sim",
        command.file,
        "--shots",
        String(command.shots),
        "--noise",
        command.noiseModel,
        ...(command.seed !== undefined ? ["--seed", String(command.seed)] : []),
      ]
    case "qec-decode":
      return ["qec-decode", command.syndromeFile, "--decoder", command.decoder]
    case "inspect":
      return ["inspect", command.file]
    case "test":
      return command.suite ? ["test", command.suite] : ["test"]
    case "init":
      return ["init", "--template", command.template, "--name", command.name]
    case "plan":
      return ["plan", "--intent", command.intent]
    case "verify":
      return ["verify", command.file, ...(command.claimId ? ["--claim", command.claimId] : [])]
    case "submit":
      return [
        "submit",
        command.file,
        "--backend",
        command.backend,
        "--shots",
        String(command.shots),
        ...(command.dryRun ? ["--dry-run"] : []),
      ]
    case "agent-council":
      return [
        "agent",
        "council",
        "--objective",
        command.objective,
        ...(command.allowCloud ? ["--allow-cloud"] : ["--local-only"]),
      ]
  }
}

export function commandShots(command: OsirisCliCommand): number {
  if (command.cmd === "sim") return command.shots
  if (command.cmd === "submit") return command.dryRun ? 0 : command.shots
  return 0
}

export function isHardwareCommand(command: OsirisCliCommand): boolean {
  return command.cmd === "submit" && !command.dryRun
}

export function cliStreamChannel(orgId: string, runId: string): string {
  return `cli-stream:${orgId}:${runId}`
}

/**
 * Resolve and verify the tenant workspace directory sits strictly inside `rootDir`.
 * Rejects non-UUID org/workspace IDs and enforces a `path.sep` boundary check.
 */
export function assertSafeTenantWorkspacePath(rootDir: string, orgId: string, workspaceId: string): string {
  if (!UUID_RE.test(orgId) || !UUID_RE.test(workspaceId)) {
    throw new Error("Invalid tenant workspace identifier")
  }
  const normalizedRoot = path.resolve(rootDir)
  const tenantDir = path.resolve(normalizedRoot, orgId, workspaceId)
  if (!tenantDir.startsWith(normalizedRoot + path.sep)) {
    throw new Error("Workspace path escape detected")
  }
  return tenantDir
}
