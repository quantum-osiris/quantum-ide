/**
 * Canonical Quantum Agent Lab brand & opportunity data.
 *
 * Verified 2026-11-18 via web search: NSF 26-506 (PESOSE — Pathways to Enable
 * Secure Open-Source Ecosystems) replaced NSF 24-606 (POSE, archived). PESOSE
 * keeps the two-phase structure and adds a third track for ecosystem security;
 * full proposals are due the first Tuesday in March and first Tuesday in
 * September (5 p.m. submitting organization's local time) — the next March
 * window closes 2027-03-02. Award limits: see the solicitation itself.
 *
 * The workspace UI shell intentionally uses neutral role labels (Architect /
 * Quantum Engineer / Verifier / Coordinator) — tests/quantum-engine-and-workspace.test.mjs
 * bans legacy persona tokens in shell files, so they are not reintroduced here.
 */

export const QUANTUM_AGENT_LAB_BRAND = {
  canonicalDomain: "https://www.quantumagentlab.com",
  apexDomain: "quantumagentlab.com",
  productName: "Quantum Agent Lab",
  workbenchTitle: "HELIX Quantum Workbench",
  organization: "Agile Defense Systems LLC",
  tagline:
    "Governed quantum engineering: executable DNA-Lang & OpenQASM 3.0 compilation, simulator-labelled runs with SHA-256 receipts, and fail-closed verification.",
  hierarchy: [
    "Agile Defense Systems LLC — parent entity (governance, contracting, PQC signing)",
    "quantumagentlab.com — Quantum Agent Lab portal (this deployment)",
    "HELIX Workbench — the IDE surface inside Quantum Agent Lab",
    "DNA-Lang (dna::}{::lang) — compiler & IR lowering to OpenQASM 3.0",
    "OSIRIS runtime (osiris-cli) — local control plane; loopback-only from this app",
  ],
} as const

export interface OpportunityRecord {
  id: string
  organization: string
  title: string
  programType: "Facility Access" | "Startup Partner" | "Grant / BAA"
  sourceUrl: string
  status: "ACTIVE_TRACK" | "EVALUATING"
  relevance: string
  nextAction: string
  /** Solicitation facts verified against public sources on the given date. */
  verifiedNote?: string
}

export const CURRENT_OPPORTUNITIES: readonly OpportunityRecord[] = [
  {
    id: "opp-olcf-qcup",
    organization: "Oak Ridge Leadership Computing Facility (DOE OLCF QCUP)",
    title: "Open-Science Trapped-Ion QCCD Allocation — Routing-Free Entanglement & qLDPC Benchmarks",
    programType: "Facility Access",
    sourceUrl: "https://www.olcf.ornl.gov/olcf-resources/compute-systems/quantum-computing-user-program/",
    status: "ACTIVE_TRACK",
    relevance:
      "Addresses the planar SWAP inflation and spectator readout floor measured in Zenodo 22870279 & 24293756. QCUP PI eligibility is restricted to faculty / national-lab / institutional staff on non-commercial fundamental research — confirm PI eligibility before applying.",
    nextAction: "Confirm eligible institutional PI lead; prepare firewalled Track B open-science workload budget.",
  },
  {
    id: "opp-quantinuum",
    organization: "Quantinuum Startup Partner Program",
    title: "Commercial TKET & Nexus Provenance Integration + QCCD Co-Design",
    programType: "Startup Partner",
    sourceUrl: "https://www.quantinuum.com/products-solutions/quantinuum-systems",
    status: "ACTIVE_TRACK",
    relevance: "Pairs DNA-Lang OpenQASM 3.0 IR and SHA-256/Ed25519 receipt capsules with TKET passes and Helios QCCD architecture.",
    nextAction: "Finalize commercial Track A submission package (firewalled from DOE Track B open-science deliverables).",
  },
  {
    id: "opp-nsf-pesose",
    organization: "NSF PESOSE — Pathways to Enable Secure Open-Source Ecosystems (NSF 26-506)",
    title: "Secure Open-Source Verifiable Quantum Experiment, Agent & Conformance Ecosystem",
    programType: "Grant / BAA",
    sourceUrl: "https://www.nsf.gov/funding/opportunities/pesose-pathways-enable-secure-open-source-ecosystems/nsf26-506/solicitation",
    status: "ACTIVE_TRACK",
    relevance:
      "Supersedes NSF 24-606 (POSE, archived). Three proposal tracks: (1) scope/plan an OSE, (2) establish/expand a sustainable OSE, (3) improve safety/security/privacy of an existing OSE — Track 3 covers secure open-source ecosystems incl. agent tooling. Supports the 20,000-program differential conformance suite (Zenodo 22862567).",
    nextAction:
      "Full proposals due first Tuesday in March and first Tuesday in September (next: 2027-03-02). NSF bars owners/equity holders of the proposing entity from sub-award salary — confirm a non-conflicted lead structure before drafting.",
    verifiedNote: "Solicitation number, successor status, track structure and deadline cadence verified via web search 2026-11-18; award amounts per the solicitation text.",
  },
]

/** Minimal structural type for evidence records (compatible with lib/quantum/workspace-data.ts). */
export interface EvidenceKpiRecord {
  verdict: "SUPPORTED" | "NULL" | "REFUTED"
  evidenceClass: "HARDWARE_ATTESTED" | "SIMULATED_BENCHMARK" | "FALSIFIED_QUARANTINED"
  doi?: string
  shots: number
}

export interface EvidenceKpi {
  hardwareQpuShots: number
  hardwareDoiCount: number
  simulatedShots: number
  quarantinedCount: number
}

/** Computes the header KPI from the evidence ledger itself — no hardcoded totals. */
export function summarizeEvidenceKpi(records: readonly EvidenceKpiRecord[]): EvidenceKpi {
  let hardwareQpuShots = 0
  let simulatedShots = 0
  let quarantinedCount = 0
  const hardwareDois = new Set<string>()
  for (const r of records) {
    if (r.evidenceClass === "HARDWARE_ATTESTED") {
      hardwareQpuShots += r.shots
      if (r.doi) hardwareDois.add(r.doi)
    } else if (r.evidenceClass === "SIMULATED_BENCHMARK") {
      simulatedShots += r.shots
    } else {
      quarantinedCount += 1
    }
  }
  return { hardwareQpuShots, hardwareDoiCount: hardwareDois.size, simulatedShots, quarantinedCount }
}
