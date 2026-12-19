// Comprehensive site audit P0–P3 remediation regression tests
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  QEC001_PER_CYCLE_SCALING_ROWS,
  QEC001_R7_DECODER_ROWS,
  VERIFIED_EVIDENCE_LEDGER,
} from "../lib/quantum/workspace-data.ts"
import { estimateQuantinuumHqc } from "../lib/osiris/providers/quantinuum.ts"
import { QUANTUM_TEMPLATES } from "../lib/quantum/engine.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("AUDIT-P0: evidence ledger accurately classifies Zenodo 22870279 (NULL errata), 22862567 (SIMULATED), and QEC-001 (H3 not met)", () => {
  const errata = VERIFIED_EVIDENCE_LEDGER.find((r) => r.doi === "10.5281/zenodo.22870279")
  assert.ok(errata, "22870279 record present")
  assert.equal(errata.verdict, "NULL")
  assert.match(errata.title, /Errata.*Null Result on ibm_kingston/i)
  assert.equal(errata.shots, 60000)
  assert.equal(errata.shotsBreakdown, "3 circuits × 20,000 shots")

  const stack = VERIFIED_EVIDENCE_LEDGER.find((r) => r.doi === "10.5281/zenodo.22862567")
  assert.ok(stack, "22862567 record present")
  assert.equal(stack.evidenceClass, "SIMULATED_BENCHMARK")
  assert.equal(stack.shots, 0)
  assert.doesNotMatch(stack.title, /Differential Compiler Conformance/i)

  const qec = VERIFIED_EVIDENCE_LEDGER.find((r) => r.id === "QEC-001")
  assert.ok(qec, "QEC-001 present")
  assert.match(qec.verdictLabel ?? "", /SUPPORTED \(H1, H2\); H3 not met/)

  // Verify QEC-001 per-cycle scaling table matches RESULT.md (R=7 bit_flip_z Lambda(3->7) = 3.75x)
  assert.equal(QEC001_PER_CYCLE_SCALING_ROWS.length, 8)
  const r7z = QEC001_PER_CYCLE_SCALING_ROWS.find((r) => r.sector === "bit_flip_z" && r.rounds === 7)
  assert.equal(r7z?.lambda3to7, 3.75)
  assert.equal(QEC001_R7_DECODER_ROWS.length, 6)

  const verifyPage = read("app/verify/page.tsx")
  assert.match(verifyPage, /Published evidence ledger/)
  assert.match(verifyPage, /MWPM vs majority/)
  assert.match(verifyPage, /Inspect H2-1E QEC reference proof \(SIMULATED\)/)
  assert.doesNotMatch(verifyPage, /Inspect Live Helios/)
  assert.doesNotMatch(verifyPage, /Reference Hardware-Attested Benchmarks/)
})

test("AUDIT-P1: HQC formula matches published H-Series equation, joint-stabilizer blurb is accurate, and /api/health hides config flags", () => {
  // Published H-Series formula: HQC = 5 + 1024 * (2 + 10*6 + 5*5) / 5000 = 22.82
  assert.equal(estimateQuantinuumHqc("H2-1", 5, 6, 1024, 2, 5), 22.82)
  assert.equal(estimateQuantinuumHqc("H2-1SC", 5, 6, 1024, 2, 5), 0)

  const jsTpl = QUANTUM_TEMPLATES.find((t) => t.id === "joint-stabilizer-4q")
  assert.ok(jsTpl)
  assert.match(jsTpl.summary, /nine-basis stabilizer tomography/i)
  assert.match(jsTpl.summary, /F_joint > 0\.5/)

  const health = read("app/api/health/route.ts")
  assert.doesNotMatch(health, /cliWorkerConfigured|stripeConfigured|vaultConfigured/)

  const mc = read("app/mission-control/page.tsx")
  assert.doesNotMatch(mc, /OSIRIS_SUPABASE_URL|OSIRIS_SUPABASE_SERVICE_KEY/)

  const market = read("app/ide-platform/marketplace/page.tsx")
  assert.doesNotMatch(market, /Zero fabricated metrics/)
})

test("AUDIT-P2 & P3: Copilot anon gate, accessible vault labels, standard SEO/policy routes, and security headers", () => {
  const copilot = read("components/workbench/osiris-copilot-panel.tsx")
  assert.doesNotMatch(copilot, /AI SDK v6/)
  assert.match(copilot, /Sign in to use Quantum Agent Lab Copilot/)

  const integrations = read("app/ide-platform/integrations/page.tsx")
  assert.match(integrations, /Access Key ID/)
  assert.match(integrations, /href="\/privacy"/)
  assert.match(integrations, /href="\/terms"/)
  assert.match(integrations, /aria-label=/)

  const settings = read("app/ide-platform/settings/page.tsx")
  assert.doesNotMatch(settings, /<option>Spanish<\/option>/)

  const ideLayout = read("app/ide-platform/layout.tsx")
  assert.doesNotMatch(ideLayout, /<main/)

  for (const rel of [
    "app/privacy/page.tsx",
    "app/terms/page.tsx",
    "app/about/page.tsx",
    "app/docs/page.tsx",
    "app/robots.ts",
    "app/sitemap.ts",
    "app/opengraph-image.tsx",
    "public/favicon.ico",
    "public/.well-known/security.txt",
  ]) {
    assert.ok(existsSync(path.join(ROOT, rel)), `Missing required P3 route/asset: ${rel}`)
  }
})

