"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { GitCompare, Play, Plug, RefreshCw, Square } from "lucide-react"
import { HORUS_SESSIONS_ROUTE, type HorusUnavailableReason } from "@/lib/horus/sessions"

const panel = "rounded-xl border border-border bg-card p-4 sm:p-5 min-w-0"
const button =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"

interface SessionRow {
  session_id: string
  model?: string
  engine_id?: string
  workspace_path?: string
  last_objective?: string
  acceptance_state?: string
  running?: string | null
  updated_at?: string
}
interface JournalEvent {
  seq: number
  event_type: string
  payload?: Record<string, unknown>
}
type Link =
  | { kind: "checking" }
  | { kind: "unavailable"; reason: HorusUnavailableReason | "ERROR"; detail: string }
  | { kind: "connected"; repos: string[]; sessions: SessionRow[] }

const GUIDANCE: Record<string, string> = {
  HOSTED: "Live sessions run on your own machine. Open Quantum Agent Lab locally to use them; this hosted site cannot reach your workstation.",
  NOT_RUNNING: "HORUS is not running. In a terminal on this machine run:  horus serve --repo <path-to-your-repo>",
  NO_TOKEN: "HORUS has not created its access token yet. Start it with:  horus serve --repo <path-to-your-repo>",
  SESSIONS_OFF: "HORUS is running without a repository. Restart it with:  horus serve --repo <path-to-your-repo>",
  REJECTED: "HORUS refused this IDE's token. Restart `horus serve` and reload this page.",
  BAD_SERVICE_URL: "HORUS_LOCAL_URL must point at a loopback address such as http://127.0.0.1:8775.",
  ERROR: "The HORUS service returned an unexpected response.",
}

async function call(path: string, init?: RequestInit) {
  const res = await fetch(`${HORUS_SESSIONS_ROUTE}${path}`, { ...init, cache: "no-store" })
  const body = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, body }
}

function describe(ev: JournalEvent): string {
  const p = ev.payload ?? {}
  const text = (p.text ?? p.content ?? p.message ?? p.reason ?? p.code ?? "") as string
  return `${ev.event_type}${text ? ` — ${String(text).slice(0, 160)}` : ""}`
}

