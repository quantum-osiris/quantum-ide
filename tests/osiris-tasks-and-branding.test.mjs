import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { DEFAULT_BRAND_CONFIG } from "../lib/brand/config.ts"
import {
  CURRENT_OPPORTUNITIES,
  QUANTUM_AGENT_LAB_BRAND,
  summarizeEvidenceKpi,
} from "../lib/brand/qal-canonical.ts"
import { compileSource, QUANTUM_TEMPLATES } from "../lib/quantum/engine.ts"
import { VERIFIED_EVIDENCE_LEDGER } from "../lib/quantum/workspace-data.ts"
import {
  createTask,
  executeTask,
  handleTaskRequest,
  routeProject,
  verifyExecutionArtifact,
} from "../lib/osiris/task-runtime.ts"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (rel) => readFileSync(path.join(repoRoot, rel), "utf8")

const BELL = QUANTUM_TEMPLATES.find((t) => t.id === "bell-2q").source

test("brand: canonical domain is quantumagentlab.com and product is Quantum Agent Lab", () => {
  assert.equal(DEFAULT_BRAND_CONFIG.domain, "quantumagentlab.com")
  assert.equal(DEFAULT_BRAND_CONFIG.productName, "Quantum Agent Lab")
  assert.equal(QUANTUM_AGENT_LAB_BRAND.apexDomain, "quantumagentlab.com")
  assert.equal(QUANTUM_AGENT_LAB_BRAND.canonicalDomain, "https://www.quantumagentlab.com")
  assert.doesNotMatch(read("lib/brand/config.ts"), /quantumosiris\.com/)
})

test("API copy uses current product names and retains compatibility identifiers", () => {
  const copilot = read("app/api/osiris/copilot/route.ts")
  assert.match(copilot, /You are HORUS, the quantum copilot in Quantum Agent Lab/)
  assert.match(copilot, /HORUS Copilot Session/)
  assert.match(copilot, /X-OSIRIS-Copilot-Source/)
  assert.match(read("app/api/osiris/council/route.ts"), /Quantum Agent Lab verification council/)
  for (const route of ["cli", "oauth/[provider]/start"]) {
    assert.match(read(`app/api/osiris/${route}/route.ts`), /Quantum Agent Lab workspace store/)
  }
  const mcp = read("app/api/mcp/route.ts")
  assert.match(mcp, /Quantum Agent Lab MCP endpoint/)
  assert.match(mcp, /Bearer realm="osiris-mcp"/)
})

test("copilot guidance reflects the Tier 1 boundary for versioned dna::}{::lang", () => {
  const source = "organism Demo { gene pair() on a, b { helix a; bond a, b; } genome { pair() @ [0, 1]; } }"
  assert.equal(compileSource(source).ok, true)
  const versioned = compileSource(`lang dna 0.5;\n${source}`)
  assert.equal(versioned.ok, false)
  assert.equal(versioned.programName, "UnsupportedDialect")
  assert.match(read("app/api/osiris/copilot/route.ts"), /Only exact research catalog sources qualify for versioned dna::}{::lang/)
})

test("opportunities: NSF 26-506 PESOSE replaces archived 24-606, with verified deadline note", () => {
  const nsf = CURRENT_OPPORTUNITIES.find((o) => o.id === "opp-nsf-pesose")
  assert.ok(nsf, "PESOSE opportunity present")
  assert.match(nsf.organization, /NSF 26-506/)
  assert.match(nsf.sourceUrl, /nsf26-506/)
  assert.match(nsf.nextAction, /2027-03-02/)
  assert.ok(!CURRENT_OPPORTUNITIES.some((o) => /pathways-enable-open-source-ecosystems-pose/.test(o.sourceUrl)), "no archived POSE URL remains")
  assert.ok(!/organization: "NSF Pathways to Enable Open-Source Ecosystems \(POSE\)"/.test(read("lib/quantum/workspace-data.ts")), "workspace data no longer lists POSE as the active program")
})

test("KPI summary is computed from the evidence ledger, not hardcoded", () => {
  const kpi = summarizeEvidenceKpi(VERIFIED_EVIDENCE_LEDGER)
  // HP-004 + QEC-001 + XTOP-005 + kingston null errata + 4 Dec-2026 Heron r2 records (704,512 + 368,640 + 36,864 + 61,440)
  assert.equal(kpi.hardwareQpuShots, 585728 + 393216 + 216000 + 60000 + 704512 + 368640 + 36864 + 61440)
  assert.equal(kpi.hardwareDoiCount, 8)
  assert.ok(kpi.simulatedShots >= 25600)
  assert.ok(kpi.quarantinedCount >= 1)
  assert.ok(!read("components/workbench/quantum-workspace.tsx").includes("978,944"), "stale hardcoded KPI removed")
})

