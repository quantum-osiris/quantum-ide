/**
 * Site-wide user pathways (audit 2026-12-20, directive Phase 7): Research, Engineering, Enterprise.
 *
 * Every entry points at a page that exists today, and each note says what the page actually offers. The four
 * primary anchors in the top bar are unchanged; these pathways render in the site footer.
 * Erasable TypeScript with no imports, so `node --test` loads it directly.
 */
export interface PathwayLink {
  label: string
  href: string
  /** One short line on what the destination offers, as it stands. */
  note: string
}

export interface Pathway {
  title: "Research" | "Engineering" | "Enterprise"
  links: readonly PathwayLink[]
}

export const SITE_PATHWAYS: readonly Pathway[] = [
  {
    title: "Research",
    links: [
      { label: "Quantum experiments", href: "/research", note: "Explore timed circuits, Floquet dynamics and independent checks in simulation" },
      { label: "Published evidence", href: "/verify#zenodo-doi-resolver-card", note: "Resolve a Zenodo DOI from the ledger" },
      { label: "Reproducibility", href: "/verify#client-hash-receipt-card", note: "Recompute a receipt hash; checks integrity, not scientific validity" },
    ],
  },
  {
    title: "Engineering",
    links: [
      { label: "DNA-Lang", href: "/docs#dna-lang", note: "Supported syntax" },
      { label: "OpenQASM", href: "/docs#openqasm", note: "OpenQASM 3.0 input and bit ordering" },
      { label: "Compiler optimization", href: "/", note: "Workbench with the Copilot circuit optimizer" },
      { label: "Backend benchmarking", href: "/benchmarks", note: "Simulator and modelled backend comparison" },
    ],
  },
  {
    title: "Enterprise",
    links: [
      { label: "Multi-tenant governance", href: "/consulting", note: "Reference app for organization-scoped QPU governance" },
      { label: "BYOK credentials", href: "/ide-platform/settings", note: "Organization settings, provider keys and audit" },
      { label: "QPU access controls", href: "/docs#execution-governance", note: "Three-tier execution governance and signed approvals" },
      { label: "Consulting", href: "/consulting", note: "Pilots and inquiries" },
    ],
  },
] as const
