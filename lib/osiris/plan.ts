/**
 * OSIRIS Plan Artifact v1: the one object that crosses the Planner -> Executor boundary.
 *
 * Contract:   contracts/plan_v1.json (byte-identical to osiris/contracts/plan_schema_v1.json)
 * Reference:  osiris/planner.py (Planner, evaluate_plan_gates, Executor.enforce_gates)
 * Boundary:   osiris/docs/planner_executor_boundary.md, osiris/docs/executor_gates.md
 *
 * A plan built here validates against the unified schema and uses the same hashing and four
 * measurable change-size gates as the Python planner, so an artifact from either side is read
 * and gated identically.
 *
 * A planner proposes; it never confirms. `authority.confirmed` is always false here and the
 * constraints deny writes and network use. Only an operator's confirmation, checked by the
 * Executor, can change that.
 *
 * This file has no local imports, is plain ASCII only, and uses only erasable TypeScript so
 * Node can run it directly (`node --test`) as well as Next.js.
 */
import { createHash } from "node:crypto"

export const PLAN_VERSION = "1.0"
export const PLAN_SCHEMA_PATH = "osiris/contracts/plan_schema_v1.json"
/** The Executor's default domain lock (osiris/planner.py, OSIRIS_ACTIVE_DOMAIN). */
export const DEFAULT_DOMAIN = "dnalang.io"
export const MAX_INTENT_CHARS = 4000

export const STEP_TYPES = ["edit_file", "create_file", "delete_file", "run_command", "apply_patch", "verify"] as const
export type StepType = (typeof STEP_TYPES)[number]
const FILE_MUTATING: readonly StepType[] = ["edit_file", "create_file", "delete_file", "apply_patch"]

/** Repo-relative protected governance paths (REQ-SEC-6 / G-16). */
export const PROTECTED_GOVERNANCE_PATHS = [
  "osiris_cli/policy/exec_policy.json",
  "governance/allowed_signers",
  "cloudbuild.yaml",
  "GEMINI.md",
  "POLICY.md",
  ".osiris_compliance",
  "contracts",
  "osiris/contracts",
] as const

export const SHELL_META_TOKENS = new Set([";", "|", "||", "&&", ">", ">>", "<", "`"])

export const TIER_ORDER = {
  READ: 1,
  VERIFY: 2,
  MUTATE: 3,
  NETWORK: 4,
  PRIVILEGED_ADMIN: 5,
} as const

export type ExecutionTier = keyof typeof TIER_ORDER
export type PlanGateName =
  | "max_files_touched"
  | "max_lines_changed"
  | "protected_paths_matched"
  | "highest_tier_allowed"

export interface PlanGateThresholds {
  max_files_touched: number
  max_lines_changed: number
  protected_paths_matched: number
  highest_tier_allowed: ExecutionTier
}

export const DEFAULT_PLAN_GATE_THRESHOLDS: PlanGateThresholds = {
  max_files_touched: 10,
  max_lines_changed: 500,
  protected_paths_matched: 0,
  highest_tier_allowed: "MUTATE",
}

export interface PlanGateCheck {
  name: PlanGateName
  measured: number | ExecutionTier
  threshold: number | ExecutionTier
  passed: boolean
  reason: string
}

export interface PlanGateReport {
  passed: boolean
  checks: PlanGateCheck[]
}

export interface PlanStep {
  id: string
  type: StepType
  description?: string
  path?: string
  paths?: string[]
  lines_changed?: number
  diff?: string
  argv?: string[]
  cwd?: string
  target_engine?: "dnalang-core" | "qdecode" | "osiris-cli" | "organism_sim"
}

export interface PlanArtifact {
  plan_version: "1.0"
  meta: { plan_id: string; intent_id: string; created_at: string; planner_hash: string; confidence: number; intent: string }
  authority: { domain: string; execution_level: "read" | "modify" | "deploy"; confirmed: false }
  constraints: { write_allowed: false; network_allowed: false; quantum_domain: "read-only" }
  steps: PlanStep[]
  validation: { preconditions: string[]; postconditions: string[] }
  gates: PlanGateReport
  annotations: { intent_class: string }
}

// --- hashing: identical to compute_artifact_hash() in osiris/planner.py ------------------------

/** `json.dumps(text)` as Python writes it (ensure_ascii=True): DEL and non-ASCII become \uXXXX. */
export function pythonJsonString(text: string): string {
  return JSON.stringify(text).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
}

/** SHA-256 over Python's JSON encoding of the string: equals `compute_artifact_hash(text)`. */
export function artifactHash(text: string): string {
  return createHash("sha256").update(pythonJsonString(text), "utf8").digest("hex")
}

