"use client"

import { useEffect, useState } from "react"
import { useNativeNeon } from "@/components/neon-mode"
import { isUuid } from "@/lib/osiris-hosted-workspace/forms"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"

export interface CliRunRecord {
  id: string
  org_id: string
  workspace_id: string
  project_id: string | null
  task_id: string | null
  command: string
  args: string[]
  governance_tier: 1 | 2 | 3
  exit_code: number | null
  stdout_excerpt: string
  stderr_excerpt: string
  artifact_sha256: string | null
  evidence_class: "SIMULATED" | "HARDWARE_SUBMITTED" | "REFUSED"
  hardware: boolean
  shots_used: number
  duration_ms: number | null
  created_at: string
}

export interface LiveChunk {
  stream: "stdout" | "stderr"
  text: string
  seq: number
}

export interface LiveRunCompletion {
  exitCode: number
  durationMs: number
  artifactSha256: string
  evidenceClass?: string
  hardware?: boolean
}

export type StreamConnectionStatus =
  | "idle"
  | "unconfigured"
  | "connecting"
  | "live"
  | "complete"
  | "error"

// Serialize polls and cancel the in-flight request on tab hide or scope
// change. A terminal result stops the poll, including after tab restoration.
function pollWhileVisible(
  interval: number,
  poll: (signal: AbortSignal) => Promise<boolean>,
  failed: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: AbortController | undefined
  let done = false
  async function tick() {
    if (document.hidden || done) return
    const controller = new AbortController()
    pending = controller
    try {
      const terminal = await poll(controller.signal)
      if (!controller.signal.aborted) done = terminal
    } catch {
      if (!controller.signal.aborted) failed()
    }
    if (!controller.signal.aborted && !done) timer = setTimeout(tick, interval)
  }
  function pause() {
    clearTimeout(timer)
    pending?.abort()
  }
  function resume() {
    pause()
    if (!document.hidden && !done) timer = setTimeout(tick, 0)
  }
  document.addEventListener("visibilitychange", resume)
  resume()
  return () => {
    document.removeEventListener("visibilitychange", resume)
    pause()
  }
}

