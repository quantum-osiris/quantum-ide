/**
 * Pure registration, safe-redirect, and idempotent onboarding helpers
 * shared between API routes, browser UI, and offline Node tests.
 * Strictly erasable TypeScript with zero Node-only imports.
 */

export interface StarterOnboardingFile {
  path: string
  language: "dnalang" | "openqasm3"
  content: string
}

export const STARTER_PROJECT_NAME = "Starter Quantum Workspace"

export const STARTER_ONBOARDING_FILES: StarterOnboardingFile[] = [
  {
    path: "bell_2q.dna",
    language: "dnalang",
    content: [
      "// 2-qubit Bell pair in DNA-Lang",
      "organism BellStarter {",
      '  meta { author: "Quantum Agent Lab", purpose: "Tier 1 onboarding starter" }',
      "",
      "  gene bell_pair() on a, b {",
      "    helix a;",
      "    bond a, b;",
      "    cleave a -> ca;",
      "    cleave b -> cb;",
      "  }",
      "",
      "  genome {",
      "    bell_pair() @ [0, 1];",
      "  }",
      "}",
      "",
    ].join("\n"),
  },
  {
    path: "ghz_4q.qasm",
    language: "openqasm3",
    content: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[4] q;",
      "bit[4] c;",
      "h q[0];",
      "cx q[0], q[1];",
      "cx q[0], q[2];",
      "cx q[0], q[3];",
      "measure q -> c;",
      "",
    ].join("\n"),
  },
  {
    path: "quantinuum_bitflip_qec.qasm",
    language: "openqasm3",
    content: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[5] q;",
      "bit[5] c;",
      "// 3 data qubits q[0..2] + 2 syndrome ancillas q[3..4] (Quantinuum H2 / Helios QCCD)",
      "h q[0];",
      "cx q[0], q[1];",
      "cx q[0], q[2];",
      "x q[1];",
      "cx q[0], q[3];",
      "cx q[1], q[3];",
      "cx q[1], q[4];",
      "cx q[2], q[4];",
      "c[3] = measure q[3];",
      "c[4] = measure q[4];",
      "if (c[3] == 1) { x q[1]; }",
      "reset q[3];",
      "reset q[4];",
      "c[0] = measure q[0];",
      "c[1] = measure q[1];",
      "c[2] = measure q[2];",
      "",
    ].join("\n"),
  },
]

export interface OnboardingSteps {
  ranSimulation: boolean
  usedCopilot: boolean
  connectedProvider: boolean
}

export interface OnboardingStatusPayload {
  onboarded: boolean
  orgId: string | null
  workspaceId: string | null
  projectId: string | null
  dismissed: boolean
  steps: OnboardingSteps
}

/**
 * Strictly validates an auth callback `?next=` redirect target so only same-origin
 * relative paths are allowed. Rejects protocol-relative (`//evil.com`), backslash
 * (`/\evil.com`), absolute URLs (`https://evil.com`), control characters, and schemes.
 */