test("next.config.mjs quarantines quantumosiris.com hosts with permanent redirects and serves no /archive redirects", async () => {
  const mod = await import("../next.config.mjs")
  const rules = await mod.default.redirects()
  const hostRule = rules.find((r) => Array.isArray(r.has) && r.has.some((h) => String(h.value).includes("quantumosiris")))
  assert.ok(hostRule, "host-conditioned rule exists")
  assert.equal(hostRule.permanent, true)
  assert.match(hostRule.destination, /^https:\/\/www\.quantumagentlab\.com/)
  // Legacy demo paths are deleted and must return 404, not redirect to /archive/*
  assert.equal(rules.some((r) => String(r.destination).startsWith("/archive/")), false)
  // The only unconditional permanent redirects are the retired /quantum-hardware page -> /verify
  // (owner decision 2026-12-21, audit QAL-UX-003). Any other legacy path still returns 404.
  assert.deepEqual(
    rules.filter((r) => r.permanent && !r.has).map((r) => [r.source, r.destination]),
    [["/quantum-hardware", "/verify"], ["/quantum-hardware/:path*", "/verify"]],
  )
})

test("tasks route wires the runtime and stays no-store/dynamic", () => {
  const src = read("app/api/osiris/tasks/route.ts")
  assert.match(src, /handleTaskRequest/)
  assert.match(src, /force-dynamic/)
  assert.match(src, /no-store/)
  assert.match(src, /export async function POST/)
})

test("task lifecycle: bell circuit executes as PREVIEW_COMPLETE and never VERIFIED (REQ-Q-1 / G-8 / G-9)", () => {
  const created = createTask({ sourceKind: "circuit", title: "Run Bell pair", source: BELL, shots: 4096, noisePreset: "ideal" })
  assert.equal(created.status, "BACKLOG")
  const res = handleTaskRequest({ action: "create_and_execute", sourceKind: "circuit", title: "Run Bell pair", source: BELL, shots: 4096, noisePreset: "ideal" })
  assert.equal(res.httpStatus, 200)
  assert.equal(res.body.ok, true)
  const task = res.body.task
  assert.equal(task.status, "PREVIEW_COMPLETE")
  assert.notEqual(task.status, "VERIFIED")
  assert.equal(task.execution.evidenceClass, "PREVIEW")
  assert.equal(task.execution.previewSubClass, "SIMULATED")
  assert.equal(task.execution.authoritative, false)
  assert.equal(task.execution.hardware, false)
  assert.ok(task.execution.receiptId.startsWith("sim-"))
  assert.equal(res.body.verification.verified, false)
  assert.equal(res.body.verification.integrityOk, true)
  assert.equal(res.body.verification.acceptanceOk, true)
  assert.equal(res.body.verification.previewOnly, true)
  const counts = task.execution.metrics.counts
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  assert.equal(total, 4096)
  assert.ok(counts["00"] > 0 && counts["11"] > 0 && counts["01"] === undefined && counts["10"] === undefined)
})

test("preview integrity check detects tampering and never elevates preview results to VERIFIED", () => {
  const res = handleTaskRequest({ action: "create_and_execute", sourceKind: "circuit", title: "Bell", source: BELL, shots: 1024 })
  const task = res.body.task
  assert.equal(task.status, "PREVIEW_COMPLETE")
  const tampered = { ...task, execution: { ...task.execution, metrics: { ...task.execution.metrics, counts: { "00": 1024 } } } }
  const badReceipt = {
    ...task,
    execution: { ...task.execution, metrics: { ...task.execution.metrics, receipt: { ...task.execution.metrics.receipt, shots: 999 } } },
  }
  const badCheck = verifyExecutionArtifact(badReceipt)
  assert.equal(badCheck.verified, false)
  assert.equal(badCheck.integrityOk, false)
  const missingCheck = verifyExecutionArtifact({ ...task, execution: undefined })
  assert.equal(missingCheck.verified, false)
  assert.equal(missingCheck.integrityOk, false)
  assert.ok(tampered.execution.metrics.counts["00"] === 1024)
})

