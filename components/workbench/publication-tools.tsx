"use client"

import { useState } from "react"
import dynamic from "next/dynamic"
import { Files } from "lucide-react"
import type { Scope } from "@/lib/horus/studio-history"
import type { SimulationMode, SimulationResult } from "@/lib/quantum/engine"
import type { CloudProjectItem } from "./workbench-catalog"

export interface PublicationProps {
  source: string
  filename: string
  result: SimulationResult | null
  shots: number
  seed: number
  noiseKey: "ideal" | "heron" | "qccd"
  mode?: SimulationMode
  scope?: Scope | null
  projects: CloudProjectItem[]
}

const PublicationDialog = dynamic(() => import("./publication-dialog"))

export function PublicationTools(props: PublicationProps) {
  const [open, setOpen] = useState(false)
  const { scope, filename, shots, seed, mode, noiseKey } = props
  const label = "Research exports and benchmark comparison"
  return <>
    <button type="button" title={label} aria-label={label} aria-haspopup="dialog" className="wb-save"
      data-testid="publication-tools" onClick={() => setOpen(true)}>
      <Files size={15} aria-hidden /><span>Research</span>
    </button>
    {open && <PublicationDialog key={JSON.stringify([scope?.owner, scope?.orgId, scope?.workspaceId, filename, shots, seed, mode, noiseKey])}
      {...props} dismiss={() => setOpen(false)} />}
  </>
}
