/**
 * Centralized Brand & Role Identity Configuration
 *
 * Replaces all legacy ".sh1ft", "OSIRIS", "Z3BRA", "ENKI-420", "11D-CRSM",
 * "WardenClyffe", and "AURA/AIDEN/IRIS" naming across the application shell
 * and interactive workspace. Uses strictly erasable TypeScript so Node 24
 * `node --test` can import it directly alongside Next.js 16.
 */

export interface AgentRoleIdentity {
  id: "architect" | "engineer" | "verifier" | "coordinator"
  name: string
  title: string
  specialty: string
}

export interface BrandConfig {
  wordmark: string
  productName: string
  shortName: string
  organization: string
  domain: string
  compilerLabel: string
  tagline: string
  roles: {
    architect: AgentRoleIdentity
    engineer: AgentRoleIdentity
    verifier: AgentRoleIdentity
    coordinator: AgentRoleIdentity
  }
}

export const DEFAULT_BRAND_CONFIG: BrandConfig = {
  wordmark: "HELIX",
  productName: "Helix Quantum Workbench",
  shortName: "Helix",
  organization: "Agile Defense Systems LLC",
  domain: "quantumagentlab.com",
  compilerLabel: "DNA-Lang v0.4 · OpenQASM 3.0",
  tagline:
    "Executable DNA-Lang & OpenQASM 3.0 compilation, exact statevector and noise simulation, QEC syndrome decoding, and governed engineering workflows.",
  roles: {
    architect: {
      id: "architect",
      name: "Architect",
      title: "Circuit & System Synthesizer",
      specialty: "Decomposes circuit families, ansatzes, and project milestones into executable specifications.",
    },
    engineer: {
      id: "engineer",
      name: "Quantum Engineer",
      title: "Compiler, Routing & QEC Specialist",
      specialty: "Analyzes 2Q gate depth, connectivity routing, noise sensitivity, and syndrome gadgets.",
    },
    verifier: {
      id: "verifier",
      name: "Verifier",
      title: "Independent Proof & Evidence Critic",
      specialty: "Audits stabilizer witnesses, shot statistics, falsification bounds, and SHA-256 receipts.",
    },
    coordinator: {
      id: "coordinator",
      name: "Coordinator",
      title: "Workspace & Research Operations",
      specialty: "Tracks tasks, compute budgets, channel decisions, and research opportunities.",
    },
  },
}

export const BRAND_STORAGE_KEY = "helix.brand.config.v1"

export function sanitizeBrandConfig(raw: unknown): BrandConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return DEFAULT_BRAND_CONFIG
  }
  const rec = raw as Record<string, unknown>
  const str = (val: unknown, fallback: string, max = 80): string =>
    typeof val === "string" && val.trim().length > 0 ? val.trim().slice(0, max) : fallback

  const rawRoles =
    rec.roles && typeof rec.roles === "object" && !Array.isArray(rec.roles)
      ? (rec.roles as Record<string, Record<string, unknown>>)
      : {}

  const role = (key: keyof BrandConfig["roles"]): AgentRoleIdentity => {
    const base = DEFAULT_BRAND_CONFIG.roles[key]
    const r = rawRoles[key] && typeof rawRoles[key] === "object" ? rawRoles[key] : {}
    return {
      id: base.id,
      name: str(r.name, base.name, 40),
      title: str(r.title, base.title, 64),
      specialty: str(r.specialty, base.specialty, 180),
    }
  }

  return {
    wordmark: str(rec.wordmark, DEFAULT_BRAND_CONFIG.wordmark, 24),
    productName: str(rec.productName, DEFAULT_BRAND_CONFIG.productName, 64),
    shortName: str(rec.shortName, DEFAULT_BRAND_CONFIG.shortName, 32),
    organization: str(rec.organization, DEFAULT_BRAND_CONFIG.organization, 64),
    domain: str(rec.domain, DEFAULT_BRAND_CONFIG.domain, 64),
    compilerLabel: str(rec.compilerLabel, DEFAULT_BRAND_CONFIG.compilerLabel, 48),
    tagline: str(rec.tagline, DEFAULT_BRAND_CONFIG.tagline, 220),
    roles: {
      architect: role("architect"),
      engineer: role("engineer"),
      verifier: role("verifier"),
      coordinator: role("coordinator"),
    },
  }
}
