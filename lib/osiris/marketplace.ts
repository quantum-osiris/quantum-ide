/**
 * Marketplace & Template Registry schemas and verified built-in catalog (Sprint 4 / S4-02).
 *
 * Uses only erasable TypeScript so `node --test` and API routes can import it directly.
 */
import { z } from "zod"
import { QUANTUM_TEMPLATES } from "../quantum/engine.ts"

export const MARKETPLACE_CATEGORIES = [
  "fundamentals",
  "algorithms",
  "qec",
  "chemistry",
  "optimization",
  "visualization",
] as const

export const PublishPackageSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  slug: z
    .string()
    .min(3)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/, "Slug must be lowercase alphanumeric with hyphens"),
  name: z.string().min(2).max(120),
  description: z.string().max(2000).default(""),
  category: z.enum(MARKETPLACE_CATEGORIES).default("algorithms"),
  language: z.enum(["dnalang", "openqasm3", "python"]).default("dnalang"),
  difficulty: z.enum(["beginner", "intermediate", "advanced", "expert"]).default("intermediate"),
  sourceCode: z.string().min(8).max(65_536),
  tags: z.array(z.string().min(1).max(40)).max(12).default([]),
  visibility: z.enum(["org", "public"]).default("org"),
  zenodoDoi: z.string().max(120).optional(),
  verifiedDispositionId: z.string().uuid().optional(),
})

export const ForkPackageSchema = z.object({
  action: z.literal("fork"),
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  packageId: z.string().min(2).max(100),
  newName: z.string().min(2).max(120).optional(),
})

export interface MarketplacePackageView {
  id: string
  slug: string
  name: string
  description: string
  category: (typeof MARKETPLACE_CATEGORIES)[number]
  language: "dnalang" | "openqasm3" | "python"
  difficulty: "beginner" | "intermediate" | "advanced" | "expert"
  source_code: string
  tags: string[]
  visibility: "org" | "public"
  zenodo_doi: string | null
  verified_disposition_id: string | null
  is_verified: boolean
  fork_count: number
  source: "builtin" | "registry"
}

function mapCategory(raw: string): MarketplacePackageView["category"] {
  const lower = raw.toLowerCase()
  if (lower.includes("qec") || lower.includes("error")) return "qec"
  if (lower.includes("entanglement") || lower.includes("fundamental")) return "fundamentals"
  if (lower.includes("chem") || lower.includes("vqe")) return "chemistry"
  if (lower.includes("opt")) return "optimization"
  return "algorithms"
}

/** Built-in reference packages backed directly by the tested engine templates (zero fabricated counts). */
export const BUILTIN_MARKETPLACE_PACKAGES: MarketplacePackageView[] = QUANTUM_TEMPLATES.map((tpl) => ({
  id: `builtin:${tpl.id}`,
  slug: tpl.id,
  name: tpl.title,
  description: tpl.summary,
  category: mapCategory(tpl.category),
  language: tpl.language === "openqasm" ? "openqasm3" : "dnalang",
  difficulty: tpl.qubits >= 6 ? "advanced" : tpl.qubits >= 4 ? "intermediate" : "beginner",
  source_code: tpl.source,
  tags: [tpl.language, `${tpl.qubits}q`, tpl.category.toLowerCase()],
  visibility: "public",
  zenodo_doi: null,
  verified_disposition_id: null,
  is_verified: true,
  fork_count: 0,
  source: "builtin",
}))
