"use client"

import { useNativeNeon } from "@/components/neon-mode"
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { isUuid } from "@/lib/osiris-hosted-workspace/forms"

export interface WorkspacePeer {
  key: string
  userId: string
  displayName: string
  activeFile: string
  cursorLine: number
  editingPatch: boolean
  joinedAt: string
}

export type PresenceStatus = "local" | "connecting" | "live" | "offline"

export interface UseWorkspacePresenceOptions {
  orgId?: string | null
  projectId?: string | null
  displayName?: string
  activeFile?: string
  cursorLine?: number
  editingPatch?: boolean
}

export function useWorkspacePresence({
  orgId,
  projectId,
  displayName = "Operator",
  activeFile = "bell-2q",
  cursorLine = 1,
  editingPatch = false,
}: UseWorkspacePresenceOptions) {
  const native = useNativeNeon()
  const [peers, setPeers] = useState<WorkspacePeer[]>([])
  const [status, setStatus] = useState<PresenceStatus>("local")
  const [joinedAt] = useState<string>(() => new Date().toISOString())
  const channelRef = useRef<ReturnType<NonNullable<ReturnType<typeof getOsirisRealtimeClient>>["channel"]> | null>(
    null,
  )

  const validOrg = Boolean(orgId && isUuid(orgId.trim().toLowerCase()))
  const roomProject = (projectId?.trim() || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "default"
  const activePayload = useMemo(
    () => ({
      displayName: displayName.slice(0, 60),
      activeFile: activeFile.slice(0, 120),
      cursorLine: Math.max(1, Math.floor(cursorLine)),
      editingPatch: Boolean(editingPatch),
      joinedAt,
    }),
    [displayName, activeFile, cursorLine, editingPatch, joinedAt],
  )

  // Keep the latest cursor without restarting a network request per keystroke.
  const latest = useEffectEvent(() => activePayload)
  const legacy = native ? null : activePayload
  useEffect(() => {
    if (!native || !validOrg || !orgId) return
    const org = orgId.trim().toLowerCase()
    const project = roomProject === "default" ? null : roomProject.toLowerCase()
    if (project !== null && !isUuid(project)) {
      queueMicrotask(() => { setPeers([]); setStatus("offline") })
      return
    }
    const path = "/api/osiris/presence"
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: AbortController | undefined
    let leaseId: string | undefined
    const heartbeat = async () => {
      if (document.hidden || !leaseId) return
      const { activeFile, cursorLine, editingPatch } = latest()
      const controller = new AbortController()
      pending = controller
      try {
        const response = await fetch(path, {
          method: "POST", cache: "no-store", signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "heartbeat", orgId: org, leaseId, projectId: project,
            activeFile: activeFile.split(/[\\/]/).pop(), cursorLine, editingPatch }),
        })
        if (!response.ok) throw new Error("Presence unavailable")
        const { peers: next } = await response.json()
        if (!Array.isArray(next)) throw new Error("Invalid peers")
        if (!controller.signal.aborted) { setPeers(next); setStatus("live") }
      } catch {
        if (!controller.signal.aborted) { setPeers([]); setStatus("offline") }
      }
      if (!controller.signal.aborted) timer = setTimeout(heartbeat, 15000)
    }
    const leave = () => {
      clearTimeout(timer)
      pending?.abort()
      if (!leaseId) return
      void fetch(path, { method: "POST", cache: "no-store", keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "leave", orgId: org, leaseId }),
      }).catch(() => {}) // A disconnected browser loses its lease after 45 seconds.
      leaseId = undefined
    }
    const visibility = () => {
      leave()
      setPeers([])
      setStatus(document.hidden ? "local" : "connecting")
      if (!document.hidden) {
        leaseId = crypto.randomUUID()
        void heartbeat()
      }
    }
    const start = setTimeout(visibility, 0)
    document.addEventListener("visibilitychange", visibility)
    window.addEventListener("pagehide", leave)
    return () => {
      clearTimeout(start)
      document.removeEventListener("visibilitychange", visibility)
      window.removeEventListener("pagehide", leave)
      leave()
    }
  }, [native, validOrg, orgId, roomProject])

  useEffect(() => {
    if (!validOrg || !orgId) {
      queueMicrotask(() => {
        setPeers([])
        setStatus("local")
      })
      return
    }

    if (!legacy) return
    const client = getOsirisRealtimeClient()
    if (!client) {
      queueMicrotask(() => {
        setPeers([])
        setStatus("local")
      })
      return
    }

    let cancelled = false
    const topic = `workspace-presence:${orgId.trim()}:${roomProject}`

    queueMicrotask(() => {
      if (!cancelled) setStatus("connecting")
    })

    const channel = client.channel(topic, {
      config: {
        private: true,
        presence: { key: `peer-${joinedAt}` },
      },
    })
    channelRef.current = channel

    const syncPeers = () => {
      if (cancelled) return
      const state = channel.presenceState<Record<string, unknown>>()
      const next: WorkspacePeer[] = []
      for (const [key, entries] of Object.entries(state)) {
        const latest = entries[entries.length - 1]
        if (!latest || typeof latest !== "object") continue
        next.push({
          key,
          userId: typeof latest.userId === "string" ? latest.userId : key,
          displayName: typeof latest.displayName === "string" ? latest.displayName : "Collaborator",
          activeFile: typeof latest.activeFile === "string" ? latest.activeFile : "workspace",
          cursorLine: typeof latest.cursorLine === "number" ? latest.cursorLine : 1,
          editingPatch: Boolean(latest.editingPatch),
          joinedAt: typeof latest.joinedAt === "string" ? latest.joinedAt : joinedAt,
        })
      }
      setPeers(next)
    }

    channel
      .on("presence", { event: "sync" }, syncPeers)
      .on("presence", { event: "join" }, syncPeers)
      .on("presence", { event: "leave" }, syncPeers)
      .subscribe((state) => {
        if (cancelled) return
        if (state === "SUBSCRIBED") {
          setStatus("live")
          void channel.track({
            userId: "member",
            ...legacy,
          })
        } else if (state === "CHANNEL_ERROR" || state === "TIMED_OUT" || state === "CLOSED") {
          setStatus("offline")
        }
      })

    return () => {
      cancelled = true
      channelRef.current = null
      void client.removeChannel(channel)
    }
  }, [validOrg, orgId, roomProject, legacy, joinedAt])

  const editingPeers = useMemo(() => peers.filter((p) => p.editingPatch), [peers])

  return {
    peers,
    editingPeers,
    status,
    topic: validOrg && orgId ? `workspace-presence:${orgId.trim()}:${roomProject}` : null,
  }
}
