"use client"

import { createContext, useContext, useState, type ReactNode } from "react"
import dynamic from "next/dynamic"
import { Cpu } from "lucide-react"
import type { NativeResult } from "@/lib/horus/native-client"
import type { CompileResult } from "@/lib/quantum/engine"
import type { NoiseKey } from "@/lib/quantum/assist-noise"

const NativeDialog = dynamic(() => import("./native-compiler-dialog"), { ssr: false })

export type NativeMode = NativeResult["mode"]
export function nativeCommand(mode: NativeMode) {
  if (mode === "refine") return "adaptive threshold"
  return mode === "noisy" ? "noisy stim" : mode === "adaptive" ? "adaptive qir" : mode
}
export type NativeTurn = { mode: NativeMode; tier: "[SIM]" | "[DRY-RUN]"; text: string; receipt: string }
type Review = (mode: NativeMode, onResult?: (turn: NativeTurn) => void) => void
type BufferSnapshot = { source: string; filename: string; bufferId: string; shots: number; seed: number; noiseKey: NoiseKey; scope: string }
export type ReviewRequest = BufferSnapshot & { mode: NativeMode; compiled: CompileResult | null; onResult?: (turn: NativeTurn) => void }

const Compiler = createContext<Review | null>(null)
export const useNativeCompiler = () => useContext(Compiler)

// All entry points review the same immutable Workbench buffer, including when a
// different file is open in the Linux guest. Never infer inputs from the PTY.
export function NativeCompiler({ children, circuit, compileForReview, ...buffer }: BufferSnapshot & {
  children: ReactNode
  circuit: boolean
  compileForReview(source: string): CompileResult | null
}) {
  const [request, setRequest] = useState<ReviewRequest | null>(null)
  const review: Review = (mode, onResult) => setRequest({ ...buffer, mode, onResult, compiled: compileForReview(buffer.source) })
  const current = request && circuit && request.source === buffer.source && request.bufferId === buffer.bufferId &&
    request.filename === buffer.filename && request.scope === buffer.scope && request.shots === buffer.shots &&
    request.seed === buffer.seed && request.noiseKey === buffer.noiseKey
  // Discard a stale review synchronously. Returning to the old source must not reopen it.
  if (request && !current) setRequest(null)

  return <Compiler.Provider value={circuit ? review : null}>
    {children}
    {current && <NativeDialog request={request} dismiss={() => setRequest(null)} />}
  </Compiler.Provider>
}

export function NativeLauncher() {
  const review = useNativeCompiler()
  return <button type="button" data-testid="native-open" className="wb-save wb-compiler" aria-haspopup="dialog"
    title="Circuit compiler · QIR, Stim and statevector" aria-label="Compiler for QIR, Stim and statevector" disabled={!review}
    onClick={() => review?.("verify")}>
    <Cpu size={15} aria-hidden /><span>Compiler</span>
  </button>
}
