// Verification suite for OSIRIS Quantum Copilot & Research Radar audit remediation:
// 1. Deterministic code-proposal-verify.ts (PARSE_ERROR, BASE_PARSE_ERROR, IDENTICAL,
//    UNITARY_EQUIVALENT, CPTP_CHANNEL_EQUIVALENT, STATE_SPECIFIC_AGREEMENT, NON_EQUIVALENT,
//    UNVERIFIED, depth & 2Q deltas, sim-protocol worker job parity)
// 2. Copilot flex-truncation fixes, expanded BYOK model roster + custom slug, Auto-Router
//    task-aware target preview & per-message Routing -> disclosure, AES-256-GCM key tooltip,
//    and thread controls
// 3. DYNAMIC LOWERING exact Toffoli CX math (3x Toffoli -> 18 Toffoli CX; 26 total 2Q) & AST STALE guard
// 4. Markdown table overflow-x-auto max-w-full wrapper & stacked BackendComparisonCards
// 5. Research Radar & PRIOR ART provenance badges (FETCHED FROM ZENODO, FETCHED FROM GITHUB,
//    LOCAL LEDGER, UNVERIFIED MODEL CITATION)

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"

import {
  MAX_PROPOSAL_SOURCE_BYTES,
  isVerifiableFenceLanguage,
  proposalApplyIsSafe,
  verifyCodeProposal,
} from "../lib/osiris/code-proposal-verify.ts"
import { previewAutoRouterTarget } from "../lib/osiris/router-preview.ts"
import {
  buildVerifiedCitationContext,
  classifyCitationUrlProvenance,
  fetchGitHubRepos,
  fetchZenodoRecords,
  formatManifestEntry,
  provenanceBadgeLabel,
  resolveResearchItemProvenance,
  searchLocalLedgerPriorArt,
} from "../lib/osiris/research-radar.ts"
import {
  buildWorkbenchContextSnapshot,
  generateDynamicPrompts,
} from "../lib/osiris/workbench-context.ts"
import {
  runDeterministicCopilotTurn,
  toolOptimizeCircuit,
} from "../lib/osiris/copilot-tools.ts"
import { ADAPTIVE_QEC_SOURCE } from "../lib/quantum/adaptive-qec.ts"
import {
  ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
  LAFLAMME_513_DNA_SOURCE,
  LAFLAMME_513_QASM_SOURCE,
} from "../lib/quantum/laflamme-513.ts"
import { runSimJob } from "../lib/quantum/sim-protocol.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("isVerifiableFenceLanguage accepts DNA-Lang and OpenQASM fence tags while ignoring general code fences", () => {
  for (const lang of [
    "dna",
    "DNA",
    "dnalang",
    "dna-lang",
    "dna::}{::lang",
    ".dna",
    "qasm",
    "qasm3",
    "openqasm",
    "openqasm3",
    "openqasm 3.0",
    ".qasm",
  ]) {
    assert.equal(isVerifiableFenceLanguage(lang), true, `expected '${lang}' to be verifiable`)
  }
  for (const nonCircuit of ["", "   ", null, undefined, "python", "json", "bash", "typescript", "text"]) {
    assert.equal(isVerifiableFenceLanguage(nonCircuit), false, `expected '${nonCircuit}' to be ignored`)
  }
})

