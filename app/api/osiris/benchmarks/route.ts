import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { limitedJson } from "@/lib/horus/limited-json"
import { identityBackend, neonActor, storageFailure } from "@/lib/neon/identity"
import { transact, type Principal } from "@/lib/neon/database"
import { readBenchmarkRuns, saveBenchmarkRun } from "@/lib/neon/execution"
import { workspaceClientForRequest } from "@/lib/osiris-hosted-workspace/session"
import {
  BenchmarkRequestSchema,
  benchmarkMatrixToCsv,
  runMultiBackendBenchmark,
} from "@/lib/osiris/benchmarks"
import { UUID_RE } from "@/lib/osiris/cli-contracts"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 65_536
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const BenchmarkRouteSchema = BenchmarkRequestSchema.extend({
  persist: z.boolean().default(false),
  format: z.enum(["json", "csv"]).default("json"),
})

export async function GET(request: NextRequest) {
  if (identityBackend() === "neon") {
    const params = new URL(request.url).searchParams
    const orgId = params.get("orgId") ?? ""
    if (params.getAll("orgId").length !== 1 || !UUID_RE.test(orgId)) {
      return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
    }
    if (process.env.FF_NEON_WRITE !== "1") return jsonNoStore({ error: "NEON_BENCHMARKS_DISABLED" }, 503)
    try {
      const { actor } = await neonActor(request, orgId)
      const runs = await transact(actor, tx => readBenchmarkRuns(tx, orgId))
      return jsonNoStore({ ok: true, runs })
    } catch (error) { return storageFailure(error) }
  }

  const clientCtx = await workspaceClientForRequest(request, { writable: false })
  if (!clientCtx) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }
  const { supabase, bearerToken } = clientCtx

  const {
    data: { user },
    error: authError,
  } = bearerToken ? await supabase.auth.getUser(bearerToken) : await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const { data: runs, error } = await supabase
    .from("benchmark_runs")
    .select("id, title, source_sha256, shots, backends, results, evidence_class, created_at")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(30)

  if (error) {
    return jsonNoStore({ error: "Failed to fetch benchmark history", detail: error.message }, 500)
  }

  return jsonNoStore({ ok: true, runs: runs ?? [] })
}

export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await limitedJson(request, MAX_BODY_BYTES)
  } catch (error) {
    if (error instanceof RangeError) return jsonNoStore({ error: "Payload too large" }, 413)
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = BenchmarkRouteSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid benchmark request", details: parsed.error.flatten() }, 400)
  }

  const url = new URL(request.url)
  const format = url.searchParams.get("format") === "csv" ? "csv" : parsed.data.format

  // Anonymous runs remain local, with no persistence or external job dispatch.
  let actor: Principal | undefined
  if (parsed.data.persist && identityBackend() === "neon") {
    if (!parsed.data.orgId) return jsonNoStore({ error: "orgId is required when persist=true" }, 400)
    if (process.env.FF_NEON_WRITE !== "1") return jsonNoStore({ error: "NEON_BENCHMARKS_DISABLED" }, 503)
    try {
      actor = (await neonActor(request, parsed.data.orgId, true)).actor
    } catch (error) { return storageFailure(error) }
  }

  const bench = runMultiBackendBenchmark(parsed.data)
  if (!bench.ok) {
    return jsonNoStore({ ok: false, error: bench.error ?? "Benchmark compilation failed" }, 422)
  }

  let savedRunId: string | null = null
  if (actor) {
    try {
      savedRunId = await transact(actor, tx => saveBenchmarkRun(tx, parsed.data, bench))
    } catch (error) { return storageFailure(error) }
  } else if (parsed.data.persist) {
    const clientCtx = await workspaceClientForRequest(request, { writable: false })
    if (!clientCtx) {
      return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
    }
    const { supabase, bearerToken } = clientCtx

    const {
      data: { user },
      error: authError,
    } = bearerToken ? await supabase.auth.getUser(bearerToken) : await supabase.auth.getUser()
    if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

    if (!parsed.data.orgId) {
      return jsonNoStore({ error: "orgId is required when persist=true" }, 400)
    }

    const hasStaticEstimates = bench.results.some((r) => r.evidenceClass === "STATIC_ESTIMATE")
    const { data: saved, error: saveError } = await supabase
      .from("benchmark_runs")
      .insert({
        org_id: parsed.data.orgId,
        workspace_id: parsed.data.workspaceId ?? null,
        project_id: parsed.data.projectId ?? null,
        title: parsed.data.title,
        source_sha256: bench.sourceSha256,
        shots: parsed.data.shots,
        backends: parsed.data.backends,
        results: bench.results,
        evidence_class: hasStaticEstimates ? "MIXED_ESTIMATE" : "SIMULATED",
        created_by: user.id,
      })
      .select("id")
      .single()

    if (saveError) {
      return jsonNoStore({ error: "Failed to persist benchmark run", detail: saveError.message }, 403)
    }
    savedRunId = saved?.id ?? null
  }

  if (format === "csv") {
    const csv = benchmarkMatrixToCsv(bench.results)
    return new NextResponse(csv, {
      status: 200,
      headers: {
        ...NO_STORE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="benchmark-${bench.sourceSha256.slice(0, 12)}.csv"`,
      },
    })
  }

  return jsonNoStore({
    ok: true,
    savedRunId,
    title: parsed.data.title,
    shots: parsed.data.shots,
    seed: parsed.data.seed,
    sourceSha256: bench.sourceSha256,
    qasmSha256: bench.qasmSha256,
    numQubits: bench.numQubits,
    results: bench.results,
  })
}
