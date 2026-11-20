/**
 * OSIRIS Canonical Contract Registry & Fail-Closed Validator (TypeScript / Node 24)
 *
 * Uses strictly erasable TypeScript so Node 24 runs it directly in `node --test`
 * as well as Next.js 16 server routes.
 */
import { timingSafeEqual } from "node:crypto"
import agentTaskV1 from "../../contracts/agent_task_v1.json" with { type: "json" }
import executionV1 from "../../contracts/execution_v1.json" with { type: "json" }
import planV1 from "../../contracts/plan_v1.json" with { type: "json" }
import receiptV1 from "../../contracts/receipt_v1.json" with { type: "json" }

export type ContractName = "plan_v1.json" | "execution_v1.json" | "receipt_v1.json" | "agent_task_v1.json"

export interface FieldViolation {
  field: string
  issue: string
}

export interface FailClosedRefusal {
  error_code: "SCHEMA_VALIDATION_FAILED" | "BACKEND_REQUIRED" | "UNAUTHORIZED_COMMAND" | "UNAUTHORIZED"
  status: "REFUSED"
  message: string
  violating_fields: FieldViolation[]
  policy_blockers: string[]
}

const ISO_DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const CONTRACT_SCHEMAS: Record<ContractName, Record<string, unknown>> = {
  "plan_v1.json": planV1 as Record<string, unknown>,
  "execution_v1.json": executionV1 as Record<string, unknown>,
  "receipt_v1.json": receiptV1 as Record<string, unknown>,
  "agent_task_v1.json": agentTaskV1 as Record<string, unknown>,
}

export function loadContractSchema(name: ContractName): Record<string, unknown> {
  return CONTRACT_SCHEMAS[name]
}

export function extractAuthToken(headers: Headers | Record<string, string | undefined>): string | null {
  const get = (k: string): string => {
    if (headers instanceof Headers) return (headers.get(k) ?? "").trim()
    const match = Object.keys(headers).find((h) => h.toLowerCase() === k.toLowerCase())
    return match ? (headers[match] ?? "").trim() : ""
  }
  const primary = get("x-osiris-token")
  if (primary) return primary
  const session = get("x-session-token")
  if (session) return session
  const auth = get("authorization")
  if (auth.toLowerCase().startsWith("bearer ")) {
    const tok = auth.slice(7).trim()
    if (tok) return tok
  }
  return null
}

export function verifyAuthHeaders(
  headers: Headers | Record<string, string | undefined>,
  expectedToken: string,
): { ok: true } | { ok: false; refusal: FailClosedRefusal } {
  if (!expectedToken) {
    return {
      ok: false,
      refusal: {
        error_code: "UNAUTHORIZED",
        status: "REFUSED",
        message: "Server authentication token is unconfigured",
        violating_fields: [],
        policy_blockers: ["MISSING_CREDENTIAL_CONFIG"],
      },
    }
  }
  const provided = extractAuthToken(headers)
  if (!provided) {
    return {
      ok: false,
      refusal: {
        error_code: "UNAUTHORIZED",
        status: "REFUSED",
        message: "Missing X-OSIRIS-Token, X-Session-Token, or Authorization Bearer credential",
        violating_fields: [],
        policy_blockers: ["UNAUTHENTICATED_REQUEST"],
      },
    }
  }
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(expectedToken, "utf8")
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return {
      ok: false,
      refusal: {
        error_code: "UNAUTHORIZED",
        status: "REFUSED",
        message: "Invalid authentication token",
        violating_fields: [],
        policy_blockers: ["UNAUTHENTICATED_REQUEST"],
      },
    }
  }
  return { ok: true }
}

function matchesType(val: unknown, expected: string): boolean {
  if (expected === "object") return typeof val === "object" && val !== null && !Array.isArray(val)
  if (expected === "array") return Array.isArray(val)
  if (expected === "string") return typeof val === "string"
  if (expected === "boolean") return typeof val === "boolean"
  if (expected === "integer") return typeof val === "number" && Number.isInteger(val)
  if (expected === "number") return typeof val === "number" && Number.isFinite(val)
  return true
}