test("verifyCodeProposal deterministically classifies PARSE_ERROR, BASE_PARSE_ERROR, IDENTICAL, UNITARY_EQUIVALENT, CPTP_CHANNEL_EQUIVALENT, STATE_SPECIFIC_AGREEMENT, NON_EQUIVALENT, and UNVERIFIED", () => {
  // 1. PARSE_ERROR (invalid syntax, empty block, and >64 KiB payload)
  const broken = verifyCodeProposal(ADAPTIVE_QEC_SOURCE, "OPENQASM 3.0;\nqubit[2] q;\nhallucinated_gate q[0];")
  assert.equal(broken.kind, "PARSE_ERROR")
  assert.equal(broken.parseOk, false)
  assert.equal(proposalApplyIsSafe(broken.kind), false)
  assert.ok(broken.diagnostics.length >= 1)
  assert.equal(broken.diagnostics[0].line, 3)

  const oversized = verifyCodeProposal(ADAPTIVE_QEC_SOURCE, " ".repeat(MAX_PROPOSAL_SOURCE_BYTES + 1))
  assert.equal(oversized.kind, "PARSE_ERROR")
  assert.equal(oversized.parseOk, false)

  // 2. BASE_PARSE_ERROR (valid proposal against broken editor buffer)
  const validBell = "OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];"
  const baseBroken = verifyCodeProposal("organism Broken {", validBell)
  assert.equal(baseBroken.kind, "BASE_PARSE_ERROR")
  assert.equal(baseBroken.parseOk, true)
  assert.equal(proposalApplyIsSafe(baseBroken.kind), false)

  // 3. IDENTICAL
  const identical = verifyCodeProposal(ADAPTIVE_QEC_SOURCE, ADAPTIVE_QEC_SOURCE)
  assert.equal(identical.kind, "IDENTICAL")
  assert.equal(identical.maxDeviation, 0)
  assert.equal(identical.depthDelta, 0)
  assert.equal(identical.twoQubitDelta, 0)
  assert.equal(proposalApplyIsSafe(identical.kind), true)

  // 4. UNITARY_EQUIVALENT (pass-optimized OpenQASM 3.0 vs coherent AdaptiveQEC DNA-Lang: depth 23 -> 15)
  const opt = toolOptimizeCircuit(ADAPTIVE_QEC_SOURCE, { filePath: "adaptive_qec.dna" })
  assert.equal(opt.ok, true)
  const unitaryEq = verifyCodeProposal(ADAPTIVE_QEC_SOURCE, opt.optimizedQasm)
  assert.equal(unitaryEq.kind, "UNITARY_EQUIVALENT")
  assert.equal(unitaryEq.parseOk, true)
  assert.ok(unitaryEq.maxDeviation !== null && unitaryEq.maxDeviation < 1e-12)
  assert.equal(unitaryEq.before?.depth, 23)
  assert.equal(unitaryEq.after?.depth, 15)
  assert.equal(unitaryEq.depthDelta, -8)
  assert.equal(proposalApplyIsSafe(unitaryEq.kind), true)

  // Sim worker protocol job (`verify_proposal`) returns identical verification result
  const workerRes = runSimJob({
    kind: "verify_proposal",
    baseSource: ADAPTIVE_QEC_SOURCE,
    source: opt.optimizedQasm,
  })
  assert.deepEqual(workerRes, unitaryEq)

  // 5. CPTP_CHANNEL_EQUIVALENT (coherent 3x Toffoli -> dynamic mid-circuit measure + if: decomposed 2Q 26 -> 8)
  const cptpEq = verifyCodeProposal(ADAPTIVE_QEC_SOURCE, ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE)
  assert.equal(cptpEq.kind, "CPTP_CHANNEL_EQUIVALENT")
  assert.equal(cptpEq.method, "choi_cptp_channel")
  assert.ok(cptpEq.maxDeviation !== null && cptpEq.maxDeviation < 1e-12)
  assert.equal(cptpEq.before?.decomposedNative2Q, 26)
  assert.equal(cptpEq.after?.decomposedNative2Q, 8)
  assert.equal(cptpEq.decomposedNative2QDelta, -18)
  assert.equal(proposalApplyIsSafe(cptpEq.kind), true)

  const laflammeEq = verifyCodeProposal(LAFLAMME_513_DNA_SOURCE, LAFLAMME_513_QASM_SOURCE)
  assert.equal(laflammeEq.kind, "CPTP_CHANNEL_EQUIVALENT")

  // 6. STATE_SPECIFIC_AGREEMENT (9..12 qubits)
  const stateEq = verifyCodeProposal(
    "OPENQASM 3.0;\nqubit[9] q;\nh q[0];\nx q[4];\nx q[4];",
    "OPENQASM 3.0;\nqubit[9] q;\nh q[0];",
  )
  assert.equal(stateEq.kind, "STATE_SPECIFIC_AGREEMENT")
  assert.equal(stateEq.depthDelta, -1)
  assert.equal(proposalApplyIsSafe(stateEq.kind), false)

  // 7. NON_EQUIVALENT (unitary mismatch & corrupted CPTP feed-forward branch)
  const nonEqUnitary = verifyCodeProposal(
    "OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];",
    "OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncz q[0], q[1];",
  )
  assert.equal(nonEqUnitary.kind, "NON_EQUIVALENT")
  assert.equal(proposalApplyIsSafe(nonEqUnitary.kind), false)

  const corruptedDynamic = ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE.replace(
    "if (s[0] == 1 && s[1] == 1) { x q[1]; }",
    "if (s[0] == 1 && s[1] == 1) { x q[2]; }",
  )
  const nonEqCptp = verifyCodeProposal(ADAPTIVE_QEC_SOURCE, corruptedDynamic)
  assert.equal(nonEqCptp.kind, "NON_EQUIVALENT")

  // 8. UNVERIFIED (>12 qubits)
  const wideUnverified = verifyCodeProposal(
    "OPENQASM 3.0;\nqubit[16] q;\nh q[0];\nx q[1];\nx q[1];",
    "OPENQASM 3.0;\nqubit[16] q;\nh q[0];",
  )
  assert.equal(wideUnverified.kind, "UNVERIFIED")
  assert.equal(proposalApplyIsSafe(wideUnverified.kind), false)
})