// --- measurable plan gates: identical to osiris/planner.py -------------------------------------

/** Refuse raw shell strings in schema inputs; validate tokenized argv. */
export function normalizeArgv(argvOrCmd: unknown): string[] {
  if (typeof argvOrCmd === "string") {
    throw new Error("Raw command strings are refused (REQ-PLAN-1); pass argv: string[].")
  }
  if (!Array.isArray(argvOrCmd)) {
    throw new Error("run_command step requires argv: string[].")
  }
  const argv = argvOrCmd.map((tok) => String(tok).trim()).filter((tok) => tok.length > 0)
  if (argv.length === 0) {
    throw new Error("run_command step requires non-empty argv.")
  }
  for (const tok of argv) {
    if (SHELL_META_TOKENS.has(tok) || tok.includes("$(") || tok.includes("`")) {
      throw new Error(`Shell operator or command substitution refused in argv token: ${JSON.stringify(tok)}`)
    }
  }
  return argv
}

const PRIVILEGED_PROGS = new Set(["sudo", "su", "chmod", "chown", "dd", "mkfs"])
const NETWORK_PROGS = new Set(["curl", "wget", "pip", "pnpm", "npm", "gh"])
const GIT_NETWORK_SUBCOMMANDS = new Set(["push", "fetch", "pull", "clone"])
const VERIFY_PROGS = new Set(["pytest", "node", "python", "python3"])

export type GateStepInput = PlanStep | Record<string, unknown>

export function classifyStepTier(step: GateStepInput): ExecutionTier {
  const rec = step as Record<string, unknown>
  if (rec.command !== undefined && rec.command !== null) {
    normalizeArgv(rec.command)
  }
  const kind = String(rec.type ?? rec.kind ?? rec.action ?? "read").toLowerCase()
  if (kind === "read" || kind === "read_file" || kind === "inspect" || kind === "search") {
    return "READ"
  }
  if (kind === "verify" || kind === "run_tests") {
    return "VERIFY"
  }
  if (kind === "run_command") {
    if (!("argv" in rec) || rec.argv === undefined) {
      return "MUTATE"
    }
    const argv = normalizeArgv(rec.argv)
    const prog = argv[0].replace(/\\/g, "/").split("/").pop() ?? argv[0]
    if (PRIVILEGED_PROGS.has(prog)) {
      return "PRIVILEGED_ADMIN"
    }
    if (NETWORK_PROGS.has(prog) || (prog === "git" && argv.length >= 2 && GIT_NETWORK_SUBCOMMANDS.has(argv[1]))) {
      return "NETWORK"
    }
    if (VERIFY_PROGS.has(prog) && argv.slice(1).some((arg) => arg.includes("test"))) {
      return "VERIFY"
    }
    return "MUTATE"
  }
  return "MUTATE"
}

export function normalizeRelPath(rawPath: string): string {
  let cleaned = rawPath.trim().replace(/\\/g, "/")
  while (cleaned.startsWith("./")) cleaned = cleaned.slice(2)
  cleaned = cleaned.replace(/^\/+/, "")
  const stack: string[] = []
  for (const part of cleaned.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop()
      else stack.push("..")
    } else {
      stack.push(part)
    }
  }
  return stack.length > 0 ? stack.join("/") : "."
}

export function isProtectedGovernancePath(rawPath: string): boolean {
  const rel = normalizeRelPath(rawPath)
  if (rel.startsWith("..")) return true
  for (const protectedPath of PROTECTED_GOVERNANCE_PATHS) {
    if (rel === protectedPath || rel.startsWith(`${protectedPath}/`)) return true
  }
  return false
}

