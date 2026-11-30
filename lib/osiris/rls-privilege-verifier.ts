/**
 * Deterministic Supabase PostgreSQL Function Privilege, SECURITY DEFINER, and RLS Policy Simulator.
 *
 * Parses SQL migrations in chronological order (modeling Supabase's default `public` schema
 * function grant to `anon`, `authenticated`, `service_role`) and evaluates:
 * 1. Effective EXECUTE privileges per function signature for `PUBLIC`, `anon`, `authenticated`, `service_role`.
 * 2. `SECURITY DEFINER` and `SET search_path = ''` compliance.
 * 3. Dependent RLS policy safety for `anon` vs `authenticated` callers.
 * 4. Cross-tenant isolation for authenticated users across organizations.
 */

export type PostgresRole = "public" | "anon" | "authenticated" | "service_role"

export interface FunctionAclRecord {
  signature: string
  securityDefiner: boolean
  emptySearchPath: boolean
  checksAuthUid: boolean
  executableBy: Set<PostgresRole>
}

export interface RlsPolicyRecord {
  policyName: string
  tableName: string
  operation: string
  roles: PostgresRole[]
  expression: string
  referencesFunctions: string[]
}

export interface MigrationAuditSummary {
  functions: Map<string, FunctionAclRecord>
  policies: RlsPolicyRecord[]
  defaultAnonFunctionExecute: boolean
}

const TRACKED_RPC_SIGNATURES = [
  "public.is_org_member(uuid)",
  "public.has_org_role(uuid, text[])",
  "public.consume_org_quota(uuid, integer, integer, integer)",
  "public.match_workspace_embeddings(uuid, extensions.vector, integer, double precision)",
  "public.increment_marketplace_fork(uuid)",
  "public.claim_next_cli_job(text, integer)",
  "public.handle_new_organization()",
] as const

function normalizeSignature(rawSig: string): string {
  const s = rawSig.trim().toLowerCase().replace(/\s+/g, " ")
  if (s.startsWith("public.is_org_member(")) return "public.is_org_member(uuid)"
  if (s.startsWith("public.has_org_role(")) return "public.has_org_role(uuid, text[])"
  if (s.startsWith("public.consume_org_quota(")) return "public.consume_org_quota(uuid, integer, integer, integer)"
  if (s.startsWith("public.match_workspace_embeddings(")) {
    return "public.match_workspace_embeddings(uuid, extensions.vector, integer, double precision)"
  }
  if (s.startsWith("public.increment_marketplace_fork(")) return "public.increment_marketplace_fork(uuid)"
  if (s.startsWith("public.claim_next_cli_job(")) return "public.claim_next_cli_job(text, integer)"
  if (s.startsWith("public.handle_new_organization(")) return "public.handle_new_organization()"
  return s
}

/**
 * Replay an ordered array of SQL migration texts against a model of Supabase PostgreSQL 17's
 * `public` schema default privileges.
 */
export function analyzeMigrations(sqlContents: ReadonlyArray<{ filename: string; sql: string }>): MigrationAuditSummary {
  // Supabase default in `public` schema: functions start executable by public, anon, authenticated, service_role
  let defaultAnonFunctionExecute = true
  const functions = new Map<string, FunctionAclRecord>()
  const policies: RlsPolicyRecord[] = []

  for (const { sql } of sqlContents) {
    // 1. Check for ALTER DEFAULT PRIVILEGES
    if (/alter\s+default\s+privileges\s+in\s+schema\s+public\s+revoke\s+execute\s+on\s+functions\s+from\s+public\s*,\s*anon/i.test(sql)) {
      defaultAnonFunctionExecute = false
    }

    // 2. Parse CREATE OR REPLACE FUNCTION blocks
    const fnRegex =
      /create\s+or\s+replace\s+function\s+(public\.[a-z0-9_]+\s*\([\s\S]*?\))\s+returns[\s\S]*?\$\$([\s\S]*?)\$\$\s*;/gi
    for (const match of sql.matchAll(fnRegex)) {
      const fullBlock = match[0]
      const rawSig = match[1]
      const body = match[2]
      const sig = normalizeSignature(rawSig)
      if (!TRACKED_RPC_SIGNATURES.includes(sig as (typeof TRACKED_RPC_SIGNATURES)[number])) continue

      const initialRoles: PostgresRole[] = defaultAnonFunctionExecute
        ? ["public", "anon", "authenticated", "service_role"]
        : ["authenticated", "service_role"]

      functions.set(sig, {
        signature: sig,
        securityDefiner: /security\s+definer/i.test(fullBlock),
        emptySearchPath: /set\s+search_path\s*=\s*''/i.test(fullBlock),
        checksAuthUid: /auth\.uid\(\)/i.test(body),
        executableBy: new Set(initialRoles),
      })
    }

    // 3. Parse REVOKE ... ON FUNCTION statements
    const revokeRegex =
      /revoke\s+(?:all|execute)\s+on\s+function\s+(public\.[a-z0-9_]+\s*\([^)]*\))\s+from\s+([^;]+);/gi
    for (const match of sql.matchAll(revokeRegex)) {
      const sig = normalizeSignature(match[1])
      const rec = functions.get(sig)
      if (!rec) continue
      const roles = match[2]
        .toLowerCase()
        .split(",")
        .map((r) => r.trim()) as PostgresRole[]
      for (const r of roles) {
        rec.executableBy.delete(r)
      }
    }

    // 4. Parse GRANT EXECUTE ON FUNCTION statements
    const grantRegex =
      /grant\s+execute\s+on\s+function\s+(public\.[a-z0-9_]+\s*\([^)]*\))\s+to\s+([^;]+);/gi
    for (const match of sql.matchAll(grantRegex)) {
      const sig = normalizeSignature(match[1])
      const rec = functions.get(sig)
      if (!rec) continue
      const roles = match[2]
        .toLowerCase()
        .split(",")
        .map((r) => r.trim()) as PostgresRole[]
      for (const r of roles) {
        rec.executableBy.add(r)
      }
    }

    // 5. Parse CREATE POLICY statements
    const policyRegex =
      /create\s+policy\s+([a-z0-9_]+)\s+on\s+(public\.[a-z0-9_]+)\s+for\s+([a-z]+)\s+to\s+([a-z0-9_,\s]+)\s+((?:using|with\s+check)[\s\S]*?);/gi
    for (const match of sql.matchAll(policyRegex)) {
      const policyName = match[1]
      const tableName = match[2]
      const operation = match[3].toLowerCase()
      const roles = match[4]
        .toLowerCase()
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean) as PostgresRole[]
      const expression = match[5]
      const refs: string[] = []
      if (/public\.is_org_member\b/i.test(expression)) refs.push("public.is_org_member(uuid)")
      if (/public\.has_org_role\b/i.test(expression)) refs.push("public.has_org_role(uuid, text[])")
      if (/public\.consume_org_quota\b/i.test(expression)) {
        refs.push("public.consume_org_quota(uuid, integer, integer, integer)")
      }
      policies.push({
        policyName,
        tableName,
        operation,
        roles,
        expression,
        referencesFunctions: refs,
      })
    }
  }

  return {
    functions,
    policies,
    defaultAnonFunctionExecute,
  }
}