test("DYNAMIC LOWERING chip separates Toffoli-decomposed CX (18) from total circuit 2Q gates (26) dynamically", () => {
  const ctx3 = buildWorkbenchContextSnapshot({
    activeFile: "adaptive_qec.dna",
    activeSource: ADAPTIVE_QEC_SOURCE,
  })
  const chips3 = generateDynamicPrompts(ctx3)
  const dyn3 = chips3.find((c) => c.badge === "DYNAMIC LOWERING")
  assert.ok(dyn3)
  assert.match(dyn3.label, /3× Toffoli \(18 Toffoli CX; 26 total 2Q\)/)
  assert.doesNotMatch(dyn3.label, /3× Toffoli \(26 native 2Q\)/)

  // Verify dynamic math scales accurately for a 1x Toffoli + 2x CX circuit (6 Toffoli CX; 8 total 2Q)
  const singleToffoliSrc = [
    "OPENQASM 3.0;",
    "qubit[3] q;",
    "h q[0];",
    "cx q[0], q[1];",
    "cx q[1], q[2];",
    "ccx q[0], q[1], q[2];",
  ].join("\n")
  const ctx1 = buildWorkbenchContextSnapshot({
    activeFile: "one_ccx.qasm",
    activeSource: singleToffoliSrc,
  })
  const dyn1 = generateDynamicPrompts(ctx1).find((c) => c.badge === "DYNAMIC LOWERING")
  assert.ok(dyn1)
  assert.match(dyn1.label, /1× Toffoli \(6 Toffoli CX; 8 total 2Q\)/)
})

test("previewAutoRouterTarget mirrors L1 task-aware routing with tenant_byok priority over platform_env and local_ollama", () => {
  const catalog = [
    {
      id: "auto:router",
      provider: "auto",
      modelId: "auto",
      label: "OSIRIS Auto-Router (Task-Aware)",
      family: "auto",
      supportsTools: true,
      source: "tenant_byok",
      verified: true,
    },
    {
      id: "mistral:codestral-latest",
      provider: "mistral",
      modelId: "codestral-latest",
      label: "Mistral (codestral-latest)",
      family: "mistral",
      supportsTools: true,
      source: "platform_env",
      verified: true,
    },
    {
      id: "google:gemini-2.5-pro",
      provider: "google",
      modelId: "gemini-2.5-pro",
      label: "Google Gemini (gemini-2.5-pro)",
      family: "gemini",
      supportsTools: true,
      source: "tenant_byok",
      verified: true,
    },
    {
      id: "google:gemini-2.5-flash",
      provider: "google",
      modelId: "gemini-2.5-flash",
      label: "Google Gemini (gemini-2.5-flash)",
      family: "gemini",
      supportsTools: true,
      source: "tenant_byok",
      verified: true,
    },
    {
      id: "openai:gpt-4.1",
      provider: "openai",
      modelId: "gpt-4.1",
      label: "OpenAI (gpt-4.1)",
      family: "openai",
      supportsTools: true,
      source: "platform_env",
      verified: true,
    },
  ]

  // Quantum reasoning -> BYOK Gemini 2.5 Pro
  const qReason = previewAutoRouterTarget({
    prompt: "Prove stabilizer syndrome threshold under Heron r2 depolarizing noise",
    availableModels: catalog,
    activeFile: "adaptive_qec.dna",
    activeSource: ADAPTIVE_QEC_SOURCE,
  })
  assert.equal(qReason.intent, "quantum_reasoning")
  assert.equal(qReason.target?.provider, "google")
  assert.equal(qReason.target?.modelId, "gemini-2.5-pro")

  // Research synthesis -> BYOK Gemini 2.5 Flash
  const research = previewAutoRouterTarget({
    prompt: "Find related Zenodo DOI papers and BibTeX prior art",
    availableModels: catalog,
  })
  assert.equal(research.intent, "research_synthesis")
  assert.equal(research.target?.provider, "google")
  assert.equal(research.target?.modelId, "gemini-2.5-flash")

  // Codegen with tenant BYOK Google beats platform_env Mistral; platform-only picks Mistral Codestral
  const codegenByok = previewAutoRouterTarget({
    prompt: "Refactor and patch this OpenQASM circuit",
    availableModels: catalog,
  })
  assert.equal(codegenByok.intent, "codegen_patch")
  assert.equal(codegenByok.target?.source, "tenant_byok")

  const platformOnly = catalog.map((m) => ({ ...m, source: "platform_env" }))
  const codegenPlatform = previewAutoRouterTarget({
    prompt: "Refactor and patch this OpenQASM circuit",
    availableModels: platformOnly,
  })
  assert.equal(codegenPlatform.intent, "codegen_patch")
  assert.equal(codegenPlatform.target?.provider, "mistral")
  assert.equal(codegenPlatform.target?.modelId, "codestral-latest")
})

