"use client"

import dynamic from "next/dynamic"
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react"
import {
  ArrowDown, ArrowUp, ArrowUpRight, BookOpen, ChevronsRight, ChevronDown, CodeXml,
  Columns2, Download, Eraser, FileCode2, GraduationCap, LoaderCircle, MessageSquare,
  RefreshCw, SendHorizontal, ShieldCheck, Sparkles, Square, Terminal, X,
} from "lucide-react"
import { teachBefore } from "@/lib/terminal-lab/copilot"
import { useTerminalLab } from "@/lib/terminal-lab/use-terminal-lab"
import { TerminalScreen, type TerminalScreenHandle } from "./terminal-lab-screen"
import { downloadText, TerminalEditor, type LabFile } from "./terminal-lab-editor"
import "./terminal-lab.css"

const TerminalResearch = dynamic(() => import("./terminal-research").then(module => module.TerminalResearch), {
  loading: () => <p className="tl-hint" role="status">Opening research tools…</p>,
})

const layouts = [
  { id: "terminal", label: "Terminal", icon: Terminal },
  { id: "copilot", label: "HORUS Copilot", icon: Sparkles },
  { id: "split", label: "Split", icon: Columns2 },
] as const
const tools = [
  { id: "tasks", label: "Tasks", icon: MessageSquare },
  { id: "code", label: "Code", icon: CodeXml },
  { id: "research", label: "Research", icon: BookOpen },
] as const

type Layout = typeof layouts[number]["id"]
type Tool = typeof tools[number]["id"]
type Lab = ReturnType<typeof useTerminalLab>
type Props = { source: string; filename: string; onClose: () => void }

function moveTab(event: KeyboardEvent<HTMLButtonElement>, position: number) {
  const list = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  if (!list?.length) return
  const next = {
    Home: 0, End: list.length - 1, ArrowLeft: (position - 1 + list.length) % list.length, ArrowRight: (position + 1) % list.length,
  }[event.key]
  if (next == null) return
  event.preventDefault()
  list[next].focus()
  list[next].click()
}

function Review({ proposal, decide, teach }: Pick<Lab, "decide" | "teach"> & { proposal: NonNullable<Lab["proposal"]> }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [proposal.id])
  return (
    <section className="tl-review" aria-label="Review proposed action" data-testid="terminal-approval">
      <div className="tl-history">
        <h3 ref={heading} tabIndex={-1}><ShieldCheck size={18} />Review before running</h3>
        <p>Review this action in <code>/workspace</code>. Approval expires in 90 seconds.</p>
        {proposal.command && <pre>{proposal.command}</pre>}
        {teach && <p className="tl-teaching">{teachBefore(proposal.command)}</p>}
        {proposal.files?.map(file => <details key={file.path} open>
          <summary>{file.path}</summary>
          <pre>{file.content || "(Empty file)"}</pre>
        </details>)}
      </div>
      <div className="tl-row tl-wrap tl-choices">
        <button type="button" className="tl-btn" onClick={() => decide(false)}>Reject</button>
        <button type="button" className="tl-btn tl-primary" onClick={() => decide(true)}>Approve once</button>
      </div>
    </section>
  )
}

