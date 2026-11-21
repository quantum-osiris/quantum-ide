"use client"

import { useEffect, useState } from "react"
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

/**
 * Subscribes to newly persisted `public.cli_runs` rows for an organization via
 * Supabase Realtime Postgres Changes (enforced by tenant RLS).
 */
export function useRealtimeCliRuns(
  orgId: string | null,
  onNewRun: (run: CliRunRecord) => void,
) {
  useEffect(() => {
    if (!orgId) return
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
  }, [orgId, onNewRun])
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

  const activeKey = orgId && activeRunId ? `${orgId}:${activeRunId}` : null

  useEffect(() => {
    if (!orgId || !activeRunId || !activeKey) return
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
  }, [orgId, activeRunId, activeKey])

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
