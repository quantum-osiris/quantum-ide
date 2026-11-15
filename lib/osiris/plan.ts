/**
 * OSIRIS Plan Artifact v1: the one object that crosses the Planner -> Executor boundary.
 *
 * Contract:   osiris/contracts/plan_schema_v1.json
 * Reference:  osiris/planner.py (Planner, crsm_projector, Executor.enforce_gates)
 * Boundary:   osiris/docs/planner_executor_boundary.md, osiris/docs/executor_gates.md
 *
 * A plan built here validates against that schema and uses the same hashing and the same
 * projection as the Python planner, so an artifact from either side is read the same way.
 *
 * A planner proposes; it never confirms. `authority.confirmed` is always false here and the
 * constraints deny writes and network use. Only an operator's confirmation, checked by the
 * Executor, can change that.
 *
 * The projection values are heuristic plan-size estimates with the names the Python planner
 * gives them. They are not measurements of anything physical.
 *
 * This file has no local imports and uses only erasable TypeScript, so Node can run it
 * directly (`node --test`) as well as Next.js.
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

/** Executor gate limits, as in osiris/planner.py. */
export const GAMMA_MAX = 0.3
export const LAMBDA_DELTA_MIN = -0.05

export interface PlanStep {
  id: string
  type: StepType
  description?: string
  path?: string
  diff?: string
  command?: string
  cwd?: string
}

export interface CrsmProjection {
  projection_version: "1.0"
  axes: { chi_3_structural: number; chi_7_entropic: number; chi_11_sovereignty: number }
  invariants: { lambda_delta: number; phi_delta: number; gamma_estimate: number }
}

export interface PlanArtifact {
  plan_version: "1.0"
  meta: { plan_id: string; intent_id: string; created_at: string; planner_hash: string; confidence: number; intent: string }
  authority: { domain: string; execution_level: "read" | "modify" | "deploy"; confirmed: false }
  constraints: { write_allowed: false; network_allowed: false; quantum_domain: "read-only"; crsm_axes_touched: string[] }
  steps: PlanStep[]
  validation: { preconditions: string[]; postconditions: string[] }
  annotations: { intent_class: string; crsm_projection: CrsmProjection }
}