function validateNode(
  val: unknown,
  schema: Record<string, unknown>,
  path: string,
  violations: FieldViolation[],
): void {
  const expectedType = schema.type
  if (typeof expectedType === "string") {
    if (!matchesType(val, expectedType)) {
      violations.push({ field: path || "$", issue: `Expected type '${expectedType}'` })
      return
    }
  } else if (Array.isArray(expectedType)) {
    const allowed = expectedType.filter((t): t is string => typeof t === "string")
    if (!allowed.some((t) => matchesType(val, t))) {
      violations.push({ field: path || "$", issue: `Expected one of types ${JSON.stringify(allowed)}` })
      return
    }
  }
  if ("const" in schema && val !== schema.const) {
    violations.push({ field: path || "$", issue: `Must equal constant ${JSON.stringify(schema.const)}` })
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(val)) {
    violations.push({ field: path || "$", issue: `Value ${JSON.stringify(val)} not in allowed enum` })
  }
  if (schema.not && typeof schema.not === "object" && !Array.isArray(schema.not)) {
    const subViolations: FieldViolation[] = []
    validateNode(val, schema.not as Record<string, unknown>, path, subViolations)
    if (subViolations.length === 0) {
      violations.push({ field: path || "$", issue: "Payload matched prohibited 'not' schema" })
    }
  }

  if (typeof val === "string") {
    if (typeof schema.minLength === "number" && val.length < schema.minLength) {
      violations.push({ field: path || "$", issue: `String shorter than minLength ${schema.minLength}` })
    }
    if (typeof schema.maxLength === "number" && val.length > schema.maxLength) {
      violations.push({ field: path || "$", issue: `String exceeds maxLength ${schema.maxLength}` })
    }
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(val)) {
      violations.push({ field: path || "$", issue: `Does not match pattern ${schema.pattern}` })
    }
    if (schema.format === "date-time" && !ISO_DT_RE.test(val)) {
      violations.push({ field: path || "$", issue: "Invalid ISO-8601 date-time string" })
    }
  }

  if (typeof val === "number") {
    if (typeof schema.minimum === "number" && val < schema.minimum) {
      violations.push({ field: path || "$", issue: `Value ${val} below minimum ${schema.minimum}` })
    }
    if (typeof schema.exclusiveMinimum === "number" && val <= schema.exclusiveMinimum) {
      violations.push({ field: path || "$", issue: `Value ${val} must exceed ${schema.exclusiveMinimum}` })
    }
    if (typeof schema.maximum === "number" && val > schema.maximum) {
      violations.push({ field: path || "$", issue: `Value ${val} exceeds maximum ${schema.maximum}` })
    }
  }

  if (Array.isArray(val)) {
    if (typeof schema.minItems === "number" && val.length < schema.minItems) {
      violations.push({ field: path || "$", issue: `Array has fewer than ${schema.minItems} item(s)` })
    }
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
      const itemSchema = schema.items as Record<string, unknown>
      val.forEach((item, idx) => validateNode(item, itemSchema, `${path}[${idx}]`, violations))
    }
  }

  if (typeof val === "object" && val !== null && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>
    const required = (schema.required ?? []) as string[]
    for (const req of required) {
      if (!(req in rec)) {
        violations.push({
          field: path ? `${path}.${req}` : req,
          issue: `Missing required property '${req}'`,
        })
      }
    }
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(rec)) {
        if (!(k in props)) {
          violations.push({
            field: path ? `${path}.${k}` : k,
            issue: `Unexpected property '${k}'`,
          })
        }
      }
    }
    for (const [k, subSchema] of Object.entries(props)) {
      if (k in rec && subSchema && typeof subSchema === "object") {
        validateNode(rec[k], subSchema, path ? `${path}.${k}` : k, violations)
      }
    }
  }
}

export function schemaRefusal(contractName: ContractName, violatingFields: FieldViolation[]): FailClosedRefusal {
  return {
    error_code: "SCHEMA_VALIDATION_FAILED",
    status: "REFUSED",
    message: `Payload failed validation against canonical contract ${contractName}`,
    violating_fields: violatingFields,
    policy_blockers: ["UNVALIDATED_INTENT_STRUCTURE"],
  }
}

export function backendRequiredRefusal(routeLabel = "IDE API v1 backend route"): FailClosedRefusal {
  return {
    error_code: "BACKEND_REQUIRED",
    status: "REFUSED",
    message: `${routeLabel} is unconfigured for this operation`,
    violating_fields: [],
    policy_blockers: ["UNWIRED_SERVICE_ADAPTER"],
  }
}

export function unauthorizedCommandRefusal(): FailClosedRefusal {
  return {
    error_code: "UNAUTHORIZED_COMMAND",
    status: "REFUSED",
    message: "Arbitrary shell execution and unvalidated subprocesses are prohibited.",
    violating_fields: [],
    policy_blockers: ["PROHIBITED_SHELL_EXECUTION"],
  }
}

export function validateContract(
  contractName: ContractName,
  payload: unknown,
  options?: { requireExecutionModeOnPlan?: boolean },
): { ok: true } | { ok: false; refusal: FailClosedRefusal } {
  const schema = loadContractSchema(contractName)
  const violations: FieldViolation[] = []
  validateNode(payload, schema, "", violations)

  if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>
    if (contractName === "plan_v1.json" && options?.requireExecutionModeOnPlan && !("execution_mode" in rec)) {
      violations.push({ field: "execution_mode", issue: "Missing required property 'execution_mode'" })
    }
    if (
      contractName === "receipt_v1.json" &&
      ["SIMULATED", "PREVIEW", "SYNDROME_SIMULATED", "STATIC_RECORD"].includes(String(rec.evidence_class)) &&
      rec.hardware !== false
    ) {
      violations.push({
        field: "hardware",
        issue: "Non-hardware execution receipts must set hardware strictly to false",
      })
    }
    if (contractName === "agent_task_v1.json") {
      const reqByKind: Record<string, string[]> = {
        proposal: ["summary", "options"],
        review: ["risks", "issues", "recommendations"],
        refusal: ["status", "blockers", "required_remediations"],
        event: ["stream", "timestamp", "payload"],
      }
      for (const req of reqByKind[String(rec.type)] ?? []) {
        if (!(req in rec)) {
          violations.push({ field: req, issue: `Missing required property '${req}' for type='${String(rec.type)}'` })
        }
      }
      if (rec.type === "refusal" && rec.status !== "REFUSED") {
        violations.push({ field: "status", issue: "Refusal payload must set status='REFUSED'" })
      }
    }
  }

  if (violations.length > 0) {
    return { ok: false, refusal: schemaRefusal(contractName, violations) }
  }
  return { ok: true }
}
