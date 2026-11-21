"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { UUID_RE } from "@/lib/osiris/cli-contracts"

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
  const [peers, setPeers] = useState<WorkspacePeer[]>([])
  const [status, setStatus] = useState<PresenceStatus>("local")
  const [joinedAt] = useState<string>(() => new Date().toISOString())
  const channelRef = useRef<ReturnType<NonNullable<ReturnType<typeof getOsirisRealtimeClient>>["channel"]> | null>(
    null,
  )

  const validOrg = Boolean(orgId && UUID_RE.test(orgId.trim()))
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

  useEffect(() => {
    if (!validOrg || !orgId) {
      queueMicrotask(() => {
        setPeers([])
        setStatus("local")
      })
      return
    }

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
            ...activePayload,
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
  }, [validOrg, orgId, roomProject, activePayload, joinedAt])

  const editingPeers = useMemo(() => peers.filter((p) => p.editingPatch), [peers])

  return {
    peers,
    editingPeers,
    status,
    topic: validOrg && orgId ? `workspace-presence:${orgId.trim()}:${roomProject}` : null,
  }
}