test("AI-AND-AUTH-E2E-CONTRACTS: Copilot multi-provider resolver, live-ref transport, Tier 1 in-process CLI, and signed-in cloud workspace CRUD", () => {
  // 1. Multi-provider AI model resolver supports tenant BYOK (Anthropic/OpenAI), Mistral Codestral, and deterministic fallback
  const resolver = read("lib/osiris/ai-model-resolver.ts")
  assert.match(resolver, /createAnthropic/)
  assert.match(resolver, /createOpenAI/)
  assert.match(resolver, /https:\/\/api\.mistral\.ai\/v1/)
  assert.match(resolver, /codestral-latest/)
  assert.match(resolver, /buildDeterministicCopilotFallback/)

  // 2. Copilot hook attaches fresh per-request body so tenant IDs and active editor buffer never go stale after sign-in
  const hook = read("hooks/use-osiris-copilot.ts")
  assert.match(hook, /buildRequestBody/)

  // 3. Copilot API auto-provisions/resolves orgId & workspaceId for signed-in users and persists copilot_sessions
  const copilotRoute = read("app/api/osiris/copilot/route.ts")
  assert.match(copilotRoute, /ensureUserWorkspaceProvisioned/)
  assert.match(copilotRoute, /resolveCopilotModel/)
  assert.match(copilotRoute, /copilot_sessions/)

  // 4. Tier 1 CLI runner executes compile/sim/inspect/qec-decode in-process when external worker is absent
  const cliRunner = read("lib/osiris/cli-runner.ts")
  assert.match(cliRunner, /runInProcessTier1/)
  assert.match(cliRunner, /COMMAND_TIERS\[opts\.command\.cmd\] === 1/)

  // 5. Onboarding server inserts organizations without `.select("id")` to avoid Postgres STABLE RLS snapshot rollback
  const onboardingServer = read("lib/osiris/onboarding-server.ts")
  assert.match(onboardingServer, /randomUUID\(\)/)
  assert.doesNotMatch(onboardingServer, /from\("organizations"\)\s*\.insert\([^)]+\)\s*\.select/)

  // 6. Auth page supports Password Sign-In, Create Account, Magic Link/OTP, and dynamic OAuth visibility
  const authPage = read("app/auth/page.tsx")
  assert.match(authPage, /signInWithPassword/)
  assert.match(authPage, /client\.auth\.signUp/)
  assert.match(authPage, /\/api\/osiris\/auth\/providers/)

  // 7. Signed-in Workbench & Workspace Hub wire real cloud project save/load
  assert.ok(existsSync(path.join(ROOT, "app/api/osiris/projects/route.ts")))
  assert.match(read("components/workbench/osiris-ide-workbench.tsx"), /handleSaveToWorkspace/)
  assert.match(read("app/mission-control/workspace/page.tsx"), /Saved Cloud Circuits/)
})

test("every page carries the operating legal entity in a site-wide footer", () => {
  const layout = read("app/layout.tsx")
  assert.match(layout, /<SiteFooter \/>/)
  const footer = read("components/layout/site-footer.tsx")
  const company = read("content/company.ts")
  assert.match(footer, /from "@\/content\/company"/)
  assert.match(footer, /DEFAULT_BRAND_CONFIG\.productName/)
  for (const s of ["861 Corporate Dr.", "Lexington, KY 40503", "9HUP5", "Agile Defense Systems LLC"]) {
    assert.ok(company.includes(s), s)
  }
})

test("XTOP-005 is in the evidence ledger with its preregistration and job", () => {
  const x = VERIFIED_EVIDENCE_LEDGER.find((r) => r.id === "XTOP-005")
  assert.equal(x.doi, "10.5281/zenodo.24425627")
  assert.equal(x.shots, 216000)
  assert.equal(x.verdict, "PARTIAL")
  assert.match(x.summary, /24425416/)
  assert.match(x.backend, /dc0uhdts2omc7389tmt0/)
})

test("the CAGE code is labelled as a CAGE code, never as a signature or sovereign ID", () => {
  const bridge = readFileSync(new URL("../app/osiris-bridge/page.tsx", import.meta.url), "utf8")
  const flux = readFileSync(new URL("../components/aeterna-flux-actuator.tsx", import.meta.url), "utf8")
  for (const src of [bridge, flux]) {
    assert.doesNotMatch(src, /SIGNATURE:\s*9HUP5|Signature 9HUP5|Sovereign ID:\s*ADS-9HUP5/)
    assert.match(src, /CAGE:? 9HUP5/)
  }
})
