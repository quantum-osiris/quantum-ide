/**
 * @osiris/sdk — Lightweight Zero-Dependency TypeScript SDK (Sprint 5 / S5-06).
 *
 * Wraps Quantum Agent Lab's governed API endpoints (`/api/osiris/cli`, `/api/osiris/cli/queue`,
 * `/api/osiris/benchmarks`, `/api/osiris/council`, `/api/osiris/research-radar`,
 * `/api/osiris/sync`, `/api/osiris/zenodo/deposit`, `/api/verify/[id]`, and `/api/mcp`).
 *
 * Uses only erasable TypeScript + standard `fetch` so Node 24, browsers, and Next.js work seamlessly.
 */

export interface OsirisSdkOptions {
  baseUrl?: string
  token?: string
  orgId?: string
  workspaceId?: string
  fetchImpl?: typeof fetch
}

export class OsirisClient {
  private readonly baseUrl: string
  private readonly token?: string
  private readonly orgId?: string
  private readonly workspaceId?: string
  private readonly fetchImpl: typeof fetch

  constructor(opts: OsirisSdkOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? "https://www.quantumagentlab.com").replace(/\/$/, "")
    this.token = opts.token
    this.orgId = opts.orgId
    this.workspaceId = opts.workspaceId
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  private headers(): Record<string, string> {
    const out: Record<string, string> = { "Content-Type": "application/json" }
    if (this.token) out.Authorization = `Bearer ${this.token}`
    return out
  }

  private async request<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: this.headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    })
    const data = (await res.json().catch(() => null)) as T & { error?: string }
    if (!res.ok) {
      throw new Error(data?.error ?? `OSIRIS SDK HTTP ${res.status} on ${method} ${path}`)
    }
    return data
  }

  runBenchmark(params: {
    source: string
    title?: string
    shots?: number
    seed?: number
    backends?: string[]
    persist?: boolean
    orgId?: string
  }) {
    return this.request<Record<string, unknown>>("POST", "/api/osiris/benchmarks", {
      orgId: params.orgId ?? this.orgId,
      ...params,
    })
  }

  runCli(params: {
    command: Record<string, unknown>
    orgId?: string
    workspaceId?: string
    approvalToken?: string
  }) {
    return this.request<Record<string, unknown>>("POST", "/api/osiris/cli", {
      orgId: params.orgId ?? this.orgId,
      workspaceId: params.workspaceId ?? this.workspaceId,
      command: params.command,
      approvalToken: params.approvalToken,
    })
  }

  enqueueCliJob(params: {
    command: Record<string, unknown>
    pluginSlug?: string
    orgId?: string
    workspaceId?: string
    approvalToken?: string
  }) {
    return this.request<Record<string, unknown>>("POST", "/api/osiris/cli/queue", {
      orgId: params.orgId ?? this.orgId,
      workspaceId: params.workspaceId ?? this.workspaceId,
      command: params.command,
      pluginSlug: params.pluginSlug,
      approvalToken: params.approvalToken,
    })
  }

  searchResearchRadar(params: { query: string; orgId?: string; limit?: number }) {
    return this.request<Record<string, unknown>>("POST", "/api/osiris/research-radar", {
      orgId: params.orgId ?? this.orgId,
      query: params.query,
      limit: params.limit ?? 5,
    })
  }

  pullWorkspaceSync(params: { orgId?: string; workspaceId?: string; branch?: string } = {}) {
    const q = new URLSearchParams({
      orgId: params.orgId ?? this.orgId ?? "",
      workspaceId: params.workspaceId ?? this.workspaceId ?? "",
    })
    if (params.branch) q.set("branch", params.branch)
    return this.request<Record<string, unknown>>("GET", `/api/osiris/sync?${q.toString()}`)
  }

  pushWorkspaceSync(params: {
    files: Array<{ filePath: string; content: string; expectedSha256?: string }>
    gitBranch?: string
    orgId?: string
    workspaceId?: string
  }) {
    return this.request<Record<string, unknown>>("POST", "/api/osiris/sync", {
      orgId: params.orgId ?? this.orgId,
      workspaceId: params.workspaceId ?? this.workspaceId,
      gitBranch: params.gitBranch ?? "main",
      files: params.files,
    })
  }

  getPublicProof(dispositionId: string) {
    return this.request<Record<string, unknown>>("GET", `/api/verify/${encodeURIComponent(dispositionId)}`)
  }

  callMcp(method: string, params: Record<string, unknown> = {}, id: number | string = 1) {
    return this.request<Record<string, unknown>>("POST", "/api/mcp", {
      jsonrpc: "2.0",
      id,
      method,
      params,
    })
  }
}
