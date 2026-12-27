"use client"

import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react"
import type { Terminal } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"

export type TerminalScreenHandle = {
  write: (chunk: string) => void
  focus: () => void
  clear: () => void
  reset: () => void
}

type Props = {
  ref: Ref<TerminalScreenHandle>
  ready: boolean
  input: (data: string) => void
  resize: (cols: number, rows: number) => void
}

/** Keep the renderer alive across views. No replay to disk or browser storage. */
export function TerminalScreen({ ref, ready, input, resize }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const current = useRef<Terminal | null>(null)
  const waiting = useRef("")
  const callbacks = useRef({ input, resize, ready })
  const [failed, setFailed] = useState(false)

  useImperativeHandle(ref, () => ({
    write: data => {
      if (current.current) current.current.write(data)
      else waiting.current = (waiting.current + data).slice(-128 * 1024)
    },
    clear: () => current.current?.clear(),
    focus: () => current.current?.focus(),
    reset: () => {
      waiting.current = ""
      current.current?.reset()
    },
  }), [])

  // Don't steal focus if someone has started a Copilot draft during startup.
  function focusOnConnect(term: Terminal) {
    const focused = document.activeElement
    if (focused === document.body || focused?.tagName === "DIALOG") term.focus()
  }

  useLayoutEffect(() => {
    const becameReady = ready && !callbacks.current.ready
    callbacks.current = { input, resize, ready }
    const term = current.current
    if (term) {
      term.options.disableStdin = !ready
      if (becameReady) {
        resize(term.cols, term.rows)
        focusOnConnect(term)
      }
    }
  }, [input, ready, resize])

  useEffect(() => {
    const target = host.current
    if (!target) return
    let disposed = false
    let frame = 0
    let observer: ResizeObserver | undefined
    void Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]).then(([{ Terminal }, { FitAddon }]) => {
      if (disposed) return
      const term = new Terminal({
        fontFamily: (getComputedStyle(target).getPropertyValue("--font-ibm-plex-mono").trim() || "ui-monospace") + ", monospace",
        fontSize: 14, lineHeight: 1.35, scrollback: 1800, cursorWidth: 2, cursorStyle: "bar",
        cursorBlink: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        disableStdin: !callbacks.current.ready, screenReaderMode: true,
        theme: {
          background: "#0c1523", foreground: "#e4eef7", cursor: "#65ddd8",
          selectionBackground: "#34516c", black: "#253447", brightBlack: "#8194ac",
          blue: "#82b9ff", magenta: "#d8aaff", yellow: "#ffd794", green: "#70ddad",
          red: "#ff8596", cyan: "#67dedf", white: "#e4eef7",
        },
        minimumContrastRatio: 4.5,
      })
      current.current = term
      const fit = new FitAddon()
      term.loadAddon(fit)
      // Terminal output cannot request a system clipboard operation or open a link.
      term.parser.registerOscHandler(52, () => true)
      term.parser.registerOscHandler(8, () => true)
      term.open(target)
      term.textarea?.setAttribute("aria-label", "Linux shell input")
      term.textarea?.setAttribute("aria-keyshortcuts", "F6")
      if (callbacks.current.ready) focusOnConnect(term)
      term.onData(data => { if (callbacks.current.ready) callbacks.current.input(data) })
      term.onResize(({ cols, rows }) => { if (callbacks.current.ready) callbacks.current.resize(cols, rows) })
      const measure = () => {
        if (disposed || !target.clientWidth || !target.clientHeight) return
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
          if (!disposed && target.clientWidth && target.clientHeight) fit.fit()
        })
      }
      observer = new ResizeObserver(measure)
      observer.observe(target)
      measure()
      void document.fonts.ready.then(measure)
      if (waiting.current) term.write(waiting.current)
      waiting.current = ""
    }).catch(() => { if (!disposed) setFailed(true) })

    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      observer?.disconnect()
      current.current?.dispose()
      current.current = null
    }
  }, [])

  return (
    <div className="tl-screen" data-testid="terminal-screen">
      <div ref={host} className="tl-screen-mount" />
      {failed && <p role="alert">The terminal renderer could not load. Close this session and try again.</p>}
    </div>
  )
}
