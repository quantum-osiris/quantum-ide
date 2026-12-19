"use client"

import { useCallback, useEffect, useState } from "react"
import { ChevronDown, ChevronRight, GitFork, Loader2, Play, RefreshCw, ShieldAlert, ShieldCheck, XCircle, Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  GRAPH_STATE_TONE,
  fetchTaskGraphs,
  postTaskGraphAction,
  type GraphTone,
  type TaskGraphDetail,
  type TaskGraphList,
  type TaskGraphNode,
  type TaskGraphState,
} from "@/lib/osiris/task-graph"

const TONE_STYLE: Record<GraphTone, string> = {
  good: "border-emerald-500/60 text-emerald-300 bg-emerald-500/10",
  warn: "border-amber-500/60 text-amber-300 bg-amber-500/10",
  muted: "border-border text-muted-foreground bg-muted/30",
  active: "border-sky-500/60 text-sky-300 bg-sky-500/10",
}

function NodeStateChip({ state, consistent }: { state: TaskGraphState; consistent: boolean }) {
  if (!consistent) {
    return (
      <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${TONE_STYLE.warn}`} title="VERIFIED without passing integrity and acceptance checks">
        INCONSISTENT
      </span>
    )
  }
  return <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${TONE_STYLE[GRAPH_STATE_TONE[state]]}`}>{state}</span>
}

/**
 * Server-owned DAG task graph board (Phase C, IDE API 1.7.0).
 *
 * State transitions and receipt chain verification belong exclusively to OSIRIS (REQ-GRAPH-3,
 * REQ-EV-6). No preview result ever appears as VERIFIED here.
 */
export function OsirisTaskGraph({ className = "" }: { className?: string }) {
  const [list, setList] = useState<TaskGraphList | null>(null)
  const [status, setStatus] = useState<{ unavailable: boolean; error: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, TaskGraphDetail | string>>({})
  const [busyNode, setBusyNode] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const r = await fetchTaskGraphs()
    setLoading(false)
    if (r.ok && r.value) {
      setList(r.value)
      setStatus(null)
    } else {
      setList(null)
      setStatus({ unavailable: r.unavailable, error: r.error })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const loadDetail = useCallback(async (graphId: string) => {
    const r = await postTaskGraphAction({ action: "get", graph_id: graphId })
    setDetails((prev) => ({ ...prev, [graphId]: r.ok && r.value ? r.value : r.error }))
  }, [])

  async function toggle(graphId: string) {
    if (openId === graphId) {
      setOpenId(null)
      return
    }
    setOpenId(graphId)
    await loadDetail(graphId)
  }

  async function runNodeAction(graphId: string, node: TaskGraphNode, action: "approve" | "execute" | "cancel") {
    setBusyNode(`${graphId}:${node.nodeId}`)
    setActionError(null)
    const payload: Record<string, unknown> = { action, graph_id: graphId, node_id: node.nodeId }
    if (action === "approve") {
      payload.action_digest = node.actionDigest
      payload.session_id = "mission-control-operator"
    }
    const r = await postTaskGraphAction(payload)
    setBusyNode(null)
    if (!r.ok) {
      setActionError(r.error)
      return
    }
    await loadDetail(graphId)
    await load()
  }

  return (
    <section
      aria-label="Governed task graphs"
      data-task-graph={list ? "loaded" : status ? (status.unavailable ? "unavailable" : "error") : "loading"}
      className={`rounded-lg border border-border bg-card/50 p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <GitFork className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-semibold">Governed task graphs</h2>
        <span className="text-[11px] text-muted-foreground">
          server-owned DAG state machine · VERIFIED requires separate-process integrity + acceptance
        </span>
        {list && (
          <span
            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
              list.chainValid ? TONE_STYLE.good : TONE_STYLE.warn
            }`}
          >
            {list.chainValid ? <ShieldCheck className="h-3 w-3" /> : <ShieldAlert className="h-3 w-3" />}
            {list.chainValid ? `receipt chain verified (${list.receiptCount})` : "RECEIPT CHAIN BROKEN"}
          </span>
        )}
        <Button variant="ghost" size="sm" className="ml-auto h-7" onClick={() => void load()} disabled={loading} aria-label="Refresh task graphs">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </Button>
      </div>

      {status && (
        <p className={`rounded border px-2 py-1.5 text-xs ${status.unavailable ? TONE_STYLE.muted : TONE_STYLE.warn}`} role="status">
          {status.unavailable
            ? "LOCAL Quantum Agent Lab REQUIRED — Server-owned VERIFIED task graphs run on the loopback Quantum Agent Lab service (IDE API 1.7.0). Public hosted runs remain PREVIEW only."
            : status.error}
        </p>
      )}
      {actionError && (
        <p className={`mt-2 rounded border px-2 py-1.5 text-xs ${TONE_STYLE.warn}`} role="alert">
          {actionError}
        </p>
      )}
      {list && list.graphs.length === 0 && (
        <p className="text-xs text-muted-foreground">
          No DAG task graphs recorded yet. Create one via <code className="font-mono">POST /api/v1/tasks/graph</code> on your loopback Quantum Agent Lab service.
        </p>
      )}
      {list && list.graphs.length > 0 && (
        <ul className="divide-y divide-border">
          {list.graphs.map((g) => {
            const detail = details[g.graphId]
            return (
              <li key={g.graphId} className="py-2" data-graph-id={g.graphId} data-graph-status={g.status}>
                <button
                  type="button"
                  onClick={() => void toggle(g.graphId)}
                  aria-expanded={openId === g.graphId}
                  className="w-full flex flex-wrap items-center gap-2 text-left text-xs"
                >
                  {openId === g.graphId ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  <NodeStateChip state={g.status} consistent={true} />
                  <span className="font-mono text-muted-foreground">{g.graphId}</span>
                  <span className="min-w-0 flex-1 truncate">{g.objective}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">{g.nodeCount} nodes</span>
                </button>
                {openId === g.graphId && (
                  <div className="mt-2 pl-5 space-y-2 text-xs">
                    {detail === undefined ? (
                      <p className="text-muted-foreground">
                        <Loader2 className="inline h-3 w-3 animate-spin mr-1" />
                        Loading graph…
                      </p>
                    ) : typeof detail === "string" ? (
                      <p className="text-amber-300">{detail}</p>
                    ) : (
                      <ul className="space-y-2">
                        {detail.nodes.map((node) => {
                          const key = `${g.graphId}:${node.nodeId}`
                          const busy = busyNode === key
                          return (
                            <li key={node.nodeId} className="rounded border border-border bg-muted/20 p-2.5 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <NodeStateChip state={node.state} consistent={node.consistent} />
                                <span className="font-mono font-semibold">{node.nodeId}</span>
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  {node.kind} · {node.tier} ({node.policyDecision})
                                </span>
                                <span className="min-w-0 flex-1 truncate">{node.title}</span>
                              </div>
                              {node.argv && (
                                <p className="font-mono text-[11px] text-muted-foreground break-all">
                                  argv: {JSON.stringify(node.argv)}
                                </p>
                              )}
                              {node.dependsOn.length > 0 && (
                                <p className="font-mono text-[10px] text-muted-foreground">
                                  depends_on: {node.dependsOn.join(", ")}
                                </p>
                              )}
                              <p className="font-mono text-[10px] text-muted-foreground">
                                digest: {node.actionDigest.slice(0, 16)}…
                              </p>
                              {node.verification && (
                                <p className="font-mono text-[10px]">
                                  verifier ({node.verification.verifierVersion}): integrity={node.verification.integrity} · acceptance={node.verification.acceptance}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                {node.state === "AWAITING_APPROVAL" && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 px-2 text-[11px] bg-transparent"
                                    disabled={busy}
                                    onClick={() => void runNodeAction(g.graphId, node, "approve")}
                                  >
                                    <Check className="h-3 w-3 mr-1" />
                                    Approve
                                  </Button>
                                )}
                                {node.state === "AUTHORIZED" && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 px-2 text-[11px] bg-transparent"
                                    disabled={busy}
                                    onClick={() => void runNodeAction(g.graphId, node, "execute")}
                                  >
                                    <Play className="h-3 w-3 mr-1" />
                                    Run &amp; Verify
                                  </Button>
                                )}
                                {(node.state === "DRAFT" || node.state === "AWAITING_APPROVAL" || node.state === "AUTHORIZED") && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 px-2 text-[11px] text-muted-foreground"
                                    disabled={busy}
                                    onClick={() => void runNodeAction(g.graphId, node, "cancel")}
                                  >
                                    <XCircle className="h-3 w-3 mr-1" />
                                    Cancel
                                  </Button>
                                )}
                              </div>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
