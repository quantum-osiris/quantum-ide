"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { AssistError, browserAssist } from "./browser-assist"
import { remoteAssist, reviewSnapshot, validPrompt, type RemoteRequest } from "./remote-assist"
import { privateText } from "./research"
import { planTask, receipt, teachAfter, teachBefore, type Exit, type LabFile } from "./copilot"

type Status = "connecting" | "ready" | "error" | "closed"
type Proposal = { id: string; command: string; files?: LabFile[]; origin?: string }
type Message = { id: string; role: "user" | "assistant" | "error" | "output"; text: string; receipt?: string }
type ConsoleReview = { id: string; request: string }
type Frame = { type: "ready" | "closed" } | { type: "error"; message: string }
  | { type: "file" } & LabFile | { type: "pty"; data: string }
  | { type: "proposal" | "start" } & Proposal
  | { type: "output"; stream: "stdout" | "stderr"; id: string; data: string }
  | { type: "assist" } & ConsoleReview
  | { type: "assist-close"; id: string }
  | { type: "exit" } & Exit

const api = "/api/horus/terminal"
const headers = { "Content-Type": "application/json" }
function release(session: string) {
  void fetch(api, { method: "DELETE", headers, keepalive: true, body: JSON.stringify({ session }) }).catch(() => {})
}
function plain(text: string) {
  // Drop CSI and OSC in chat. Only the actual PTY drives xterm's escape parser.
  return text.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*\u0007)/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
}