test("Research Radar & PRIOR ART provenance tags distinguish FETCHED FROM ZENODO, FETCHED FROM GITHUB, LOCAL LEDGER, and UNVERIFIED MODEL CITATION", async () => {
  const mockFetch = async (rawUrl) => {
    const u = String(rawUrl)
    if (u.includes("zenodo.org/api/records")) {
      return new Response(
        JSON.stringify({
          hits: {
            hits: [
              {
                id: 777001,
                doi: "10.5281/zenodo.777001",
                links: { self_html: "https://zenodo.org/records/777001" },
                metadata: { title: "Live Zenodo Stabilizer Paper", description: "Live REST hit" },
              },
            ],
          },
        }),
        { status: 200 },
      )
    }
    return new Response(
      JSON.stringify({
        items: [
          {
            id: 901,
            full_name: "quantum-osiris/qec-kit",
            description: "Verified repo",
            html_url: "https://github.com/quantum-osiris/qec-kit",
            stargazers_count: 19,
            language: "TypeScript",
            updated_at: "2026-12-10T00:00:00Z",
          },
        ],
      }),
      { status: 200 },
    )
  }

  const zenItems = await fetchZenodoRecords("stabilizer", 2, undefined, mockFetch)
  const ghItems = await fetchGitHubRepos("stabilizer", 2, undefined, mockFetch)
  assert.equal(zenItems[0].provenance, "VERIFIED_ZENODO_API")
  assert.equal(provenanceBadgeLabel(resolveResearchItemProvenance(zenItems[0])), "FETCHED FROM ZENODO")
  assert.equal(ghItems[0].provenance, "VERIFIED_GITHUB_API")
  assert.equal(provenanceBadgeLabel(resolveResearchItemProvenance(ghItems[0])), "FETCHED FROM GITHUB")
  assert.match(formatManifestEntry(zenItems[0]), /"provenance": "VERIFIED_ZENODO_API"/)

  const ledgerHits = searchLocalLedgerPriorArt("QEC-001 repetition syndrome", 3)
  assert.ok(ledgerHits.length > 0)
  assert.equal(ledgerHits[0].provenance, "LOCAL_LEDGER")
  assert.equal(provenanceBadgeLabel(resolveResearchItemProvenance(ledgerHits[0])), "LOCAL LEDGER")

  const ctx = buildVerifiedCitationContext([...zenItems, ...ghItems])
  // 1. Live Zenodo API hit -> VERIFIED_ZENODO_API
  assert.equal(
    classifyCitationUrlProvenance("https://doi.org/10.5281/zenodo.777001", ctx),
    "VERIFIED_ZENODO_API",
  )
  // 2. Live GitHub API hit -> VERIFIED_GITHUB_API
  assert.equal(
    classifyCitationUrlProvenance("https://github.com/quantum-osiris/qec-kit", ctx),
    "VERIFIED_GITHUB_API",
  )
  // 3. Pinned OSIRIS Evidence Ledger DOI (QEC-001: 10.5281/zenodo.24293756) not in live turn -> LOCAL_LEDGER
  assert.equal(
    classifyCitationUrlProvenance("https://doi.org/10.5281/zenodo.24293756", ctx),
    "LOCAL_LEDGER",
  )
  // 4. Hallucinated / unfetched DOI, arXiv URL, or GitHub repo -> UNVERIFIED_MODEL_CITATION
  assert.equal(
    classifyCitationUrlProvenance("https://zenodo.org/records/999999999", ctx),
    "UNVERIFIED_MODEL_CITATION",
  )
  assert.equal(
    classifyCitationUrlProvenance("https://arxiv.org/abs/9999.99999", ctx),
    "UNVERIFIED_MODEL_CITATION",
  )
  assert.equal(
    classifyCitationUrlProvenance("https://github.com/unknown-org/hallucinated-qec", ctx),
    "UNVERIFIED_MODEL_CITATION",
  )
  // 5. Internal IDE routes are not flagged as external citations
  assert.equal(classifyCitationUrlProvenance("/verify", ctx), null)

  // Deterministic local PRIOR ART turn uses pinned LOCAL_LEDGER citations
  const priorArtTurn = runDeterministicCopilotTurn({
    prompt: "Find related Zenodo papers & GitHub repos for adaptive_qec.dna",
    activeFile: "adaptive_qec.dna",
    activeSource: ADAPTIVE_QEC_SOURCE,
  })
  assert.equal(priorArtTurn.toolCalls[0]?.tool, "search_local_ledger")
  assert.match(priorArtTurn.replyText, /10\.5281\/zenodo\./)
})

