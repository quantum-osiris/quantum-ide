"use client"

import { useRef, useState } from "react"
import { verifyReceiptText } from "@/lib/bluequbit/receipt"

export function BlueQubitReceiptCheck() {
  const generation = useRef(0)
  const [result, setResult] = useState<"idle"|"checking"|"ok"|"invalid"|"large">("idle")

  async function inspect(file?: File) {
    const current = ++generation.current
    if (!file) return setResult("idle")
    if (file.size > 1_048_576) return setResult("large")
    setResult("checking")
    try {
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      if (current === generation.current) setResult(verifyReceiptText(raw) ? "ok" : "invalid")
    } catch {
      if (current === generation.current) setResult("invalid")
    }
  }

  return (
    <details id="bluequbit" className="mt-5 rounded-xl border border-cyan-800/60 bg-slate-950 p-4 text-sm text-slate-200">
      <summary className="cursor-pointer font-medium text-cyan-200">Check a BlueQubit CPU receipt locally</summary>
      <p className="my-3 leading-relaxed">
        Select a private JSON export to recompile its source and check counts, hashes and the recorded comparison.
        This check runs in your browser. It cannot authenticate a provider job or prove a scientific result.
      </p>
      <label className="grid gap-2 text-xs text-slate-300">
        CPU receipt · JSON up to 1 MiB
        <input type="file" accept=".json,application/json"
          className="min-h-11 min-w-0 max-w-full file:mr-3 file:rounded-md file:bg-cyan-200 file:px-3 file:py-2 file:text-slate-950"
          onChange={event => void inspect(event.currentTarget.files?.[0])} />
      </label>
      <p role="status" className={result === "ok" ? "text-emerald-300" : "text-amber-200"}>
        {result === "checking" && "Checking receipt…"}
        {result === "ok" && "Receipt is internally consistent. Check the agreement field separately."}
        {result === "large" && "Choose a file no larger than 1 MiB."}
        {result === "invalid" && "Could not validate this file. Use the original BlueQubit CPU receipt export."}
      </p>
    </details>
  )
}
