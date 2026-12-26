// Regression tests for unified user registration (/auth), PKCE callback, and guided onboarding
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  STARTER_ONBOARDING_FILES,
  STARTER_PROJECT_NAME,
  extractEmailDomain,
  provisionStarterWorkspace,
  sanitizeNextPath,
} from "../lib/osiris/onboarding.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("REG-01: /auth page renders hydration-safe OAuth, Magic Link/OTP, and Enterprise SSO detection", () => {
  const page = read("app/auth/page.tsx")
  assert.doesNotMatch(page, /Math\.random\(/)
  assert.match(page, /signInWithOAuth/)
  assert.match(page, /provider: "github"|handleOAuth\("github"\)/)
  assert.match(page, /provider: "google"|handleOAuth\("google"\)/)
  assert.match(page, /signInWithOtp/)
  assert.match(page, /signInWithSSO/)
  assert.match(page, /\/api\/osiris\/auth\/sso-lookup/)
  assert.match(page, /Suspense/)

  // Home uses global auth navigation; the dedicated editor retains guided onboarding.
  const nav = read("components/layout/osiris-top-nav.tsx")
  assert.match(read("app/layout.tsx"), /<TopNav \/>/)
  assert.match(nav, /const authHref = routeToWorkbench \? "\/\?account=neon" : userLabel \? "\/mission-control\/workspace" : "\/auth"/)
  assert.equal(nav.match(/href=\{authHref\}/g)?.length, 2, "Desktop and mobile auth links must share the auth destination")
  assert.match(nav, /Sign In or Create Account/)
  assert.match(nav, /Sign In \/ Get Started/)
  const editor = read("app/ide-platform/editor/page.tsx")
  assert.match(editor, /\{!user && \(\s*<Link href="\/auth\?next=\/ide-platform\/editor">/)
  assert.match(editor, /<OnboardingChecklist/)
})

test("REG-02: /api/osiris/onboarding fails closed 401 when unauthenticated on GET, POST, and PATCH", () => {
  const route = read("app/api/osiris/onboarding/route.ts")
  assert.match(route, /"Cache-Control": "no-store"/)
  assert.match(route, /export async function GET/)
  assert.match(route, /export async function POST/)
  assert.match(route, /export async function PATCH/)
  const unauthChecks = route.match(/if \(authError \|\| !user\) return jsonNoStore\(\{ error: "Unauthorized" \}, 401\)/g)
  assert.equal(unauthChecks?.length, 3, "GET, POST, and PATCH must each fail closed 401 unauthenticated")

  // Onboarding checklist checks auth before calling API so guests see zero 401 console errors
  const checklist = read("components/workbench/onboarding-checklist.tsx")
  assert.match(checklist, /client\.auth\s*\n?\s*\.getUser\(\)/)
  assert.match(checklist, /Skip \/ Dismiss/)
})

test("REG-03: /auth/callback validates ?next= strictly and rejects open redirects", () => {
  const callback = read("app/auth/callback/route.ts")
  assert.match(callback, /sanitizeNextPath/)
  assert.match(callback, /exchangeCodeForSession/)
  assert.match(callback, /ensureUserWorkspaceProvisioned/)

  // Reject open redirects & dangerous schemes
  for (const bad of [
    "https://evil.com",
    "http://evil.com/phish",
    "//evil.com",
    "//evil.com/path",
    "/\\evil.com",
    "javascript:alert(1)",
    "/foo:bar",
    "/ok\r\nSet-Cookie: x=1",
    "",
    null,
    undefined,
  ]) {
    assert.equal(sanitizeNextPath(bad, "/"), "/", `Must reject unsafe next=${String(bad)}`)
  }

  // Allow safe relative paths
  assert.equal(sanitizeNextPath("/"), "/")
  assert.equal(sanitizeNextPath("/ide-platform/editor"), "/ide-platform/editor")
  assert.equal(sanitizeNextPath("/ide-platform/terminal?tab=jobs"), "/ide-platform/terminal?tab=jobs")
  assert.equal(extractEmailDomain("Engineer@Example.COM"), "example.com")
  assert.equal(extractEmailDomain("not-an-email"), null)
})

test("REG-04: idempotent provisioning creates org, Starter Quantum Workspace, and 3 starter files once without duplicates", async () => {
  const orgs = []
  const memberships = []
  const workspaces = []
  const projects = []
  const files = new Map()

  const store = {
    async listUserMemberships(userId) {
      return memberships.filter((m) => m.userId === userId).map((m) => ({ orgId: m.orgId, role: m.role }))
    },
    async createOrganization({ slug, name, createdBy }) {
      const orgId = `org-${orgs.length + 1}`
      orgs.push({ orgId, slug, name, createdBy })
      memberships.push({ orgId, userId: createdBy, role: "owner" })
      return { orgId }
    },
    async findFirstWorkspace(orgId) {
      const found = workspaces.find((w) => w.orgId === orgId)
      return found ? { workspaceId: found.workspaceId } : null
    },
    async createWorkspace({ orgId, name, createdBy }) {
      const workspaceId = `ws-${workspaces.length + 1}`
      workspaces.push({ workspaceId, orgId, name, createdBy })
      return { workspaceId }
    },
    async findFirstProject(orgId) {
      const found = projects.find((p) => p.orgId === orgId)
      return found ? { projectId: found.projectId } : null
    },
    async createProject(input) {
      const projectId = `proj-${projects.length + 1}`
      projects.push({ projectId, ...input })
      return { projectId }
    },
    async upsertStarterFile(input) {
      files.set(`${input.orgId}:${input.workspaceId}:${input.filePath}`, input)
    },
  }

  const user = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "alice@example.com" }

  const first = await provisionStarterWorkspace(store, user)
  assert.equal(first.created, true)
  assert.equal(orgs.length, 1)
  assert.equal(workspaces.length, 1)
  assert.equal(projects.length, 1)
  assert.equal(projects[0].name, STARTER_PROJECT_NAME)
  assert.equal(files.size, 3)
  assert.deepEqual(
    STARTER_ONBOARDING_FILES.map((f) => f.path),
    ["bell_2q.dna", "ghz_4q.qasm", "bitflip_qec.qasm"],
  )

  // Calling a second time MUST be strictly idempotent (zero duplicate orgs/workspaces/projects/files)
  const second = await provisionStarterWorkspace(store, user)
  assert.equal(second.created, false)
  assert.equal(second.orgId, first.orgId)
  assert.equal(second.workspaceId, first.workspaceId)
  assert.equal(second.projectId, first.projectId)
  assert.equal(orgs.length, 1)
  assert.equal(workspaces.length, 1)
  assert.equal(projects.length, 1)
  assert.equal(files.size, 3)
})