test("malformed DNA-Lang never produces a simulation or a VERIFIED task", () => {
  const res = handleTaskRequest({ action: "create_and_execute", sourceKind: "circuit", title: "Broken", source: "organism Broken { gene x() on a { helix a; } genome { nope() @ [0]; } }" })
  assert.equal(res.body.task.status, "FAILED")
  assert.equal(res.body.task.execution, undefined)
  assert.match(res.body.task.blockReason, /[Cc]ompile/)
  assert.equal(res.body.verification.verified, false)
})

test("source patches are never applied server-side: always AWAITING_APPROVAL", () => {
  const created = createTask({ sourceKind: "patch", title: "Add X-basis check", proposedSource: BELL, rationale: "basis completeness", targetCellId: "cell-1" })
  assert.equal(created.status, "AWAITING_APPROVAL")
  const executed = executeTask(created)
  assert.equal(executed.status, "AWAITING_APPROVAL")
  assert.match(executed.blockReason, /SYS-021/)
})

test("opportunity tasks never fake a live compliance check: BLOCKED with STATIC_RECORD", () => {
  const res = handleTaskRequest({
    action: "create_and_execute",
    sourceKind: "opportunity",
    opportunityId: "opp-nsf-pesose",
    organization: "NSF PESOSE (NSF 26-506)",
    title: "Scope PESOSE Track 3",
    sourceUrl: "https://www.nsf.gov/funding/opportunities/pesose-pathways-enable-secure-open-source-ecosystems/nsf26-506/solicitation",
  })
  const task = res.body.task
  assert.equal(task.status, "BLOCKED")
  assert.equal(task.execution.evidenceClass, "STATIC_RECORD")
  assert.match(task.blockReason, /not authorized/)
  assert.equal(res.body.verification.verified, false)
})

test("SYS-024 firewall rejects quarantined tokens in task text", () => {
  const res = handleTaskRequest({ action: "convert", sourceKind: "prompt", title: "use theta 51.843 lock" })
  assert.equal(res.httpStatus, 422)
  assert.equal(res.body.firewall, true)
  const res2 = handleTaskRequest({ action: "convert", sourceKind: "circuit", title: "sim", source: `// phi 0.7734\n${BELL}` })
  assert.equal(res2.httpStatus, 422)
})

test("deterministic project routing: NSF->compiler, kernel->qkernel, default->qldpc", () => {
  assert.equal(routeProject("opp-nsf-pesose", "NSF PESOSE secure open-source"), "proj-compiler")
  assert.equal(routeProject("finding", "quantum kernel SVM comparison"), "proj-qkernel")
  assert.equal(routeProject("finding", "steane syndrome table"), "proj-qldpc")
})

test("inputs are bounded: oversized source rejected, shots clamped", () => {
  const big = handleTaskRequest({ action: "convert", sourceKind: "circuit", title: "big", source: `// ${"x".repeat(70_001)}\n${BELL}` })
  assert.equal(big.httpStatus, 400)
  const t = createTask({ sourceKind: "circuit", title: "cap", source: BELL, shots: 999_999_999 })
  assert.ok(t.spec.shots <= 50_000)
  const res = handleTaskRequest({ action: "create_and_execute", sourceKind: "circuit", title: "cap", source: BELL, shots: 999_999_999 })
  assert.equal(res.body.task.execution.metrics.receipt.shots <= 4096, true)
})

test("malformed request bodies are rejected", () => {
  assert.equal(handleTaskRequest([1, 2]).httpStatus, 400)
  assert.equal(handleTaskRequest(null).httpStatus, 400)
  assert.equal(handleTaskRequest({ action: "execute" }).httpStatus, 400)
})

test("brand: Quantum Agent Lab is the visible name; saved old defaults upgrade, customisations stay", async () => {
  const { DEFAULT_BRAND_CONFIG, sanitizeBrandConfig } = await import("../lib/brand/config.ts")
  assert.equal(DEFAULT_BRAND_CONFIG.wordmark, "Quantum Agent Lab")
  const old = sanitizeBrandConfig({ wordmark: "HELIX", shortName: "Helix", productName: "Helix Quantum Workbench" })
  assert.deepEqual([old.wordmark, old.shortName, old.productName], ["Quantum Agent Lab", "QAL", "Quantum Agent Lab"])
  assert.equal(sanitizeBrandConfig({ wordmark: "APEX" }).wordmark, "APEX")
})