function TaskPane({ lab, filename, show, visible }: {
  lab: Lab; filename: string; show: (tool: Tool) => void; visible: boolean
}) {
  const [draft, setDraft] = useState("")
  const input = useRef<HTMLTextAreaElement>(null)
  const history = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const tail = useRef<HTMLPreElement>(null)
  const disabled = lab.status !== "ready" || lab.busy || !!lab.proposal
  useEffect(() => {
    const scroll = history.current
    if (visible && follow.current && scroll) scroll.scrollTop = scroll.scrollHeight
  }, [lab.messages, visible])
  useEffect(() => {
    if (tail.current && visible) tail.current.scrollTop = tail.current.scrollHeight
  }, [lab.transcript, visible])

  function send(value: string) {
    if (!value.trim() || disabled) return
    follow.current = true
    lab.ask(value)
    setDraft("")
    input.current?.focus()
  }
  return (
    <>
      <div className="tl-mode tl-row">
        <button className="tl-btn" aria-pressed={lab.teach} type="button" onClick={() => lab.setTeach(!lab.teach)}>
          <GraduationCap size={17} />Explain &amp; Teach
          <span className="tl-switch" aria-hidden />
        </button>
        <span className="tl-hint tl-push">{lab.teach ? "Step by step" : "Direct"}</span>
      </div>
      <div ref={history} className="tl-history" data-testid="terminal-task-history" role="log"
        aria-label="HORUS task activity" aria-relevant="additions" onScroll={event => {
          const el = event.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 42
        }}>
        {!lab.messages.length && <div className="tl-welcome">
          <h3><Sparkles size={17} />Work with HORUS</h3>
          <p>{lab.teach ? "See what each command does and how to interpret its output." : "Run diagnostics, work on files or prepare a paper from Zenodo records."}</p>
          <div className="tl-shortcuts">
            <button type="button" disabled={disabled} onClick={() => send("/run horus --version")}>
              <Terminal size={17} /><span>Check HORUS<small>horus --version</small></span><ArrowUpRight size={15} />
            </button>
            <button type="button" onClick={() => show("code")}>
              <FileCode2 size={17} /><span>Open a copy of the source<small>{filename}</small></span><ArrowUpRight size={15} />
            </button>
            <button type="button" onClick={() => show("research")}>
              <BookOpen size={17} /><span>Find and cite research<small>Zenodo · Markdown · LaTeX</small></span><ArrowUpRight size={15} />
            </button>
          </div>
          <p className="tl-hint">Use <code>/assist</code> before a task to ask an installed browser model about the current file and recent output. No downloads or cloud fallback.</p>
          <p className="tl-hint">Tasks share files with the shell. Each command starts in <code>/workspace</code> with fresh environment variables.</p>
        </div>}
        {lab.messages.map((msg, index) => <article className="tl-message" data-role={msg.role} key={msg.id}>
          <b>{({ user: "You", assistant: "HORUS", output: "Terminal", error: "Action stopped" })[msg.role]}</b>
          <pre>{msg.text}</pre>
          {msg.receipt && <button type="button" className="tl-btn" onClick={() => downloadText({
            path: "horus-run-" + (index + 1) + ".json", content: msg.receipt!,
          }, "application/json")}><Download size={15} />Download receipt</button>}
        </article>)}
        {lab.busy && !lab.proposal && <p className="tl-row tl-hint" role="status"><LoaderCircle className="tl-spin" size={14} />Working…</p>}
      </div>
      {lab.transcript && <details className="tl-context" onToggle={event => {
        if (event.currentTarget.open && tail.current) tail.current.scrollTop = tail.current.scrollHeight
      }}>
        <summary><ChevronsRight size={15} />Recent terminal output<ChevronDown className="tl-push" size={15} /></summary>
        <pre ref={tail}>{lab.transcript}</pre>
      </details>}
      <form className="tl-composer" onSubmit={event => { event.preventDefault(); send(draft) }}>
        {/^\/assist(?:\s|$)/.test(draft.trimStart()) && <p className="tl-hint tl-truncate">
          Browser model · {lab.file?.path ?? filename} · recent output
        </p>}
        <textarea ref={input} value={draft} aria-label="Ask HORUS Copilot" spellCheck={false} autoComplete="off"
          rows={2} placeholder="Describe a task or type /run command" onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send(draft)
            }
          }} />
        <div className="tl-row">
          <span className="tl-hint">Shift + Enter for a new line</span>
          {lab.busy
            ? <button type="button" className="tl-btn tl-push" onClick={lab.interrupt}><Square size={14} />Stop</button>
            : <button type="submit" className="tl-btn tl-primary tl-push" disabled={disabled || !draft.trim()}
              aria-label="Submit task" title="Submit task"><SendHorizontal size={16} /></button>}
        </div>
      </form>
    </>
  )
}