export interface SimulatedRpcContext {
  role: PostgresRole
  authUid: string | null
  orgMemberships: Array<{ orgId: string; userId: string; role: "owner" | "admin" | "operator" | "member" }>
  orgQuotas: Record<string, { shotQuota: number; tokenQuota: number; shotsUsed: number; tokensUsed: number }>
}

export function simulateRpcCall(
  audit: MigrationAuditSummary,
  ctx: SimulatedRpcContext,
  call:
    | { fn: "public.is_org_member(uuid)"; targetOrgId: string }
    | { fn: "public.has_org_role(uuid, text[])"; targetOrgId: string; allowedRoles: string[] }
    | {
        fn: "public.consume_org_quota(uuid, integer, integer, integer)"
        targetOrgId: string
        addShots: number
        addCpuMs: number
        addTokens: number
      },
): { ok: boolean; errorCode: string | null; result: unknown } {
  const fnRec = audit.functions.get(call.fn)
  if (!fnRec) {
    return { ok: false, errorCode: "42883_UNDEFINED_FUNCTION", result: null }
  }
  if (!fnRec.executableBy.has(ctx.role) && !fnRec.executableBy.has("public")) {
    return {
      ok: false,
      errorCode: "42501_PERMISSION_DENIED",
      result: null,
    }
  }

  if (call.fn === "public.is_org_member(uuid)") {
    if (!ctx.authUid) return { ok: true, errorCode: null, result: false }
    const isMember = ctx.orgMemberships.some(
      (m) => m.orgId === call.targetOrgId && m.userId === ctx.authUid,
    )
    return { ok: true, errorCode: null, result: isMember }
  }

  if (call.fn === "public.has_org_role(uuid, text[])") {
    if (!ctx.authUid) return { ok: true, errorCode: null, result: false }
    const hasRole = ctx.orgMemberships.some(
      (m) =>
        m.orgId === call.targetOrgId &&
        m.userId === ctx.authUid &&
        call.allowedRoles.includes(m.role),
    )
    return { ok: true, errorCode: null, result: hasRole }
  }

  // consume_org_quota
  const isMember =
    Boolean(ctx.authUid) &&
    ctx.orgMemberships.some((m) => m.orgId === call.targetOrgId && m.userId === ctx.authUid)
  if (!ctx.authUid || !isMember) {
    return { ok: false, errorCode: "P0001_ORGANIZATION_ACCESS_DENIED", result: null }
  }
  if (call.addShots < 0 || call.addCpuMs < 0 || call.addTokens < 0) {
    return { ok: false, errorCode: "P0001_NEGATIVE_QUOTA_DELTA", result: null }
  }
  const q = ctx.orgQuotas[call.targetOrgId]
  if (!q) {
    return { ok: false, errorCode: "P0001_ORGANIZATION_NOT_FOUND", result: null }
  }
  if (q.shotsUsed + call.addShots > q.shotQuota || q.tokensUsed + call.addTokens > q.tokenQuota) {
    return {
      ok: true,
      errorCode: null,
      result: { allowed: false, shots_used: q.shotsUsed, tokens_used: q.tokensUsed },
    }
  }
  q.shotsUsed += call.addShots
  q.tokensUsed += call.addTokens
  return {
    ok: true,
    errorCode: null,
    result: { allowed: true, shots_used: q.shotsUsed, tokens_used: q.tokensUsed },
  }
}
