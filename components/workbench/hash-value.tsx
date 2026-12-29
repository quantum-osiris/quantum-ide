"use client"

import { useEffect, useRef, useState } from "react"
import { Check, Copy } from "lucide-react"
import "./result-kind.css"

/** A shortened digest that never hides its value: the full text is the tooltip, the accessible name and the copy. */
export function HashValue({ label, value, title, chars = 8, className = "" }: {
  label: string
  value: string
  /** What the digest covers, shown above the full value. */
  title?: string
  chars?: number
  className?: string
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle")
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    let next: typeof state = "copied"
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      next = "failed"
    }
    setState(next)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setState("idle"), 1800)
  }

  return (
    <button type="button" className={`hash-value ${className}`} onClick={() => void copy()}
      title={`${title ? title + "\n" : ""}${value}\nClick to copy`} aria-label={`Copy ${label} SHA-256 ${value}`}>
      <span>{label}</span>
      <code>{value.slice(0, chars)}…</code>
      {state === "copied" ? <Check size={11} aria-hidden /> : <Copy size={11} aria-hidden />}
      <span role="status" className={state === "failed" ? "" : "sr-only"}>
        {state === "copied" ? "Copied" : state === "failed" ? "Copy blocked" : ""}
      </span>
    </button>
  )
}
