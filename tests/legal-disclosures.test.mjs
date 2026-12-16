// Regression tests for the LLC, BYOK, and trademark disclosures on /terms, /privacy, the QCCD console, and the footer.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "..")
// JSX wraps prose across lines, so compare against whitespace-collapsed source.
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8").replace(/\s+/g, " ")

const QUANTINUUM_MARKS =
  "Quantinuum, Nexus, TKET, Guppy, Helios, and System Model H2 are trademarks or service marks of Quantinuum."

test("LEGAL-01: /terms names the LLC, the liability cap, venue, and Quantinuum marks", () => {
  const terms = read("app/terms/page.tsx")
  for (const s of [
    "Effective December 15, 2026",
    "{COMPANY.legalName}",
    "a Kentucky limited liability company",
    "never pools, resells, or sublicenses third-party QPU access across tenants",
    "ITAR-controlled technical data",
    "$100 USD",
    "twelve (12) months",
    "Fayette County, Kentucky",
    QUANTINUUM_MARKS,
  ]) {
    assert.ok(terms.includes(s), s)
  }
  assert.doesNotMatch(terms, /independent project by/)
})

test("LEGAL-02: model-access wording stays in step with the platform_env fallback in the resolver", () => {
  const resolver = read("lib/osiris/ai-model-resolver.ts")
  const usesPlatformKeys = /source: "platform_env"/.test(resolver)
  const disclosed =
    /model account held and paid for by the LLC/.test(read("app/terms/page.tsx")) &&
    /If your organization has not connected a model key/.test(read("app/privacy/page.tsx"))
  assert.equal(disclosed, usesPlatformKeys, "Disclose the LLC-held model account exactly while the code can use one")
})

test("LEGAL-03: /privacy names the controller, hosting, and every third-party compute provider in the vault", () => {
  const privacy = read("app/privacy/page.tsx")
  for (const s of [
    "Effective December 15, 2026",
    "{COMPANY.legalName} is the data controller",
    "decrypted ephemerally in isolated server memory",
    "Vercel",
    "Supabase",
    "PostgreSQL",
    "Row-Level Security",
  ]) {
    assert.ok(privacy.includes(s), s)
  }
  for (const s of ["Quantinuum Nexus", "IBM Quantum", "IonQ", "AWS Braket", "BlueQubit", "Google Gemini", "Anthropic", "OpenAI", "Mistral AI"]) {
    assert.ok(privacy.includes(s), s)
  }
})

test("LEGAL-04: the QCCD console and footer carry the non-affiliation wording", () => {
  const page = read("app/ide-platform/quantinuum/page.tsx")
  assert.ok(page.includes("QCCD Governance &amp; Pre-Flight Console (for Quantinuum Nexus)"))
  assert.ok(page.includes("Recent QCCD Target Jobs &amp; Cryptographic Receipts"))
  assert.ok(page.includes("never pools or resells QPU allocations across tenants"))
  const footer = read("components/layout/site-footer.tsx")
  assert.ok(footer.includes(QUANTINUUM_MARKS))
  assert.ok(footer.includes("All other trademarks belong to their respective owners."))
})
