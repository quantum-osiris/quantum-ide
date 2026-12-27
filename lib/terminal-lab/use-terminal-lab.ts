"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { AssistError, browserAssist } from "./browser-assist"
import { privateText } from "./research"
import { planTask, receipt, teachAfter, teachBefore, type Exit, type LabFile } from "./copilot"

type Status = "connecting" | "ready" | "error" | "closed"
type Proposal = { id: string; command: string; files?: LabFile[] }
type Message = { id: string; role: "user" | "assistant" | "error" | "output"; text: string; receipt?: string }
type Frame = { type: "ready" | "closed" } | { type: "error"; message: string }
  | { type: "file" } & LabFile | { type: "pty"; data: string }
  | { type: "proposal" | "start" } & Proposal
  | { type: "output"; stream: "stdout" | "stderr"; id: string; data: string }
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
  const assist = useRef<AbortController | null>(null)
  const seq = useRef(0)
  const size = useRef({ cols: 90, rows: 28 })
  const staged = useRef<LabFile[] | undefined>(undefined)
  const channel = useRef<{ ws?: WebSocket; session?: string } | null>(null)

  const append = useCallback((role: Message["role"], text: string, receipt?: string) => {
    const entry = { id: String(++seq.current), role, text, receipt }
    setMessages(prev => [...prev.slice(-99), entry])
  }, [])
  const close = useCallback(() => {
    assist.current?.abort()
    assist.current = null
    const active = channel.current
    channel.current = null
    if (active?.ws?.readyState === WebSocket.OPEN) active.ws.send('{"type":"close"}')
    active?.ws?.close()
    if (active?.session) release(active.session)
    staged.current = undefined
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
          case "pty":
            onData(frame.data)
            setTranscript(t => (t + plain(frame.data)).slice(-4096))
            break
          case "proposal":
            setProposal({ id: frame.id, command: frame.command, files: frame.files })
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
            append("output", frame.stream + " · " + text)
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
  function propose(action: { command: string } | { files: LabFile[] }) {
    if (busy || proposal || assist.current || status !== "ready") return
    if ("files" in action && action.files.some(f => privateText.test(f.content))) return append("error", "Remove credentials before staging files.")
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
    append("assistant", "Browser model request cancelled.")
  }
  async function generate(request: string) {
    const job = new AbortController()
    assist.current = job
    setBusy(true)
    const timer = setTimeout(() => {
      if (assist.current !== job) return
      interrupt()
      append("error", "Browser model timed out.")
    }, 60000)
    try {
      const result = await browserAssist(request, file ?? sourceFile, transcript, job.signal)
      // A disconnect, manual stop or newer session invalidates all previous answers.
      if (assist.current !== job) return
      assist.current = null
      setBusy(false)
      if ("advice" in result) append("assistant", "[ASSERTED] Browser model · " + result.advice)
      else {
        append("assistant", "[ASSERTED] Browser model suggestion. Review any proposed changes carefully.")
        propose(result)
      }
    } catch (error) {
      if (assist.current !== job) return
      assist.current = null
      setBusy(false)
      append("error", error instanceof AssistError ? error.message : "Browser model failed. No action was submitted.")
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    status, message, connect, close, input, resize, interrupt,
    messages, file, transcript, busy, read, proposal, teach,
    setTeach(value: boolean) { teaching.current = value; changeTeach(value) },
    stage(files: LabFile[]) { propose({ files }) },
    ask(prompt: string) {
      if (privateText.test(prompt)) return append("error", "Remove credentials before submitting a task.")
      if (busy || proposal || assist.current || status !== "ready") return
      if (/^\/assist(?:\s|$)/.test(prompt.trimStart())) {
        append("user", prompt)
        void generate(prompt.trimStart().slice(7).trim())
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
