"use client"

import { useState } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Code2,
  Puzzle,
  Layers,
  ArrowRight,
  Terminal,
  Workflow,
  FolderTree,
  Bug,
  Palette,
  Boxes,
  Sparkles,
  BookOpen,
  MessageSquare,
  ChevronRight,
  Zap,
  BarChart3,
  GitBranch,
  Plug,
  Eye,
  Users,
  Search,
  FileCode,
  RefreshCw,
  Dna,
} from "lucide-react"
import type React from "react"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

interface CapabilityFeature {
  title: string
  description: string
  href: string
  icon: React.ComponentType<{ className?: string }>
  highlights: string[]
  status: "Implemented & tested" | "Implemented — local Quantum Agent Lab required" | "Simulated only" | "Planned"
}

interface CapabilityCategory {
  title: string
  description: string
  icon: React.ComponentType<{ className?: string }>
  features: CapabilityFeature[]
}

const capabilityCategories: Record<string, CapabilityCategory> = {
  "core-ide": {
    title: "Core IDE",
    description: "Editor, notebook and workspace surfaces backed by the local Quantum Agent Lab service and the repo test suite.",
    icon: Code2,
    features: [
      {
        title: "DNA-Lang Editor",
        description:
          "Project files with revision-guarded saves, real dnalang v0.4.0 compilation, seeded Aer simulation and SHA-256 run receipts. On a hosted deployment the backend fails closed as UNAVAILABLE until a hosted Quantum Agent Lab backend exists.",
        href: "/ide-platform/editor",
        icon: FileCode,
        highlights: ["dnalang 0.4.0 compiler", "SIMULATED-labelled runs", "hash-chained receipts", "fail-closed auth"],
        status: "Implemented — local Quantum Agent Lab required",
      },
      {
        title: "DNA-Lang Notebook",
        description:
          "Executable notebook cells with stored revisions, governed runs and provenance-linked results.",
        href: "/dna-notebook",
        icon: BookOpen,
        highlights: ["cell-level runs", "stored revisions", "provenance receipts"],
        status: "Implemented — local Quantum Agent Lab required",
      },
      {
        title: "Read-only Terminal",
        description:
          "Allow-listed, read-only Quantum Agent Lab workbench commands; no hardware submission, no free-form shell.",
        href: "/ide-platform/terminal",
        icon: Terminal,
        highlights: ["allow-listed verbs", "no hardware submit", "sample output marked"],
        status: "Implemented & tested",
      },
      {
        title: "Mission Control",
        description: "Task and project tracking with hash-chained, verifiable receipts.",
        href: "/mission-control",
        icon: Workflow,
        highlights: ["receipt chains", "verifiable status"],
        status: "Implemented & tested",
      },
    ],
  },
  quantum: {
    title: "Quantum Engine & Verification",
    description: "Compilation, simulation and receipt verification. Everything here is simulator-labelled unless a live provider returns a job ID.",
    icon: Zap,
    features: [
      {
        title: "Circuit Compiler & Simulator API",
        description:
          "POST /api/quantum/run compiles DNA-Lang/OpenQASM-style sources and returns seeded shot counts from a statevector engine, always labelled SIMULATED.",
        href: "/dna-lang",
        icon: Zap,
        highlights: ["seeded counts", "SIMULATED label", "bounded qubits/shots"],
        status: "Simulated only",
      },
      {
        title: "PQA Receipt Verification",
        description:
          "POST /api/pqa/verify checks canonical-JSON SHA-256 digests and receipt membership in the connected ledger; missing, malformed or tampered evidence returns verified:false.",
        href: "/verify",
        icon: Eye,
        highlights: ["fail-closed", "digest + ledger check", "no scientific-validity claim"],
        status: "Implemented & tested",
      },
      {
        title: "Hardware / QPU submission",
        description:
          "Not available: no QPU job is submitted from the IDE. Requires a separately approved job manifest.",
        href: "/quantum-hardware",
        icon: Plug,
        highlights: ["no live QPU calls"],
        status: "Planned",
      },
    ],
  },
  automation: {
    title: "Council, CI, Plugins & SDK",
    description:
      "Autonomous multi-agent councils (AURA/AIDEN/IRIS), GitHub PR Quantum CI, HMAC tenant webhooks, distributed worker queues, sandboxed plugins, and TypeScript/Python SDKs.",
    icon: Workflow,
    features: [
      {
        title: "Autonomous Quantum Agent Lab Council",
        description:
          "POST /api/osiris/council runs bounded AURA → AIDEN → IRIS loops with Tier 3 token-budget approval gates, private Realtime turn streaming, and zero autonomous file writes.",
        href: "/mission-control",
        icon: Workflow,
        highlights: ["Tier 3 approval", "IRIS adversarial audit", "hard budget cap"],
        status: "Implemented & tested",
      },
      {
        title: "GitHub PR Quantum CI Bot",
        description:
          "POST /api/osiris/webhooks/github verifies X-Hub-Signature-256, compiles and simulates modified .dna/.qasm files, and upserts sticky PR verification tables with /verify/[id] links.",
        href: "/verify",
        icon: GitBranch,
        highlights: ["HMAC-SHA256 verified", "sticky PR comment", "quota neutral guard"],
        status: "Implemented & tested",
      },
      {
        title: "Webhooks, Worker Queue & Plugins",
        description:
          "Configure HMAC-signed tenant webhooks (/api/osiris/webhooks), enqueue long-running CLI sweeps (/api/osiris/cli/queue), and register zero-network WASM/container plugins (/api/osiris/plugins).",
        href: "/ide-platform/settings",
        icon: Plug,
        highlights: ["HMAC webhooks", "async queue RPC", "allow_network=false"],
        status: "Implemented & tested",
      },
      {
        title: "Multi-QPU Benchmark Matrix",
        description:
          "Compare noiseless, depolarizing, Heron r2, and QCCD simulator profiles alongside honest static QPU cost estimates with CSV export.",
        href: "/ide-platform/terminal",
        icon: BarChart3,
        highlights: ["SIMULATED vs STATIC_ESTIMATE", "CSV export", "zero retired backends"],
        status: "Implemented & tested",
      },
      {
        title: "Live Package Marketplace",
        description:
          "Publish verified DNA-Lang & OpenQASM 3.0 packages with Zenodo DOIs and fork them directly into RLS-isolated workspaces.",
        href: "/ide-platform/marketplace",
        icon: Puzzle,
        highlights: ["verified badge", "one-click fork", "org/public RLS"],
        status: "Implemented & tested",
      },
    ],
  },
}

