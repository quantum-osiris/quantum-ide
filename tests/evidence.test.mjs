// Tests for the evidence-status snapshot and the claims formatter (lib/osiris/evidence.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { CLAIM_VERDICTS, CLAIMS_AS_OF, CLAIMS_REGISTER, claimStatus, formatClaimsRegister } from "../lib/osiris/evidence.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

// The verdict vocabulary of osiris_cli.claims.REGISTER as served on 2026-11-15.
const REGISTER_VERDICTS = ["ARTIFACT", "REFUTED", "NOT_MEASURED", "OVERCLAIM", "NO_EVIDENCE", "RULED_OUT", "SUPPORTED", "NULL", "REPORTED", "PILOT", "UNTESTED"]

const SAMPLE = {
  api_version: "1.0.0",
  source: "osiris_cli.claims.REGISTER",
  count: 3,
  claims: [
    { id: "THETA_LOCK", statement: "theta_lock = 51.843 degrees is a resonance or lock angle", standing: "not legit", verdict: "REFUTED" },
    { id: "GHZ_GME", statement: "GHZ genuine multipartite entanglement witness", standing: "legit", verdict: "SUPPORTED" },
    { id: "K8_REVIVAL", statement: "Bell-fidelity revival near 47 microseconds", standing: "not legit", verdict: "REFUTED" },
  ],
}

test("the snapshot names the register, a date and only verdicts the register uses", () => {
  assert.equal(CLAIMS_REGISTER, "osiris_cli.claims.REGISTER")
  assert.match(CLAIMS_AS_OF, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(Object.keys(CLAIM_VERDICTS), ["CCCE_METRICS", "LAMBDA_PHI", "THETA_LOCK", "PHI_THRESHOLD", "TAU_PHASE"])
  for (const verdict of Object.values(CLAIM_VERDICTS)) assert.ok(REGISTER_VERDICTS.includes(verdict), verdict)
  assert.equal(claimStatus("THETA_LOCK"), "THETA_LOCK: REFUTED")
})

test("no displayed claim in the snapshot is presented as supported", () => {
  // Every claim the interface shows without a backend is one the register does not support.
  for (const verdict of Object.values(CLAIM_VERDICTS)) assert.notEqual(verdict, "SUPPORTED")
})

test("formatClaimsRegister lists every claim with its verdict and standing, in register order", () => {
  assert.equal(
    formatClaimsRegister(SAMPLE),
    [
      "Claims register: osiris_cli.claims.REGISTER (3 claims)",
      "Verdicts: REFUTED 2, SUPPORTED 1",
      "",
      "REFUTED | not legit | THETA_LOCK",
      "  theta_lock = 51.843 degrees is a resonance or lock angle",
      "SUPPORTED | legit | GHZ_GME",
      "  GHZ genuine multipartite entanglement witness",
      "REFUTED | not legit | K8_REVIVAL",
      "  Bell-fidelity revival near 47 microseconds",
    ].join("\n"),
  )
})

test("a claim without a verdict is shown as such, and long text is clipped", () => {
  const text = formatClaimsRegister({ source: "s", claims: [{ id: "X", statement: "y".repeat(500), standing: "undetermined" }] })
  assert.match(text, /^\(no verdict\) \| undetermined \| X$/m)
  assert.ok(text.split("\n").every((line) => line.length <= 164))
  assert.match(text, /Verdicts: \(no verdict\) 1/)
})

test("a response that does not have the contract's shape shows nothing from it", () => {
  const refusal = "The claims route returned an unexpected shape; nothing is shown."
  for (const bad of [null, undefined, "claims", 5, [], {}, { claims: "x" }, { claims: [null] }, { claims: [{ id: 1, standing: "legit" }] }, { claims: [{ id: "A" }] }]) {
    assert.equal(formatClaimsRegister(bad), refusal, JSON.stringify(bad))
  }
  assert.equal(formatClaimsRegister({ source: "s", claims: [] }), "Claims register: s (0 claims)\nVerdicts: none\n")
})

test("the planner route takes its verdicts from the snapshot", () => {
  const route = read("app/api/osiris/plan/route.ts")
  assert.match(route, /verdict: CLAIM_VERDICTS\.LAMBDA_PHI/)
  assert.match(route, /verdict: CLAIM_VERDICTS\.THETA_LOCK/)
  assert.match(route, /verdict: CLAIM_VERDICTS\.PHI_THRESHOLD/)
  assert.doesNotMatch(route, /verdict: "/)
})

test("the site-wide metrics strip says its numbers are not measured", () => {
  const bar = read("components/quantum-metrics-bar.tsx")
  assert.match(bar, /Math\.random\(\)/) // still generated in the browser
  assert.match(bar, /Demo values · not measured/)
  assert.match(bar, /claimStatus\("CCCE_METRICS"\)/)
  assert.match(bar, /claimStatus\("TAU_PHASE"\)/)
})

test("the terminal offers `claims` as a read-only command on the contract's route", () => {
  const route = read("app/api/osiris/workbench/terminal/route.ts")
  assert.match(route, /const COMMANDS = \["help", "status", "repos", "governance", "jobs", "receipts", "claims", "examples"\] as const/)
  assert.match(route, /formatClaimsRegister\(await requestWorkbench\("claims"\)\)/)
  assert.match(read("lib/osiris/workbench.ts"), /claims: "\/api\/v1\/research\/claims"/)
  assert.match(read("components/osiris-terminal.tsx"), /receipts, claims, examples, clear/)
})