test("Copilot, Markdown, and Research Radar UI contracts enforce responsive labels, proposal gates, table overflow, backend cards, and security tooltips", () => {
  const copilot = read("components/workbench/osiris-copilot-panel.tsx")
  const markdown = read("components/workbench/osiris-markdown.tsx")
  const radar = read("components/workbench/osiris-research-radar.tsx")
  const capRoute = read("app/api/osiris/capabilities/route.ts")

  // 1. The native model picker overlays the full wrapping selection, even at narrow pane widths.
  assert.match(copilot, /flex h-full min-w-0 flex-col gap-3 overflow-hidden text-xs/)
  assert.match(copilot, /id="copilot-model-select"/)
  const modelPicker = copilot.slice(copilot.indexOf('data-testid="copilot-model-label"'), copilot.indexOf("</select>"))
  assert.match(modelPicker, /\{selectedModelLabel\}/)
  assert.match(modelPicker, /aria-label="Select Copilot AI Model"/)
  assert.match(modelPicker, /onChange=\{\(event\) => handleModelChange\(event\.target.value\)\}/)
  assert.doesNotMatch(modelPicker, /truncate|line-clamp|text-ellipsis/)
  assert.match(copilot, /model.id === "auto:router" \? "HORUS Auto-Router" : model.label/)
  assert.match(copilot, /"HORUS Tier 1"/)
  assert.doesNotMatch(copilot, /osiris-cli Tier 1|OSIRIS Auto-Router/)
  assert.match(copilot, /id="osiris-copilot-prompt"/)
  assert.match(copilot, /<textarea/)
  assert.match(copilot, /shrink-0/)

  // 2. Expanded BYOK roster, custom slug, Auto-Router preview & per-message Routing -> badge
  for (const modelId of ["gpt-4.1", "o4-mini", "o3-mini", "claude-sonnet-4-5", "claude-opus-4-5", "mistral-large-latest"]) {
    assert.ok(copilot.includes(modelId), `osiris-copilot-panel.tsx missing ${modelId}`)
    assert.ok(capRoute.includes(modelId), `capabilities/route.ts missing ${modelId}`)
  }
  assert.match(copilot, /data-testid="copilot-custom-model-controls"/)
  assert.match(copilot, /data-testid="copilot-auto-router-preview"/)
  assert.match(copilot, /data-testid="copilot-message-route-badge"/)
  assert.match(copilot, /Routing →/)

  // 3. AES-256-GCM key storage posture tooltip, thread controls, and AST STALE guard
  assert.match(copilot, /data-testid="copilot-key-storage-posture"/)
  assert.match(copilot, /AES-256-GCM/)
  assert.match(copilot, /tenant_provider_secrets/)
  assert.match(copilot, /data-testid="copilot-new-thread-btn"/)
  assert.match(copilot, /data-testid="copilot-copy-chat-hash-btn"/)
  assert.match(copilot, /data-testid="copilot-ast-stale-recompile-btn"/)
  assert.match(copilot, /AST STALE · Re-compile/)

  // 4. Markdown VerifiedCodeProposalCard, table overflow-x-auto max-w-full, and BackendComparisonCards
  assert.match(markdown, /VerifiedCodeProposalCard/)
  assert.match(markdown, /data-testid="verified-code-proposal-banner"/)
  assert.match(markdown, /Apply Verified Patch/)
  assert.match(markdown, /Apply Channel Change/)
  assert.match(markdown, /Diff in 3-Way Lens/)
  assert.match(markdown, /max-w-full min-w-0 overflow-x-auto/)
  assert.match(markdown, /data-testid="backend-comparison-cards"/)
  assert.match(markdown, /data-testid="citation-provenance-badge"/)

  // 5. Research Radar grounding badges
  assert.match(radar, /data-testid="research-provenance-badge"/)
  assert.match(radar, /VERIFIED_ZENODO_API/)
  assert.match(radar, /VERIFIED_GITHUB_API/)
  assert.match(radar, /LOCAL LEDGER/)
})