export function useRealtimeCliRuns(
  orgId: string | null,
  onNewRun: (run: CliRunRecord) => void,
) {
  const native = useNativeNeon()
  useEffect(() => {
    if (!orgId) return
    if (native) {
      if (!isUuid(orgId.toLowerCase())) return
      const org = orgId.toLowerCase()
      let seen = new Set<string>()
      return pollWhileVisible(15000, async signal => {
        const query = new URLSearchParams({ orgId: org, limit: "25" })
        const response = await fetch(`/api/osiris/cli?${query}`, { signal, cache: "no-store" })
        if (!response.ok) return response.status === 401 || response.status === 403
        const { runs } = await response.json() as { runs: CliRunRecord[] }
        if (signal.aborted || !Array.isArray(runs)) return false
        const filtered = runs.filter(run => run.org_id === org && isUuid(run.id))
        for (const run of filtered.reverse()) if (!seen.has(run.id)) onNewRun(run)
        seen = new Set(filtered.map(run => run.id))
        return false
      }, () => {}) // The history hook owns its error display.
    }
    const supabase = getOsirisRealtimeClient()
    if (!supabase) return

    const channel = supabase
      .channel(`cli-runs-db:${orgId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "cli_runs",
          filter: `org_id=eq.${orgId}`,
        },
        (payload) => {
          onNewRun(payload.new as CliRunRecord)
        },
      )
      .subscribe()

    return () => {
      void supabase.removeChannel(channel)
    }
  }, [orgId, onNewRun, native])
}

/**
 * Subscribes to live stdout/stderr chunks over a private org-scoped Realtime
 * broadcast channel (`cli-stream:<orgId>:<activeRunId>`).
 */
export function useLiveRunOutput(orgId: string | null, activeRunId: string | null) {
  const [state, setState] = useState<{
    runKey: string | null
    chunks: LiveChunk[]
    completion: LiveRunCompletion | null
    status: StreamConnectionStatus
  }>({
    runKey: null,
    chunks: [],
    completion: null,
    status: "idle",
  })

  const native = useNativeNeon()
  const activeKey = orgId && activeRunId ? `${orgId}:${activeRunId}` : null

  useEffect(() => {
    if (!orgId || !activeRunId || !activeKey) return
    if (native) {
      if (!isUuid(orgId.toLowerCase()) || !isUuid(activeRunId.toLowerCase())) return
      const org = orgId.toLowerCase(), id = activeRunId.toLowerCase()
      const failed = () => setState({ runKey: activeKey, chunks: [], completion: null, status: "error" })
      let polls = 0
      return pollWhileVisible(2500, async signal => {
        const query = new URLSearchParams({ orgId: org, runId: id })
        const response = await fetch(`/api/osiris/cli/live?${query}`, { signal, cache: "no-store" })
        if (signal.aborted) return true
        if (!response.ok) { failed(); return true }
        const { run } = await response.json() as { run: CliRunRecord | null }
        if (signal.aborted) return true
        if (!run) {
          if (++polls >= 24) { failed(); return true }
          setState({ runKey: activeKey, chunks: [], completion: null, status: "live" })
          return false
        }
        if (run.id !== id || run.org_id !== org) { failed(); return true }
        const chunks: LiveChunk[] = []
        if (run.stdout_excerpt) chunks.push({ stream: "stdout", seq: 1, text: run.stdout_excerpt })
        if (run.stderr_excerpt) chunks.push({ stream: "stderr", seq: 2, text: run.stderr_excerpt })
        const completion = run.exit_code !== null && run.duration_ms !== null && run.artifact_sha256
          ? { exitCode: run.exit_code, durationMs: run.duration_ms, artifactSha256: run.artifact_sha256,
              hardware: run.hardware, evidenceClass: run.evidence_class }
          : null
        setState({ runKey: activeKey, chunks, completion, status: run.exit_code === null ? "error" : "complete" })
        return true
      }, failed)
    }
    const supabase = getOsirisRealtimeClient()
    if (!supabase) {
      queueMicrotask(() => {
        setState({ runKey: activeKey, chunks: [], completion: null, status: "unconfigured" })
      })
      return
    }

    let cancelled = false
    const channel = supabase
      .channel(`cli-stream:${orgId}:${activeRunId}`, {
        config: { private: true },
      })
      .on("broadcast", { event: "cli_chunk" }, ({ payload }) => {
        if (cancelled || !payload) return
        const chunk = payload as LiveChunk
        setState((prev) => ({
          runKey: activeKey,
          completion: prev.runKey === activeKey ? prev.completion : null,
          status: "live",
          chunks: [...(prev.runKey === activeKey ? prev.chunks : []), chunk].sort(
            (a, b) => a.seq - b.seq,
          ),
        }))
      })
      .on("broadcast", { event: "cli_complete" }, ({ payload }) => {
        if (cancelled || !payload) return
        setState((prev) => ({
          runKey: activeKey,
          chunks: prev.runKey === activeKey ? prev.chunks : [],
          completion: payload as LiveRunCompletion,
          status: "complete",
        }))
      })
      .subscribe((subStatus) => {
        if (cancelled) return
        if (subStatus === "SUBSCRIBED") {
          setState((prev) => ({
            runKey: activeKey,
            chunks: prev.runKey === activeKey ? prev.chunks : [],
            completion: prev.runKey === activeKey ? prev.completion : null,
            status: prev.runKey === activeKey && prev.status === "complete" ? "complete" : "live",
          }))
        } else if (subStatus === "CHANNEL_ERROR" || subStatus === "TIMED_OUT") {
          setState((prev) => ({
            runKey: activeKey,
            chunks: prev.runKey === activeKey ? prev.chunks : [],
            completion: prev.runKey === activeKey ? prev.completion : null,
            status: "error",
          }))
        }
      })

    return () => {
      cancelled = true
      void supabase.removeChannel(channel)
    }
  }, [orgId, activeRunId, activeKey, native])

  if (!activeKey) {
    return {
      chunks: [] as LiveChunk[],
      completion: null as LiveRunCompletion | null,
      status: "idle" as StreamConnectionStatus,
    }
  }

  if (state.runKey !== activeKey) {
    return {
      chunks: [] as LiveChunk[],
      completion: null as LiveRunCompletion | null,
      status: "connecting" as StreamConnectionStatus,
    }
  }

  return {
    chunks: state.chunks,
    completion: state.completion,
    status: state.status,
  }
}