/** The same terminal and task session serve both focused views and the split view. */
export function TerminalLab({ source, filename, onClose }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const term = useRef<TerminalScreenHandle>(null)
  const onData = useCallback((data: string) => term.current?.write(data), [])
  const lab = useTerminalLab({ onData, sourceFile: { path: filename, content: source } })
  const [chosen, setChosen] = useState<Layout | null>(null)
  const [narrow, setNarrow] = useState(false)
  const [tool, setTool] = useState<Tool>("tasks")
  const [researchOpened, setResearchOpened] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [researchDirty, setResearchDirty] = useState(false)
  const uid = useId()
  const layout = chosen ?? (narrow ? "terminal" : "split")
  const connected = lab.status === "ready"
  const opening = lab.status === "connecting"
  const ended = !connected && !opening
  const active = dirty || researchDirty || connected || lab.busy || !!lab.proposal

  useEffect(() => {
    const box = root.current
    if (!box) return
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 760))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!active) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [active])

  function leave() {
    if (active && !window.confirm("End this session? Unsaved drafts and sandbox files will be lost. Download anything you want to keep first.")) return
    lab.close()
    onClose()
  }
  function show(next: Tool) {
    if (next === "research") setResearchOpened(true)
    setTool(next)
  }
  function stage(files: LabFile[]) {
    show("tasks")
    lab.stage(files)
  }
  function select(key: Layout, pointer: boolean) {
    setChosen(key)
    if (key === "terminal" && pointer && connected) requestAnimationFrame(() => term.current?.focus())
  }
  function keypress(data: string) {
    term.current?.focus()
    lab.input(data)
  }
  return (
    <div className="terminal-lab" ref={root} data-testid="terminal-lab" data-layout={layout}
      onKeyDownCapture={event => {
        // The PTY needs Tab for completion. F6 returns keyboard users to the tabs.
        if (event.key === "F6") {
          event.preventDefault()
          event.stopPropagation()
          root.current?.querySelector<HTMLButtonElement>('.tl-nav [aria-selected="true"]')?.focus()
        }
      }}
      onKeyDown={event => event.stopPropagation()}>
      <header className="tl-nav">
        <div className="tl-tabs" role="tablist" aria-label="Workspace view">
          {layouts.map(({ id, label, icon: Icon }, i) => <button type="button" key={id} role="tab" id={uid + id}
            aria-controls={uid + "panel"} tabIndex={layout === id ? 0 : -1} aria-selected={layout === id}
            onClick={event => select(id, event.detail > 0)} onKeyDown={event => moveTab(event, i)}>
            <Icon size={16} />{label}
            {id === "copilot" && lab.proposal && <span className="tl-pending" aria-label="Approval pending" />}
          </button>)}
        </div>
        <span className="tl-state tl-push" role="status" data-status={lab.status}>
          <span aria-hidden />
          {({ connecting: "Connecting", ready: "Connected", closed: "Closed", error: "Unavailable" })[lab.status]}
        </span>
        <button type="button" onClick={leave} aria-label="Close terminal workspace" title="Close terminal workspace"
          data-testid="close-terminal-lab" className="tl-btn tl-close"><X size={17} /></button>
      </header>
      {ended && <div className="tl-row tl-wrap tl-banner" role="alert">
        <span>{lab.message || "The Linux session ended."}</span>
        <button type="button" className="tl-btn" onClick={() => { term.current?.reset(); lab.connect() }}>
          <RefreshCw size={14} />New session
        </button>
      </div>}
      <div role="tabpanel" className="tl-panes" id={uid + "panel"} aria-labelledby={uid + layout}>
        <section className="tl-shell" aria-label="Linux terminal" hidden={layout === "copilot"}>
          <div className="tl-row tl-shellbar">
            <Terminal size={16} /><strong>bash</strong><code>/workspace</code>
            <button className="tl-btn tl-push" type="button" title="Clear scrollback" aria-label="Clear scrollback"
              onClick={() => term.current?.clear()}><Eraser size={15} /></button>
            <button className="tl-btn" type="button" disabled={!connected}
              onClick={lab.interrupt} title="Interrupt active process (Ctrl+C)"><Square size={13} />Interrupt</button>
          </div>
          <div className="tl-emulator">
            <TerminalScreen ref={term} ready={connected} input={lab.input} resize={lab.resize} />
            {opening && <div className="tl-start" role="status">
              <LoaderCircle size={19} className="tl-spin" />{lab.message || "Preparing the Linux sandbox…"}
            </div>}
          </div>
          <div className="tl-row tl-shellfoot">
            <span className="tl-hint" title="Keep secrets out of the shell. Download files before leaving.">No secrets · 3 min idle · 15 min max</span>
            <span className="tl-hint tl-escape tl-push">F6 · Tabs</span>
            <div className="tl-row tl-keys tl-push">
              <button type="button" className="tl-btn" disabled={!connected} onClick={() => keypress("\t")}>Tab</button>
              <button type="button" className="tl-btn" aria-label="Up arrow" disabled={!connected} onClick={() => keypress("\x1b[A")}><ArrowUp size={15} /></button>
              <button type="button" className="tl-btn" aria-label="Down arrow" disabled={!connected} onClick={() => keypress("\x1b[B")}><ArrowDown size={15} /></button>
            </div>
          </div>
        </section>
        <section className="tl-copilot" aria-label="HORUS Copilot" hidden={layout === "terminal"}>
          <div className="tl-tabs tl-tools" role="tablist" aria-label="Copilot tools">
            {tools.map(({ id, label, icon: Icon }, i) => <button type="button" key={id} role="tab" id={uid + id}
              aria-controls={uid + id + "-panel"} tabIndex={tool === id ? 0 : -1} aria-selected={tool === id}
              disabled={!!lab.proposal} onClick={() => show(id)} onKeyDown={event => moveTab(event, i)}>
              <Icon size={15} />{label}
            </button>)}
          </div>
          {lab.proposal && <Review proposal={lab.proposal} decide={lab.decide} teach={lab.teach} />}
          <div className="tl-tool" role="tabpanel" id={uid + "tasks-panel"} aria-labelledby={uid + "tasks"}
            hidden={tool !== "tasks" || !!lab.proposal}>
            <TaskPane lab={lab} show={show} filename={filename}
              visible={tool === "tasks" && layout !== "terminal" && !lab.proposal} />
          </div>
          <div className="tl-tool tl-scroll" role="tabpanel" id={uid + "code-panel"} aria-labelledby={uid + "code"}
            hidden={tool !== "code" || !!lab.proposal}>
            <TerminalEditor source={source} filename={filename} read={lab.read} file={lab.file} stage={stage}
              run={command => { show("tasks"); lab.ask("/run " + command) }}
              onDirty={setDirty} blocked={!connected || lab.busy} />
          </div>
          <div className="tl-tool tl-scroll" role="tabpanel" id={uid + "research-panel"} aria-labelledby={uid + "research"}
            hidden={tool !== "research" || !!lab.proposal}>
            {researchOpened && <TerminalResearch onStage={stage} onDirty={setResearchDirty} stageDisabled={!connected || lab.busy} />}
          </div>
        </section>
      </div>
    </div>
  )
}