export function sanitizeNextPath(rawNext: string | null | undefined, fallback = "/"): string {
  if (typeof rawNext !== "string") return fallback
  const trimmed = rawNext.trim()
  if (!trimmed) return fallback
  if (!trimmed.startsWith("/")) return fallback
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return fallback
  if (/[\r\n\t\0\\]/.test(trimmed)) return fallback
  // Reject scheme-like prefixes or embedded authority markers before query/hash
  const pathOnly = trimmed.split(/[?#]/)[0] ?? ""
  if (/:/.test(pathOnly)) return fallback
  try {
    const parsed = new URL(trimmed, "https://www.quantumagentlab.com")
    if (parsed.origin !== "https://www.quantumagentlab.com") return fallback
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return fallback
  }
}

export function extractEmailDomain(email: string): string | null {
  const trimmed = email.trim().toLowerCase()
  const at = trimmed.lastIndexOf("@")
  if (at <= 0 || at === trimmed.length - 1) return null
  const domain = trimmed.slice(at + 1)
  if (!/^[a-z0-9][a-z0-9.-]{1,120}\.[a-z]{2,}$/.test(domain)) return null
  return domain
}

export function buildPersonalOrgSlug(userId: string): string {
  const clean = userId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16)
  const suffix = clean.length >= 4 ? clean : "workspace"
  return `org-${suffix}`
}

export function buildPersonalOrgName(email: string | null | undefined): string {
  const local = (email ?? "").split("@")[0]?.replace(/[^a-zA-Z0-9 ._-]/g, "").trim()
  if (local && local.length >= 2) {
    return `${local.slice(0, 32)} Quantum Lab`
  }
  return "Personal Quantum Lab"
}

export interface OnboardingStore {
  listUserMemberships(userId: string): Promise<Array<{ orgId: string; role: string }>>
  createOrganization(input: { slug: string; name: string; createdBy: string }): Promise<{ orgId: string }>
  findFirstWorkspace(orgId: string): Promise<{ workspaceId: string } | null>
  createWorkspace(input: { orgId: string; name: string; createdBy: string }): Promise<{ workspaceId: string }>
  findFirstProject(orgId: string): Promise<{ projectId: string } | null>
  createProject(input: {
    orgId: string
    workspaceId: string
    name: string
    description: string
    language: "dnalang" | "openqasm3"
    sourceCode: string
    createdBy: string
  }): Promise<{ projectId: string }>
  upsertStarterFile(input: {
    orgId: string
    workspaceId: string
    filePath: string
    content: string
    updatedBy: string
  }): Promise<void>
}

export interface ProvisionResult {
  created: boolean
  orgId: string
  workspaceId: string
  projectId: string
  starterFiles: string[]
}

/**
 * Idempotently provisions a newly registered user's default Organization (`owner` role),
 * Workspace, `Starter Quantum Workspace` project, and 3 starter files if the user has
 * zero existing org memberships. Calling this twice for the same user never creates
 * duplicate organizations, workspaces, or projects.
 */
export async function provisionStarterWorkspace(
  store: OnboardingStore,
  user: { id: string; email?: string | null },
): Promise<ProvisionResult> {
  const existingMemberships = await store.listUserMemberships(user.id)
  if (existingMemberships.length > 0) {
    const orgId = existingMemberships[0].orgId
    const existingWs = await store.findFirstWorkspace(orgId)
    const ws = existingWs
      ? existingWs
      : await store.createWorkspace({ orgId, name: "Default Workspace", createdBy: user.id })
    const existingProj = await store.findFirstProject(orgId)
    const proj = existingProj
      ? existingProj
      : await store.createProject({
          orgId,
          workspaceId: ws.workspaceId,
          name: STARTER_PROJECT_NAME,
          description: "Auto-provisioned starter workspace with Bell, GHZ, and Quantinuum QEC circuits.",
          language: "dnalang",
          sourceCode: STARTER_ONBOARDING_FILES[0].content,
          createdBy: user.id,
        })
    return {
      created: false,
      orgId,
      workspaceId: ws.workspaceId,
      projectId: proj.projectId,
      starterFiles: STARTER_ONBOARDING_FILES.map((f) => f.path),
    }
  }

  const org = await store.createOrganization({
    slug: buildPersonalOrgSlug(user.id),
    name: buildPersonalOrgName(user.email),
    createdBy: user.id,
  })
  const ws = await store.createWorkspace({
    orgId: org.orgId,
    name: "Default Workspace",
    createdBy: user.id,
  })
  const proj = await store.createProject({
    orgId: org.orgId,
    workspaceId: ws.workspaceId,
    name: STARTER_PROJECT_NAME,
    description: "Auto-provisioned starter workspace with Bell, GHZ, and Quantinuum QEC circuits.",
    language: "dnalang",
    sourceCode: STARTER_ONBOARDING_FILES[0].content,
    createdBy: user.id,
  })

  for (const file of STARTER_ONBOARDING_FILES) {
    await store.upsertStarterFile({
      orgId: org.orgId,
      workspaceId: ws.workspaceId,
      filePath: file.path,
      content: file.content,
      updatedBy: user.id,
    })
  }

  return {
    created: true,
    orgId: org.orgId,
    workspaceId: ws.workspaceId,
    projectId: proj.projectId,
    starterFiles: STARTER_ONBOARDING_FILES.map((f) => f.path),
  }
}