export function evaluatePlanGates(
  steps: readonly GateStepInput[],
  thresholds: PlanGateThresholds = DEFAULT_PLAN_GATE_THRESHOLDS,
): PlanGateReport {
  const touchedFiles = new Set<string>()
  const protectedHits: string[] = []
  let totalLinesChanged = 0
  let highestTier: ExecutionTier = "READ"

  for (const step of steps) {
    const rec = step as Record<string, unknown>
    for (const key of ["path", "target_path", "file"] as const) {
      const val = rec[key]
      if (typeof val === "string" && val.trim()) {
        const norm = normalizeRelPath(val)
        touchedFiles.add(norm)
        if (isProtectedGovernancePath(norm)) protectedHits.push(norm)
      }
    }
    if (Array.isArray(rec.paths)) {
      for (const p of rec.paths) {
        if (typeof p === "string" && p.trim()) {
          const norm = normalizeRelPath(p)
          touchedFiles.add(norm)
          if (isProtectedGovernancePath(norm)) protectedHits.push(norm)
        }
      }
    }

    if (rec.lines_changed !== undefined && rec.lines_changed !== null) {
      totalLinesChanged += Number(rec.lines_changed) || 0
    } else if (typeof rec.diff === "string" && rec.diff.length > 0) {
      totalLinesChanged += rec.diff.split("\n").length - 1
    }

    const stepTier = classifyStepTier(rec)
    if (TIER_ORDER[stepTier] > TIER_ORDER[highestTier]) {
      highestTier = stepTier
    }
  }

  const maxAllowedRank = TIER_ORDER[thresholds.highest_tier_allowed]
  const highestRank = TIER_ORDER[highestTier]
  const uniqueProtected = [...new Set(protectedHits)].sort()

  const checks: PlanGateCheck[] = [
    {
      name: "max_files_touched",
      measured: touchedFiles.size,
      threshold: thresholds.max_files_touched,
      passed: touchedFiles.size <= thresholds.max_files_touched,
      reason:
        touchedFiles.size <= thresholds.max_files_touched
          ? `${touchedFiles.size} file(s) within cap ${thresholds.max_files_touched}`
          : `Touched ${touchedFiles.size} files (cap ${thresholds.max_files_touched})`,
    },
    {
      name: "max_lines_changed",
      measured: totalLinesChanged,
      threshold: thresholds.max_lines_changed,
      passed: totalLinesChanged <= thresholds.max_lines_changed,
      reason:
        totalLinesChanged <= thresholds.max_lines_changed
          ? `${totalLinesChanged} line(s) within cap ${thresholds.max_lines_changed}`
          : `Changed ${totalLinesChanged} lines (cap ${thresholds.max_lines_changed})`,
    },
    {
      name: "protected_paths_matched",
      measured: protectedHits.length,
      threshold: thresholds.protected_paths_matched,
      passed: protectedHits.length <= thresholds.protected_paths_matched,
      reason:
        protectedHits.length === 0
          ? "No protected governance paths targeted"
          : `Refused protected governance target(s): ${uniqueProtected.join(", ")}`,
    },
    {
      name: "highest_tier_allowed",
      measured: highestTier,
      threshold: thresholds.highest_tier_allowed,
      passed: highestRank <= maxAllowedRank,
      reason:
        highestRank <= maxAllowedRank
          ? `Highest tier ${highestTier} permitted under ${thresholds.highest_tier_allowed}`
          : `Highest tier ${highestTier} exceeds allowed ${thresholds.highest_tier_allowed}`,
    },
  ]

  return {
    passed: checks.every((c) => c.passed),
    checks,
  }
}

export type GateResult =
  | { ok: true; report: PlanGateReport }
  | { ok: false; reason: PlanGateName | "invalid_argv"; failed_gates: string[]; report: PlanGateReport | null; detail?: string }

/** Executor.enforce_gates() of osiris/planner.py. */
export function enforceGates(
  planOrSteps: { steps: readonly GateStepInput[] } | readonly GateStepInput[],
  thresholds: PlanGateThresholds = DEFAULT_PLAN_GATE_THRESHOLDS,
): GateResult {
  const steps: readonly GateStepInput[] = "steps" in planOrSteps ? planOrSteps.steps : planOrSteps
  let report: PlanGateReport
  try {
    report = evaluatePlanGates(steps, thresholds)
  } catch (err) {
    return {
      ok: false,
      reason: "invalid_argv",
      failed_gates: ["invalid_argv"],
      report: null,
      detail: err instanceof Error ? err.message : String(err),
    }
  }
  if (!report.passed) {
    const failed = report.checks.filter((c) => !c.passed).map((c) => c.name)
    return { ok: false, reason: failed[0], failed_gates: failed, report }
  }
  return { ok: true, report }
}

// --- intent -> plan ---------------------------------------------------------------------------

interface IntentClass {
  keywords: string[]
  steps: { type: StepType; description: string }[]
}

const INTENT_CLASSES: Record<string, IntentClass> = {
  create_component: {
    keywords: ["create", "new", "add", "build", "component"],
    steps: [
      { type: "create_file", description: "Create new component file" },
      { type: "verify", description: "Verify TypeScript compilation" },
    ],
  },
  edit_file: {
    keywords: ["edit", "modify", "change", "update", "fix"],
    steps: [
      { type: "edit_file", description: "Apply modifications" },
      { type: "verify", description: "Verify changes" },
    ],
  },
  delete_file: {
    keywords: ["delete", "remove", "clean"],
    steps: [{ type: "delete_file", description: "Remove specified file" }],
  },
  run_analysis: {
    keywords: ["analyze", "check", "test", "run", "execute"],
    steps: [
      { type: "run_command", description: "Execute analysis" },
      { type: "verify", description: "Verify results" },
    ],
  },
}

