/**
 * Pure TypeScript client helpers for the standalone `osiris-cli` v1.0 sync,
 * benchmark, and independent cryptographic proof verification tool (Sprint 7 / S7-02).
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` and `scripts/osiris-sync-cli.mjs`
 * can import it directly without a build step.
 */
import { createHash } from "node:crypto"
import { computeProofRecordDigest, type PublicProofRecord } from "./public-proof.ts"

export interface SyncCliConfig {
  baseUrl: string
  token?: string
  orgId?: string
  workspaceId?: string
}

export interface LocalFilePayload {
  filePath: string
  content: string
  expectedSha256?: string
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

export function assertSafeRelativeSyncPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\.\//, "")
  if (
    !normalized ||
    normalized.length > 240 ||
    normalized.startsWith("/") ||
    normalized.startsWith("-") ||
    normalized.includes("..") ||
    !/^[A-Za-z0-9._/-]+$/.test(normalized)
  ) {
    throw new Error(`Unsafe workspace-relative path: ${rawPath}`)
  }
  return normalized
}

function buildHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  }
  if (token?.trim()) headers.Authorization = `Bearer ${token.trim()}`
  return headers
}

export async function pullSyncManifest(
  cfg: SyncCliConfig,
  branch?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean
  status: number
  blobs: Array<{ file_path: string; content_sha256: string; git_branch: string; updated_at: string }>
  error?: string
}> {
  if (!cfg.orgId || !cfg.workspaceId) {
    return { ok: false, status: 400, blobs: [], error: "orgId and workspaceId are required in CLI config" }
  }
  const params = new URLSearchParams({ orgId: cfg.orgId, workspaceId: cfg.workspaceId })
  if (branch) params.set("branch", branch)

  const res = await fetchImpl(`${cfg.baseUrl.replace(/\/$/, "")}/api/osiris/sync?${params.toString()}`, {
    method: "GET",
    headers: buildHeaders(cfg.token),
  })
  const data = (await res.json().catch(() => null)) as {
    blobs?: Array<{ file_path: string; content_sha256: string; git_branch: string; updated_at: string }>
    error?: string
  } | null

  if (!res.ok) {
    return { ok: false, status: res.status, blobs: [], error: data?.error ?? `HTTP ${res.status}` }
  }
  return { ok: true, status: res.status, blobs: Array.isArray(data?.blobs) ? data.blobs : [] }
}

export async function pushSyncFiles(
  cfg: SyncCliConfig,
  files: LocalFilePayload[],
  opts: { gitBranch?: string; commitSha?: string } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean
  status: number
  conflict: boolean
  syncedCount: number
  conflicts: Array<{ filePath: string; expectedSha256: string; currentSha256: string | null }>
  error?: string
}> {
  if (!cfg.orgId || !cfg.workspaceId) {
    return {
      ok: false,
      status: 400,
      conflict: false,
      syncedCount: 0,
      conflicts: [],
      error: "orgId and workspaceId are required in CLI config",
    }
  }

  const sanitizedFiles = files.map((f) => ({
    filePath: assertSafeRelativeSyncPath(f.filePath),
    content: f.content,
    contentSha256: sha256Text(f.content),
    ...(f.expectedSha256 ? { expectedSha256: f.expectedSha256 } : {}),
  }))

  const res = await fetchImpl(`${cfg.baseUrl.replace(/\/$/, "")}/api/osiris/sync`, {
    method: "POST",
    headers: buildHeaders(cfg.token),
    body: JSON.stringify({
      orgId: cfg.orgId,
      workspaceId: cfg.workspaceId,
      gitBranch: opts.gitBranch ?? "main",
      ...(opts.commitSha ? { commitSha: opts.commitSha } : {}),
      files: sanitizedFiles,
    }),
  })

  const data = (await res.json().catch(() => null)) as {
    syncedCount?: number
    conflicts?: Array<{ filePath: string; expectedSha256: string; currentSha256: string | null }>
    error?: string
  } | null

  if (res.status === 409) {
    return {
      ok: false,
      status: 409,
      conflict: true,
      syncedCount: 0,
      conflicts: Array.isArray(data?.conflicts) ? data.conflicts : [],
      error: data?.error ?? "Remote file changed since last pull (409 SYNC_CONFLICT)",
    }
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      conflict: false,
      syncedCount: 0,
      conflicts: [],
      error: data?.error ?? `HTTP ${res.status}`,
    }
  }

  return {
    ok: true,
    status: res.status,
    conflict: false,
    syncedCount: typeof data?.syncedCount === "number" ? data.syncedCount : sanitizedFiles.length,
    conflicts: [],
  }
}

export async function runRemoteBenchmark(
  cfg: Pick<SyncCliConfig, "baseUrl" | "token">,
  params: { source: string; backends: string[]; shots?: number; seed?: number; csv?: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; bodyText?: string; data?: Record<string, unknown>; error?: string }> {
  const suffix = params.csv ? "?format=csv" : ""
  const res = await fetchImpl(`${cfg.baseUrl.replace(/\/$/, "")}/api/osiris/benchmarks${suffix}`, {
    method: "POST",
    headers: buildHeaders(cfg.token),
    body: JSON.stringify({
      source: params.source,
      backends: params.backends,
      shots: params.shots ?? 1024,
      seed: params.seed ?? 42,
      format: params.csv ? "csv" : "json",
      persist: false,
    }),
  })

  if (params.csv) {
    const text = await res.text()
    return res.ok ? { ok: true, status: res.status, bodyText: text } : { ok: false, status: res.status, error: text }
  }

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || !data) {
    return { ok: false, status: res.status, error: String(data?.error ?? `HTTP ${res.status}`) }
  }
  return { ok: true, status: res.status, data }
}

/**
 * Fetches `/api/verify/[dispositionId]` and independently recomputes `computeProofRecordDigest`
 * locally to detect any payload tampering in transit or storage.
 */
export async function verifyPublicProofLocally(
  baseUrl: string,
  dispositionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean
  digestMatched: boolean
  computedDigest: string | null
  serverDigest: string | null
  proof: PublicProofRecord | null
  error?: string
}> {
  const res = await fetchImpl(
    `${baseUrl.replace(/\/$/, "")}/api/verify/${encodeURIComponent(dispositionId)}`,
    { method: "GET", headers: { Accept: "application/json" } },
  )

  const data = (await res.json().catch(() => null)) as {
    ok?: boolean
    proof?: PublicProofRecord
    proofDigest?: string
    error?: string
  } | null

  if (!res.ok || !data?.ok || !data.proof || typeof data.proofDigest !== "string") {
    return {
      ok: false,
      digestMatched: false,
      computedDigest: null,
      serverDigest: null,
      proof: null,
      error: data?.error ?? `Proof verification failed (HTTP ${res.status})`,
    }
  }

  const computedDigest = computeProofRecordDigest(data.proof)
  const digestMatched = computedDigest === data.proofDigest

  return {
    ok: digestMatched,
    digestMatched,
    computedDigest,
    serverDigest: data.proofDigest,
    proof: data.proof,
    ...(digestMatched ? {} : { error: "TAMPER DETECTED: recomputed proof digest does not match server proofDigest" }),
  }
}