export interface WorkspaceSnapshot {
  total_files?: number
  avg_diff_lines?: number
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

// --- projection: identical to crsm_projector() in osiris/planner.py ---------------------------

/**
 * Python's `round(x, ndigits)` for floats: the exact decimal value of the double, ties to even.
 * Values of 1e9 and above are returned unchanged; everything the projector rounds is below 1.
 */
export function pyRound(x: number, ndigits: number): number {
  if (!Number.isFinite(x) || Math.abs(x) >= 1e9) return x
  const [whole, frac] = Math.abs(x).toFixed(100).split(".")
  const rest = frac.slice(ndigits)
  const half = "5" + "0".repeat(rest.length - 1)
  let n = Number(whole + frac.slice(0, ndigits))
  if (rest > half || (rest === half && n % 2 === 1)) n += 1
  const value = n / Math.pow(10, ndigits)
  return x < 0 && value !== 0 ? -value : value
}

export function crsmProjector(steps: readonly Pick<PlanStep, "type" | "diff" | "command">[], snapshot?: WorkspaceSnapshot): CrsmProjection {
  let modifiedFiles = 0
  let diffLines = 0
  for (const s of steps) {
    if (FILE_MUTATING.includes(s.type)) {
      modifiedFiles += 1
      diffLines += (s.diff ?? "").split("\n").length - 1
    }
  }
  const totalFiles = Math.max(1, snapshot?.total_files ?? 1000)
  const chi3 = Math.min(1.0, (modifiedFiles / totalFiles) * 4.0)
  const chi7 = Math.min(1.0, diffLines / Math.max(1, snapshot?.avg_diff_lines ?? 50))
  const chi11 = steps.some((s) => s.type === "run_command" && (s.command ?? "").includes("npm")) ? 1.0 : 0.0

  const lambdaDelta = -(chi7 * 0.01) - chi3 * 0.005
  const phiDelta = 0.0 + chi3 * 0.002
  const gammaEstimate = chi7 * 0.05 + chi3 * 0.01 + chi11 * 0.02

  return {
    projection_version: "1.0",
    axes: {
      chi_3_structural: pyRound(chi3, 4),
      chi_7_entropic: pyRound(chi7, 4),
      chi_11_sovereignty: pyRound(chi11, 4),
    },
    invariants: {
      lambda_delta: pyRound(lambdaDelta, 6),
      phi_delta: pyRound(phiDelta, 6),
      gamma_estimate: pyRound(gammaEstimate, 6),
    },
  }
}

export type GateResult = { ok: true } | { ok: false; reason: "gamma_exceeds" | "lambda_drop"; value: number; limit: number }

/** Executor.enforce_gates() of osiris/planner.py. */
export function enforceGates(projection: CrsmProjection): GateResult {
  const { gamma_estimate, lambda_delta } = projection.invariants
  if (gamma_estimate >= GAMMA_MAX) return { ok: false, reason: "gamma_exceeds", value: gamma_estimate, limit: GAMMA_MAX }
  if (lambda_delta < LAMBDA_DELTA_MIN) return { ok: false, reason: "lambda_drop", value: lambda_delta, limit: LAMBDA_DELTA_MIN }
  return { ok: true }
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
 * Keyword matching with the original route's classes and keywords: the class with the largest
 * share of its keywords in the prompt wins, and the reported confidence is that share plus 0.3,
 * capped at 0.95. (The original compared each class's share with the previous winner's boosted
 * confidence, so a later class with more hits could lose; shares are now compared with shares.)
 */
export function deduceIntent(prompt: string): { intent_class: string; confidence: number; steps: PlanStep[] } {
  const lower = prompt.toLowerCase()
  let best = { intent_class: "unknown", confidence: 0, steps: [] as IntentClass["steps"] }
  let bestShare = 0
  for (const [name, cls] of Object.entries(INTENT_CLASSES)) {
    const share = cls.keywords.filter((kw) => lower.includes(kw)).length / cls.keywords.length
    if (share > bestShare) {
      bestShare = share
      best = { intent_class: name, confidence: Math.min(0.95, share + 0.3), steps: cls.steps }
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
  const projection = crsmProjector(deduced.steps)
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
      crsm_axes_touched: Object.entries(projection.axes)
        .filter(([, value]) => value > 0)
        .map(([axis]) => axis),
    },
    steps: deduced.steps,
    validation: {
      preconditions: ["workspace_exists", "permissions_granted"],
      postconditions: ["typescript_compiles", "no_regressions"],
    },
    annotations: { intent_class: deduced.intent_class, crsm_projection: projection },
  }
}

export interface PlanLike {
  authority: { confirmed: boolean }
  constraints?: { write_allowed?: boolean }
  steps: PlanStep[]
}

/** Why the Executor would not run this artifact as it stands (executor_gates.md, gates 2, 3 and 5). */
export function executionBlockers(plan: PlanLike): string[] {
  const blockers: string[] = []
  if (!plan.authority.confirmed) blockers.push("authority.confirmed is false: an operator has not confirmed this plan")
  for (const s of plan.steps) {
    if (FILE_MUTATING.includes(s.type) && !plan.constraints?.write_allowed) blockers.push(`${s.id}: ${s.type} needs constraints.write_allowed`)
    if ((s.type === "edit_file" || s.type === "apply_patch") && !s.diff) blockers.push(`${s.id}: ${s.type} has no diff`)
    if (s.type === "run_command" && !s.command) blockers.push(`${s.id}: run_command has no command`)
  }
  return blockers
}

// --- schema validation ------------------------------------------------------------------------

const hasOwn = (value: unknown, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const ANNOTATIONS = ["$schema", "title", "description"]

function typeOf(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value
}

/**
 * Validates the JSON Schema draft-07 subset that plan_schema_v1.json uses: type, required,
 * properties, const, enum, items, minItems, minimum, maximum and format date-time.
 * A keyword outside that subset is reported as a violation, so a later schema change cannot be
 * silently ignored. Returns the violations; an empty list means the value is valid.
 */
export function validateAgainstSchema(value: unknown, schema: Record<string, unknown>, path = "$"): string[] {
  const errors: string[] = []
  for (const [keyword, rule] of Object.entries(schema)) {
    if (ANNOTATIONS.includes(keyword)) continue
    switch (keyword) {
      case "type": {
        if (typeof rule !== "string") {
          errors.push(`${path}: unsupported schema keyword "type" with a list of types`)
          break
        }
        const actual = typeOf(value)
        const ok = rule === actual || (rule === "integer" && actual === "number" && Number.isInteger(value))
        if (!ok) errors.push(`${path}: expected ${String(rule)}, found ${actual}`)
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
      case "items":
        if (Array.isArray(value)) {
          value.forEach((item, i) => errors.push(...validateAgainstSchema(item, rule as Record<string, unknown>, `${path}[${i}]`)))
        }
        break
      case "minItems":
        if (Array.isArray(value) && value.length < (rule as number)) errors.push(`${path}: needs at least ${String(rule)} item(s)`)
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
      default:
        errors.push(`${path}: unsupported schema keyword "${keyword}"`)
    }
  }
  return errors
}