/**
 * Keyword matching across intent classes: the class with the largest share of its keywords in
 * the prompt wins, and the reported confidence is that share plus 0.3, capped at 0.9.
 */
export function deduceIntent(prompt: string): { intent_class: string; confidence: number; steps: PlanStep[] } {
  const lower = prompt.toLowerCase()
  let best = { intent_class: "unknown", confidence: 0, steps: [] as IntentClass["steps"] }
  let bestShare = 0
  for (const [name, cls] of Object.entries(INTENT_CLASSES)) {
    const share = cls.keywords.filter((kw) => lower.includes(kw)).length / cls.keywords.length
    if (share > bestShare) {
      bestShare = share
      best = { intent_class: name, confidence: Math.min(0.9, share + 0.3), steps: cls.steps }
    }
  }
  if (best.confidence < 0.3) {
    best = { intent_class: "general_query", confidence: 0.5, steps: [{ type: "verify", description: "Process general query" }] }
  }
  return { ...best, steps: best.steps.map((s, i) => ({ id: `S${i + 1}`, ...s })) }
}

/** A hostname such as `dnalang.io`: labels of letters, digits and hyphens, 253 characters at most. */
export function isValidDomain(domain: unknown): domain is string {
  return (
    typeof domain === "string" &&
    domain.length <= 253 &&
    /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(domain)
  )
}

export function buildPlan(input: { intent: string; domain?: string; now?: Date }): PlanArtifact {
  const { intent, domain = DEFAULT_DOMAIN, now = new Date() } = input
  const deduced = deduceIntent(intent)
  const hash = artifactHash(intent)
  const gates = evaluatePlanGates(deduced.steps as unknown as Record<string, unknown>[])
  const changesState = deduced.steps.some((s) => FILE_MUTATING.includes(s.type) || s.type === "run_command")

  return {
    plan_version: PLAN_VERSION,
    meta: {
      plan_id: `plan-${now.getTime()}`,
      intent_id: `intent-${hash.slice(0, 8)}`,
      created_at: now.toISOString(),
      planner_hash: hash,
      confidence: deduced.confidence,
      intent,
    },
    authority: {
      domain,
      execution_level: changesState ? "modify" : "read",
      confirmed: false,
    },
    constraints: {
      write_allowed: false,
      network_allowed: false,
      quantum_domain: "read-only",
    },
    steps: deduced.steps,
    validation: {
      preconditions: ["workspace_exists", "permissions_granted"],
      postconditions: ["typescript_compiles", "no_regressions"],
    },
    gates,
    annotations: { intent_class: deduced.intent_class },
  }
}

export interface PlanLike {
  authority: { confirmed: boolean }
  constraints?: { write_allowed?: boolean }
  gates?: PlanGateReport
  steps: PlanStep[]
}

/** Why the Executor would not run this artifact as it stands (executor_gates.md, gates 2, 3 and 5). */
export function executionBlockers(plan: PlanLike): string[] {
  const blockers: string[] = []
  if (!plan.authority.confirmed) blockers.push("authority.confirmed is false: an operator has not confirmed this plan")
  if (plan.gates && !plan.gates.passed) {
    for (const check of plan.gates.checks) {
      if (!check.passed) blockers.push(`gate ${check.name} failed: ${check.reason}`)
    }
  }
  for (const s of plan.steps) {
    if (FILE_MUTATING.includes(s.type) && !plan.constraints?.write_allowed) blockers.push(`${s.id}: ${s.type} needs constraints.write_allowed`)
    if ((s.type === "edit_file" || s.type === "apply_patch") && !s.diff) blockers.push(`${s.id}: ${s.type} has no diff`)
    if (s.type === "run_command" && (!Array.isArray(s.argv) || s.argv.length === 0)) blockers.push(`${s.id}: run_command has no argv`)
  }
  return blockers
}

// --- schema validation ------------------------------------------------------------------------

