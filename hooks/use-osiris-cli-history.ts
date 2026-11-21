"use client"

import { useCallback, useEffect, useState } from "react"
import { useRealtimeCliRuns, type CliRunRecord } from "@/hooks/use-osiris-cli-stream"

export function useOsirisCliHistory(orgId: string | null, projectId?: string | null) {
  const [runs, setRuns] = useState<CliRunRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!orgId) {
      setRuns([])
      setError(null)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams({ orgId, limit: "25" })
      if (projectId) qs.set("projectId", projectId)
      const res = await fetch(`/api/osiris/cli?${qs.toString()}`, {
        cache: "no-store",
      })
      const data = (await res.json().catch(() => null)) as {
        runs?: CliRunRecord[]
        error?: string
      } | null
      if (!res.ok) {
        setError(data?.error ?? `Failed to load CLI history (${res.status})`)
        return
      }
      setRuns(Array.isArray(data?.runs) ? data.runs : [])
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error loading CLI history")
    } finally {
      setLoading(false)
    }
  }, [orgId, projectId])

  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void refresh()
    })
    return () => {
      cancelled = true
    }
  }, [refresh])

  const handleNewRun = useCallback(
    (incoming: CliRunRecord) => {
      if (projectId && incoming.project_id !== projectId) return
      setRuns((prev) => {
        if (prev.some((r) => r.id === incoming.id)) return prev
        return [incoming, ...prev].slice(0, 50)
      })
    },
    [projectId],
  )

  useRealtimeCliRuns(orgId, handleNewRun)

  return { runs, loading, error, refresh }
}
