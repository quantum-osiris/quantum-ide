"use client"

import { useCallback, useEffect, useState } from "react"
import type { ResearchItem, ResearchSourceStatus } from "@/lib/osiris/research-radar"

export interface CircuitResearch {
  zenodo: ResearchItem[]
  github: ResearchItem[]
  status: { zenodo: ResearchSourceStatus; github: ResearchSourceStatus }
}

export type CircuitResearchState =
  | { phase: "idle" | "loading" | "failed"; data: null }
  | { phase: "ready"; data: CircuitResearch }

// Topics come from a short fixed list, so one answer per topic serves the whole visit.
const answers = new Map<string, CircuitResearch>()

const settled = (data: CircuitResearch) =>
  [data.status.zenodo, data.status.github].every(({ state, partial }) => (state === "ok" || state === "no_results") && !partial)

/**
 * Searches Zenodo and GitHub for the circuit's topic once it has been stable for a moment. Only the
 * topic is sent, never source code or file names.
 */
export function useCircuitResearch(topic: string | null): CircuitResearchState & { retry: () => void } {
  const [answer, setAnswer] = useState<{ topic: string; attempt: number; data: CircuitResearch | null } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const cached = topic ? answers.get(topic) : undefined

  useEffect(() => {
    if (!topic || answers.has(topic)) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      let data: CircuitResearch | null = null
      try {
        const response = await fetch(`/api/osiris/public-research?q=${encodeURIComponent(topic)}&limit=4`, { signal: controller.signal })
        const body = response.ok ? await response.json() as Partial<CircuitResearch> : null
        if (body?.status?.zenodo && body.status.github && Array.isArray(body.zenodo) && Array.isArray(body.github)) {
          data = { zenodo: body.zenodo, github: body.github, status: body.status }
        }
      } catch {
        // Reported below as a failed search, never as an empty one.
      }
      if (controller.signal.aborted) return
      if (data && settled(data)) answers.set(topic, data)
      setAnswer({ topic, attempt, data })
    }, attempt ? 0 : 1500)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [topic, attempt])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  if (!topic) return { phase: "idle", data: null, retry }
  const current = cached ?? (answer?.topic === topic && answer.attempt === attempt ? answer.data : undefined)
  if (current === undefined) return { phase: "loading", data: null, retry }
  return current ? { phase: "ready", data: current, retry } : { phase: "failed", data: null, retry }
}