export function useTerminalLab({ onData, sourceFile }: { onData: (data: string) => void; sourceFile: LabFile }) {
  const [status, setStatus] = useState<Status>("connecting")
  const [message, setMessage] = useState("")
  const [teach, changeTeach] = useState(true)
  const teaching = useRef(true)
  const [messages, setMessages] = useState<Message[]>([])
  const [file, setFile] = useState<LabFile | null>(null)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [transcript, setTranscript] = useState("")
  const [busy, setBusy] = useState(false)
  const [consoleReview, setConsoleReview] = useState<ConsoleReview | null>(null)
  const consolePending = useRef<ConsoleReview | null>(null)
  const [assistReview, setAssistReview] = useState<RemoteRequest | null>(null)
  const [generating, setGenerating] = useState<"OSIRIS" | "Browser model" | null>(null)
  const assist = useRef<AbortController | null>(null)
  const seq = useRef(0)
  const size = useRef({ cols: 90, rows: 28 })
  const staged = useRef<LabFile[] | undefined>(undefined)
  const proposalOrigin = useRef<string | undefined>(undefined)
  const channel = useRef<{ ws?: WebSocket; session?: string } | null>(null)

  const append = useCallback((role: Message["role"], text: string, receipt?: string) => {
    const entry = { id: String(++seq.current), role, text, receipt }
    setMessages(prev => [...prev.slice(-99), entry])
  }, [])
  const close = useCallback(() => {
    setGenerating(null)
    setConsoleReview(null)
    consolePending.current = null
    setAssistReview(null)
    assist.current?.abort()
    assist.current = null
    const active = channel.current
    channel.current = null
    if (active?.ws?.readyState === WebSocket.OPEN) active.ws.send('{"type":"close"}')
    active?.ws?.close()
    if (active?.session) release(active.session)
    staged.current = undefined
    proposalOrigin.current = undefined
    setStatus("closed")
    setBusy(false)
    setProposal(null)
  }, [])
  const connect = useCallback(async () => {
    if (channel.current) return
    const active: { ws?: WebSocket; session?: string } = {}
    channel.current = active
    setStatus("connecting")
    setMessage("Starting Ubuntu and verifying the toolchain…")
    setMessages([])
    setTranscript("")
    setFile(null)
    const fail = (message: string) => {
      if (channel.current !== active) return
      close()
      setMessage(message)
      setStatus("error")
    }
    try {
      const response = await fetch(api, { method: "POST", headers, body: "{}", cache: "no-store" })
      if (!response.ok) return fail(response.status === 401 ? "Sign in with your Neon workspace account to start Linux."
        : response.status === 403 ? "A workspace with write access is required."
        : [409, 429].includes(response.status) ? "Another session is active or starting. Close it before reconnecting."
        : "The hosted sandbox could not start. Retry or check project access.")
      const { session, url, ticket } = await response.json()
      if (channel.current !== active) return release(session)
      active.session = session
      if (!/^wss:\/\/[a-z0-9-]+\.vercel\.run\/terminal$/.test(url)) throw Error()
      const ws = active.ws = new WebSocket(url)
      let ready = false
      let run: { id: string; command: string; stdout: string; stderr: string } | undefined
      const timer = setTimeout(() => { if (!ready) fail("Terminal handshake timed out.") }, 15000)
      ws.onopen = () => ws.send(JSON.stringify({ type: "auth", ticket, ...size.current }))
      ws.onclose = () => {
        clearTimeout(timer)
        if (channel.current !== active) return
        if (!ready) return fail("Could not establish the secure terminal connection.")
        close()
        setMessage("Session ended. Reconnect for a fresh workspace.")
      }
      ws.onmessage = event => {
        if (channel.current !== active) return
        let frame: Frame
        try { frame = JSON.parse(event.data) } catch { return fail("Invalid terminal response.") }
        switch (frame.type) {
          case "ready":
            ready = true
            clearTimeout(timer)
            setMessage("")
            setStatus("ready")
            break
          case "assist":
            if (!ready || !/^[0-9a-f]{32}$/.test(frame.id) || consolePending.current) return fail("Invalid console review.")
            if (typeof frame.request !== "string" || !validPrompt(frame.request)) {
              ws.send(JSON.stringify({ type: "assist-reply", id: frame.id, error: "Check the prompt length and remove private data." }))
              break
            }
            consolePending.current = { id: frame.id, request: frame.request }
            setConsoleReview(consolePending.current)
            break
          case "assist-close":
            if (consolePending.current?.id === frame.id) {
              consolePending.current = null
              setConsoleReview(null)
            }
            break
          case "pty":
            onData(frame.data)
            setTranscript(t => (t + plain(frame.data)).slice(-4096))
            break
          case "proposal":
            setProposal({ id: frame.id, command: frame.command, files: frame.files, origin: proposalOrigin.current })
            setBusy(false)
            break
          case "start":
            run = { id: frame.id, command: frame.command, stdout: "", stderr: "" }
            setBusy(true)
            onData("\r\n[HORUS /workspace] $ " + plain(frame.command) + "\r\n")
            break
          case "output": {
            if (run?.id !== frame.id || !["stdout", "stderr"].includes(frame.stream)) return fail("Unexpected command output.")
            run[frame.stream] += frame.data
            const text = plain(frame.data)
            onData(text.replace(/\r?\n/g, "\r\n"))
            setTranscript(t => (t + text).slice(-4096))
            // Keep column zero aligned for diagrams and tabular output.
            const separator = text.trimEnd().includes("\n") ? "\n" : " · "
            append("output", frame.stream + separator + text)
            break
          }
          case "exit": {
            if (!run || run.id !== frame.id) return fail("Unmatched command result.")
            onData("\r\n[HORUS exit " + frame.code + "]\r\n")
            try {
              const verified = receipt(run.command, frame, run.stdout, run.stderr, staged.current)
              append(frame.code ? "error" : "assistant",
                (teaching.current ? teachAfter(frame.code, run.stdout + run.stderr) : "Exit " + frame.code)
                + " · " + frame.durationMs + " ms · SHA-256 checked", verified)
              if (!frame.code && staged.current?.length === 1) setFile(staged.current[0])
            } catch { append("error", "Output or file hash mismatch. Receipt withheld.") }
            run = undefined
            staged.current = undefined
            setBusy(false)
            break
          }
          case "file":
            setFile({ path: frame.path, content: frame.content })
            append("assistant", "Read " + frame.path + ". Open the draft in Code or use rename oldName to newName.")
            setBusy(false)
            break
          case "error":
            append("error", frame.message)
            if (!run && !assist.current) { setBusy(false); staged.current = undefined }
            break
          case "closed":
            ws.close()
        }
      }
    } catch { fail("Cannot connect to the hosted terminal. Check your connection and retry.") }
  }, [append, close, onData])

  useEffect(() => {
    // Delay provisioning until React's development mount probe has completed.
    const timer = setTimeout(connect, 0)
    window.addEventListener("pagehide", close)
    return () => { clearTimeout(timer); window.removeEventListener("pagehide", close); close() }
  }, [connect, close])
  const send = useCallback((data: object) => {
    const ws = channel.current?.ws
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data))
  }, [])
  const input = useCallback((data: string) => {
    if (privateText.test(data)) return onData("\r\n[Potential credential withheld]\r\n")
    send({ type: "input", data })
  }, [send, onData])
  const resize = useCallback((cols: number, rows: number) => {
    size.current = { cols, rows }
    send({ type: "resize", cols, rows })
  }, [send])
  function propose(action: { command: string } | { files: LabFile[] }, origin?: string) {
    if (busy || proposal || assist.current || status !== "ready") return
    if ("files" in action && action.files.some(f => privateText.test(f.content))) return append("error", "Remove credentials before staging files.")
    proposalOrigin.current = origin
    const summary = "command" in action ? action.command : "Write " + action.files.map(f => f.path).join(", ")
    if (teach) append("assistant", teachBefore(summary))
    setBusy(true)
    send({ type: "propose", ...action })
  }
  function read(path: string) {
    if (busy || proposal || assist.current || status !== "ready") return
    setBusy(true)
    send({ type: "read", path })
  }
  function interrupt() {
    if (!assist.current) return send({ type: "interrupt" })
    assist.current.abort()
    assist.current = null
    setBusy(false)
    setGenerating(null)
    append("assistant", generating === "OSIRIS"
      ? "OSIRIS request cancelled. The server may already have received your request."
      : "Browser model request cancelled.")
  }
  async function generate(request: string, hosted?: RemoteRequest) {
    const provider = hosted ? "OSIRIS" : "Browser model"
    setGenerating(provider)
    const job = new AbortController()
    assist.current = job
    setBusy(true)
    const timer = setTimeout(() => {
      if (assist.current !== job) return
      job.abort()
      assist.current = null
      setBusy(false)
      setGenerating(null)
      append("error", provider + " timed out. No terminal action was submitted.")
    }, hosted ? 135_000 : 60_000)
    try {
      const { answer, route } = hosted
        ? await remoteAssist(hosted, job.signal)
        : { answer: await browserAssist(request, file ?? sourceFile, transcript, job.signal), route: null }
      // A disconnect, manual stop or newer session invalidates all previous answers.
      if (assist.current !== job) return
      assist.current = null
      setBusy(false)
      setGenerating(null)
      const label = route
        ? "[ASSERTED] OSIRIS Auto-Router · " + route.model + " · " + route.intent + " · $0 inference"
        : "[ASSERTED] Browser model"
      if ("advice" in answer) append("assistant", label + "\n" + answer.advice)
      else {
        append("assistant", label + "\nReview any proposed changes carefully.")
        propose(answer, label)
      }
    } catch (error) {
      if (assist.current !== job) return
      assist.current = null
      setBusy(false)
      setGenerating(null)
      append("error", error instanceof AssistError ? error.message : provider + " failed. No terminal action was submitted.")
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    status, message, connect, close, input, resize, interrupt,
    messages, file, transcript, busy, read, proposal, teach, generating, assistReview,
    consoleReview,
    finishConsole(reply: { answer: string } | { error: string }) {
      if (!consoleReview || consolePending.current !== consoleReview) return
      send({ type: "assist-reply", id: consoleReview.id, ...reply })
      consolePending.current = null
      setConsoleReview(null)
    },
    compilerUnavailable() {
      append("error", "Open a DNA-Lang or OpenQASM circuit in the Workbench first.")
    },
    compilerResult(mode: string, text: string, receiptJson: string) {
      append("user", "/assist " + mode)
      append("assistant", text, receiptJson)
    },
    cancelReview() { setAssistReview(null) },
    confirmReview(includeFile: boolean, includeTail: boolean) {
      if (!assistReview || status !== "ready" || busy || proposal || assist.current) return
      const { request, file, terminalTail } = assistReview
      setAssistReview(null)
      append("user", "/assist " + request)
      void generate(request, { request, file: includeFile ? file : null, terminalTail: includeTail ? terminalTail : "" })
    },
    setTeach(value: boolean) { teaching.current = value; changeTeach(value) },
    stage(files: LabFile[]) { if (!assistReview) propose({ files }) },
    ask(prompt: string) {
      if (privateText.test(prompt)) return append("error", "Remove credentials before submitting a task.")
      if (busy || proposal || assistReview || assist.current || status !== "ready") return
      const task = prompt.trimStart()
      if (/^\/assist(?:\s|$)/.test(task)) {
        const snapshot = reviewSnapshot(task.slice(7), file ?? sourceFile, transcript)
        if (!validPrompt(snapshot.request)) return append("error", "Use /assist followed by a task of up to 3,000 characters without credentials.")
        setAssistReview(snapshot)
        return
      }
      if (/^\/local(?:\s|$)/.test(task)) {
        append("user", prompt)
        void generate(task.slice(6).trim())
        return
      }
      const action = planTask(prompt, transcript, file)
      append("user", "files" in action ? "Prepare " + action.files.map(f => f.path).join(", ") : prompt)
      if ("advice" in action) append("assistant", action.advice)
      else if ("read" in action) read(action.read)
      else propose(action)
    },
    decide(approve: boolean) {
      if (!proposal) return
      staged.current = approve ? proposal.files : undefined
      send({ type: approve ? "approve" : "reject", id: proposal.id })
      setProposal(null)
      setBusy(approve)
      if (!approve) { staged.current = undefined; append("assistant", "Rejected. Nothing ran.") }
    },
  }
}
