"use client"

import { useState } from "react"
import { AlertTriangle, Radio, Users } from "lucide-react"
import { useWorkspacePresence } from "@/hooks/use-workspace-presence"

interface WorkspacePresenceBarProps {
  orgId?: string | null
  projectId?: string | null
  activeFile?: string
  cursorLine?: number
  editingPatch?: boolean
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "OP"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
}

export function WorkspacePresenceBar({
  orgId: initialOrgId = null,
  projectId = "default",
  activeFile = "bell-2q",
  cursorLine = 1,
  editingPatch = false,
}: WorkspacePresenceBarProps) {
  const [boundOrgId, setBoundOrgId] = useState(initialOrgId ?? "")
  const [showBind, setShowBind] = useState(false)

  const { peers, editingPeers, status } = useWorkspacePresence({
    orgId: boundOrgId.trim() || null,
    projectId,
    activeFile,
    cursorLine,
    editingPatch,
  })

  const statusColor =
    status === "live"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : status === "connecting"
        ? "border-cyan-500/40 bg-cyan-500/10 text-cyan-300"
        : status === "offline"
          ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
          : "border-[#223049] bg-[#0e1524] text-slate-300"

  const statusLabel =
    status === "live"
      ? `${Math.max(1, peers.length)} Live`
      : status === "connecting"
        ? "Syncing Presence..."
        : status === "offline"
          ? "Presence Offline"
          : "Solo / Local"

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => setShowBind((prev) => !prev)}
        title="Configure real-time organization workspace presence"
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] transition hover:brightness-110 ${statusColor}`}
      >
        {status === "live" ? (
          <Radio className="h-3 w-3 animate-pulse" aria-hidden="true" />
        ) : (
          <Users className="h-3 w-3" aria-hidden="true" />
        )}
        <span>{statusLabel}</span>
      </button>

      {peers.length > 0 && (
        <div className="flex items-center -space-x-1.5" aria-label="Active workspace collaborators">
          {peers.slice(0, 5).map((peer) => (
            <span
              key={peer.key}
              title={`${peer.displayName} · ${peer.activeFile}:${peer.cursorLine}${peer.editingPatch ? " (editing patch)" : ""}`}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-semibold ${
                peer.editingPatch
                  ? "border-amber-400 bg-amber-500/20 text-amber-200"
                  : "border-cyan-400/50 bg-[#102033] text-cyan-200"
              }`}
            >
              {initialsOf(peer.displayName)}
            </span>
          ))}
          {peers.length > 5 && (
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-slate-600 bg-slate-800 text-[10px] text-slate-200">
              +{peers.length - 5}
            </span>
          )}
        </div>
      )}

      {editingPeers.length > 0 && (
        <span
          role="status"
          className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-200"
        >
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          Peer applying patch on {editingPeers[0].activeFile}
        </span>
      )}

      {showBind && (
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={boundOrgId}
            onChange={(e) => setBoundOrgId(e.target.value)}
            placeholder="Org UUID for live presence..."
            aria-label="Organization UUID for live presence"
            className="w-56 rounded border border-[#223049] bg-[#070a10] px-2 py-1 font-mono text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
          />
        </div>
      )}
    </div>
  )
}