export function HorusLiveSessions() {
  const [link, setLink] = useState<Link>({ kind: "checking" })
  const [selected, setSelected] = useState("")
  const [events, setEvents] = useState<JournalEvent[]>([])
  const [liveText, setLiveText] = useState("")
  const [running, setRunning] = useState<string | null>(null)
  const [diff, setDiff] = useState("")
  const [text, setText] = useState("")
  const [notice, setNotice] = useState("")
  const [retrying, setRetrying] = useState(false)
  const after = useRef(0)
  const live = useRef(0)

  const refresh = useCallback(async () => {
    const r = await call("")
    if (r.ok && Array.isArray(r.body.sessions)) {
      setLink({ kind: "connected", repos: r.body.repos ?? [], sessions: r.body.sessions })
    } else if (r.body?.available === false) {
      setLink({ kind: "unavailable", reason: r.body.reason, detail: r.body.detail ?? "" })
    } else {
      setLink({ kind: "unavailable", reason: "ERROR", detail: r.body?.error ?? `HTTP ${r.status}` })
    }
  }, [])

  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0)
    return () => clearTimeout(first)
  }, [refresh])

  function select(id: string) {
    after.current = 0
    live.current = 0
    setEvents([])
    setLiveText("")
    setDiff("")
    setRunning(null)
    setSelected(id)
  }

  // Follow the selected session. The journal sequence number survives reconnects and restarts.
  useEffect(() => {
    if (!selected) return
    const stop = new AbortController()
    let delay = 500
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const r = await call(`/${selected}/events?after=${after.current}&live=${live.current}&wait=8`)
          if (stop.signal.aborted) return
          if (!r.ok) throw new Error(r.body?.detail ?? r.body?.error ?? "events failed")
          setRetrying(false)
          delay = 500
          const fresh: JournalEvent[] = r.body.events ?? []
          if (fresh.length) setEvents((old) => [...old, ...fresh].slice(-300))
          after.current = r.body.after ?? after.current
          live.current = (r.body.live_text ?? "").length
          setLiveText(r.body.live_text ?? "")
          setRunning(r.body.running ?? null)
        } catch {
          setRetrying(true)
          await new Promise((done) => setTimeout(done, delay))
          delay = Math.min(delay * 2, 8000)
        }
      }
    })()
    return () => stop.abort()
  }, [selected])

  async function createSession() {
    setNotice("")
    const r = await call("", { method: "POST", body: JSON.stringify({}) })
    if (r.ok && r.body.session_id) {
      await refresh()
      select(r.body.session_id)
    } else setNotice(r.body?.error ?? r.body?.detail ?? "Could not create a session. If several repositories are served, name one from the terminal.")
  }

  async function send() {
    if (!selected || !text.trim()) return
    setNotice("")
    const r = await call(`/${selected}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, request_id: crypto.randomUUID() }),
    })
    if (r.ok) setText("")
    else setNotice(r.body?.error ?? "The message was not accepted.")
  }

  async function cancel() {
    const r = await call(`/${selected}/cancel`, { method: "POST", body: "{}" })
    setNotice(r.ok ? "Cancel requested." : (r.body?.error ?? "Nothing to cancel."))
  }

  async function loadDiff() {
    const r = await call(`/${selected}/diff`)
    setDiff(r.ok ? (r.body.diff || "(no tracked changes)") + (r.body.untracked?.length ? `\n\nUntracked:\n${r.body.untracked.join("\n")}` : "") : (r.body?.error ?? "Diff unavailable."))
  }

  return (
    <section className={panel} aria-labelledby="live-heading" data-testid="horus-live-sessions">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Plug className="size-5 text-primary" aria-hidden="true" />
          <h2 id="live-heading" className="text-lg font-semibold">Live HORUS sessions</h2>
        </div>
        <button type="button" className={button} onClick={() => void refresh()}>
          <RefreshCw className="size-4" aria-hidden="true" /> Refresh
        </button>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        The same sessions you see in the terminal with <code className="font-mono">horus</code>. Work started in either place appears in both.
      </p>

      {link.kind === "checking" && <p className="mt-3 text-sm" role="status">Checking for HORUS on this machine…</p>}

      {link.kind === "unavailable" && (
        <div className="mt-3 rounded-lg border border-border p-3 text-sm" role="status" data-testid="horus-unavailable" data-reason={link.reason}>
          <p className="font-medium">Live sessions are unavailable ({link.reason.replace("_", " ").toLowerCase()}).</p>
          <p className="mt-1 text-muted-foreground">{GUIDANCE[link.reason] ?? link.detail}</p>
        </div>
      )}

      {link.kind === "connected" && (
        <div className="mt-3 grid gap-4 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
          <div className="min-w-0">
            <button type="button" className={`${button} w-full`} onClick={() => void createSession()}>
              <Play className="size-4" aria-hidden="true" /> New session
            </button>
            <p className="mt-2 break-all text-xs text-muted-foreground">Repositories: {link.repos.join(", ") || "none"}</p>
            <ul className="mt-2 space-y-1" aria-label="HORUS sessions">
              {link.sessions.length === 0 && <li className="text-sm text-muted-foreground">No sessions yet.</li>}
              {link.sessions.map((s) => (
                <li key={s.session_id}>
                  <button
                    type="button"
                    aria-pressed={selected === s.session_id}
                    onClick={() => select(s.session_id)}
                    className={`w-full rounded-md border px-3 py-2 text-left text-sm ${selected === s.session_id ? "border-primary bg-muted" : "border-border hover:bg-muted"}`}
                  >
                    <span className="block truncate font-mono text-xs">{s.session_id}</span>
                    <span className="block truncate text-xs text-muted-foreground">{s.acceptance_state ?? "—"} · {s.engine_id ?? ""}{s.running ? " · running" : ""}</span>
                    {s.last_objective && <span className="mt-1 block truncate text-xs">{s.last_objective}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="min-w-0">
            {!selected ? (
              <p className="text-sm text-muted-foreground">Select or start a session to follow it.</p>
            ) : (
              <>
                {retrying && <p className="mb-2 rounded-md border border-border p-2 text-sm" role="status">Disconnected from HORUS — retrying. Nothing is lost; the session continues on your machine.</p>}
                <div className="flex gap-2">
                  <label className="sr-only" htmlFor="horus-msg">Message for HORUS</label>
                  <textarea
                    id="horus-msg"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    rows={2}
                    placeholder="Describe the engineering task…"
                    className="min-h-12 w-full rounded-md border border-border bg-background p-2 text-sm"
                  />
                  <div className="flex flex-col gap-2">
                    <button type="button" className={button} onClick={() => void send()} disabled={!text.trim() || !!running}>Send</button>
                    <button type="button" className={button} onClick={() => void cancel()} disabled={!running}><Square className="size-4" aria-hidden="true" /> Cancel</button>
                  </div>
                </div>
                {notice && <p className="mt-2 text-sm" role="status">{notice}</p>}
                {running && <p className="mt-2 text-sm text-muted-foreground" role="status">Working… ({running})</p>}
                {liveText && <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-border p-2 text-xs">{liveText}</pre>}
                <h3 className="mt-3 text-sm font-semibold">Events</h3>
                <ol className="mt-1 max-h-56 space-y-0.5 overflow-auto rounded-md border border-border p-2 font-mono text-xs" aria-label="Session events">
                  {events.length === 0 && <li className="text-muted-foreground">No events yet.</li>}
                  {events.map((ev) => <li key={ev.seq}>{ev.seq}. {describe(ev)}</li>)}
                </ol>
                <button type="button" className={`${button} mt-3`} onClick={() => void loadDiff()}>
                  <GitCompare className="size-4" aria-hidden="true" /> Show diff
                </button>
                {diff && <pre className="mt-2 max-h-72 overflow-auto rounded-md border border-border p-2 text-xs" data-testid="horus-diff">{diff}</pre>}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