const hasOwn = (value: unknown, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const ANNOTATIONS = ["$schema", "$id", "title", "description"]

function typeOf(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value
}

function matchesSingleType(value: unknown, expected: string): boolean {
  const actual = typeOf(value)
  return expected === actual || (expected === "integer" && actual === "number" && Number.isInteger(value))
}

/**
 * Validates the JSON Schema draft-07 subset that plan_v1.json / plan_schema_v1.json uses:
 * type (string or string[]), required, properties, additionalProperties (boolean), const, enum,
 * items, minItems, minLength, maxLength, pattern, minimum, maximum, format date-time, and not.
 * A keyword outside that subset is reported as a violation, so a later schema change cannot be
 * silently ignored. Returns the violations; an empty list means the value is valid.
 */
export function validateAgainstSchema(value: unknown, schema: Record<string, unknown>, path = "$"): string[] {
  const errors: string[] = []
  for (const [keyword, rule] of Object.entries(schema)) {
    if (ANNOTATIONS.includes(keyword)) continue
    switch (keyword) {
      case "type": {
        const actual = typeOf(value)
        if (typeof rule === "string") {
          if (!matchesSingleType(value, rule)) errors.push(`${path}: expected ${rule}, found ${actual}`)
        } else if (Array.isArray(rule) && rule.length > 0 && rule.every((t) => typeof t === "string")) {
          if (!rule.some((t) => matchesSingleType(value, t as string))) {
            errors.push(`${path}: expected one of ${JSON.stringify(rule)}, found ${actual}`)
          }
        } else {
          errors.push(`${path}: unsupported schema keyword "type"`)
        }
        break
      }
      case "const":
        if (value !== rule) errors.push(`${path}: must equal ${JSON.stringify(rule)}`)
        break
      case "enum":
        if (!(rule as unknown[]).includes(value)) errors.push(`${path}: must be one of ${JSON.stringify(rule)}`)
        break
      case "required":
        if (typeOf(value) === "object") {
          for (const key of rule as string[]) {
            if (!hasOwn(value, key)) errors.push(`${path}: missing required property "${key}"`)
          }
        }
        break
      case "properties":
        if (typeOf(value) === "object") {
          for (const [key, sub] of Object.entries(rule as Record<string, Record<string, unknown>>)) {
            if (hasOwn(value, key)) errors.push(...validateAgainstSchema((value as Record<string, unknown>)[key], sub, `${path}.${key}`))
          }
        }
        break
      case "additionalProperties":
        if (typeof rule === "boolean") {
          if (rule === false && typeOf(value) === "object") {
            const props = (schema.properties ?? {}) as Record<string, unknown>
            const extras = Object.keys(value as Record<string, unknown>).filter((k) => !hasOwn(props, k))
            if (extras.length > 0) {
              errors.push(`${path}: unexpected properties ${extras.map((k) => JSON.stringify(k)).join(", ")}`)
            }
          }
        } else {
          errors.push(`${path}: unsupported schema keyword "additionalProperties"`)
        }
        break
      case "items":
        if (Array.isArray(value)) {
          value.forEach((item, i) => errors.push(...validateAgainstSchema(item, rule as Record<string, unknown>, `${path}[${i}]`)))
        }
        break
      case "minItems":
        if (Array.isArray(value) && value.length < (rule as number)) errors.push(`${path}: needs at least ${String(rule)} item(s)`)
        break
      case "minLength":
        if (typeof value === "string" && value.length < (rule as number)) errors.push(`${path}: string shorter than minLength ${String(rule)}`)
        break
      case "maxLength":
        if (typeof value === "string" && value.length > (rule as number)) errors.push(`${path}: string exceeds maxLength ${String(rule)}`)
        break
      case "pattern":
        if (typeof value === "string" && !new RegExp(rule as string).test(value)) errors.push(`${path}: does not match pattern ${String(rule)}`)
        break
      case "minimum":
        if (typeof value === "number" && value < (rule as number)) errors.push(`${path}: must be >= ${String(rule)}`)
        break
      case "maximum":
        if (typeof value === "number" && value > (rule as number)) errors.push(`${path}: must be <= ${String(rule)}`)
        break
      case "format":
        if (rule !== "date-time") errors.push(`${path}: unsupported format "${String(rule)}"`)
        else if (typeof value === "string" && !DATE_TIME.test(value)) errors.push(`${path}: not an RFC 3339 date-time`)
        break
      case "not":
        if (typeOf(rule) === "object") {
          if (validateAgainstSchema(value, rule as Record<string, unknown>, path).length === 0) {
            errors.push(`${path}: must not match prohibited schema`)
          }
        } else {
          errors.push(`${path}: unsupported schema keyword "not"`)
        }
        break
      default:
        errors.push(`${path}: unsupported schema keyword "${keyword}"`)
    }
  }
  return errors
}