export default function CapabilitiesPage() {
  const [activeTab, setActiveTab] = useState("core-ide")

  return (
    <div className="min-h-screen bg-background py-12 px-4 sm:px-6">
      <div className="max-w-[1200px] mx-auto">
        {/* Header */}
        <div className="text-center mb-12">
          <Badge className="bg-primary/10 text-primary border-primary/20 mb-4 inline-flex items-center gap-1">
            <Layers className="h-3 w-3" />
            Platform Capabilities
          </Badge>
          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold mb-4">
            Shipped Capabilities
          </h1>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            Every entry below links to a working route and is backed by the repository test suite. Each carries an
            honest status — simulated results are labelled SIMULATED, and anything not shipped is marked Planned.
          </p>
        </div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="flex flex-wrap justify-center gap-2 h-auto bg-transparent mb-8">
            {Object.entries(capabilityCategories).map(([key, category]) => (
              <TabsTrigger
                key={key}
                value={key}
                className="data-[state=active]:bg-primary data-[state=active]:text-primary-foreground px-4 py-2 rounded-full flex items-center gap-2 transition-colors"
              >
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span>
                        <category.icon className="h-4 w-4" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>{category.title}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <span className="hidden sm:inline">{category.title}</span>
              </TabsTrigger>
            ))}
          </TabsList>

          {Object.entries(capabilityCategories).map(([key, category]) => (
            <TabsContent key={key} value={key}>
              <div className="mb-8">
                <h2 className="text-2xl font-bold mb-2">{category.title}</h2>
                <p className="text-muted-foreground">{category.description}</p>
              </div>

              <div className="grid sm:grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {category.features.map((feature) => (
                  <Card
                    key={feature.title}
                    className="p-6 hover:border-primary/50 transition-all duration-300 group cursor-pointer"
                  >
                    <div className="flex items-start gap-4">
                      <div className="p-3 rounded-xl bg-primary/10 text-primary shrink-0 group-hover:bg-primary group-hover:text-primary-foreground transition-colors flex items-center justify-center">
                        <feature.icon className="h-6 w-6" />
                      </div>
                      <div className="flex-1">
                        <h3 className="text-lg font-semibold mb-2 group-hover:text-primary transition-colors">
                          {feature.title}
                        </h3>
                        <Badge variant="outline" className="mb-2 text-xs">
                          {feature.status}
                        </Badge>
                        <p className="text-sm text-muted-foreground mb-4">{feature.description}</p>
                        <div className="flex flex-wrap gap-2 mb-4">
                          {feature.highlights.map((highlight) => (
                            <TooltipProvider key={highlight}>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Badge variant="secondary" className="text-xs cursor-default">
                                    {highlight}
                                  </Badge>
                                </TooltipTrigger>
                                <TooltipContent>{highlight}</TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          ))}
                        </div>
                        <Link href={feature.href}>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1 -ml-2 flex items-center justify-start"
                          >
                            Learn More <ChevronRight className="h-4 w-4" />
                          </Button>
                        </Link>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </TabsContent>
          ))}
        </Tabs>

        {/* @osiris/sdk Quickstart */}
        <section className="mt-14 rounded-xl border border-border bg-card/60 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xl font-bold">@osiris/sdk — TypeScript &amp; Python Quickstart</h2>
              <p className="text-sm text-muted-foreground">
                Authenticate with a tenant Bearer token to run benchmarks, enqueue governed CLI jobs, search Research
                Radar, or verify public cryptographic proofs in under 15 lines.
              </p>
            </div>
            <Badge variant="outline" className="font-mono text-xs">
              sdk/ts/osiris-sdk.ts · sdk/python/osiris_sdk.py
            </Badge>
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <div className="text-xs font-mono text-cyan-400">TypeScript (zero dependencies)</div>
              <pre className="rounded-lg border border-border bg-background p-3 text-xs font-mono overflow-x-auto">{`import { OsirisClient } from "./sdk/ts/osiris-sdk"

const client = new OsirisClient({
  baseUrl: "https://www.quantumagentlab.com",
  token: process.env.OSIRIS_API_TOKEN,
  orgId: process.env.OSIRIS_ORG_ID,
})

const matrix = await client.runBenchmark({
  source: 'OPENQASM 3.0; qubit[2] q; h q[0]; cx q[0], q[1];',
  backends: ["statevector", "heron_r2", "ibm_fez"],
})
console.log(matrix.results)`}</pre>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs font-mono text-emerald-400">Python (stdlib urllib, Jupyter / Termux ready)</div>
              <pre className="rounded-lg border border-border bg-background p-3 text-xs font-mono overflow-x-auto">{`from sdk.python.osiris_sdk import OsirisClient

client = OsirisClient(token=os.environ["OSIRIS_API_TOKEN"], org_id=ORG_ID)
matrix = client.run_benchmark(
    source="OPENQASM 3.0; qubit[2] q; h q[0]; cx q[0], q[1];",
    backends=["statevector", "qccd", "ibm_fez"],
)
proof = client.get_public_proof(DISPOSITION_ID)
print(matrix["sourceSha256"], proof["proofDigest"])`}</pre>
            </div>
          </div>
        </section>

        {/* CTA */}
        <div className="text-center mt-16 py-12 border-t border-border">
          <h2 className="text-2xl font-bold mb-4">Ready to Try the Workbench?</h2>
          <p className="text-muted-foreground mb-6">
            Launch the IDE platform — compiler and simulator features require a connected local Quantum Agent Lab service.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link href="/ide-platform">
              <Button size="lg" className="gap-2 flex items-center justify-center">
                <Dna className="h-4 w-4" />
                Launch IDE Platform
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
