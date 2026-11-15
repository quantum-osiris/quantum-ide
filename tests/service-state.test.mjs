// Tests for the display model of the local OSIRIS service's state (lib/osiris/service-state.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chainLine, summariseReceipts, summariseStatus } from "../lib/osiris/service-state.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

/** GET /api/v1/meta as the IDE API contract defines it, wrapped as the status route returns it. */
const STATUS = {
  connected: true,
  backend: {
    api_version: "1.0.0",
    service: "osiris-ide-api",
    contract_sha256: "sha256:e6dd",
    evidence_labels: ["IMPLEMENTED", "TESTED", "SIMULATED", "MEASURED"],
    github_writes_via_api: false,
  },
}

const row = (kind, ts, hash, payload = {}) => ({ hash, kind, node: "node-beta", payload, prev: "00", ts })

/** GET /api/v1/governance/receipts: two chains, each with its rows. */
const RECEIPTS = {
  api_version: "1.0.0",
  slice: {
    path: "slice_receipts.jsonl",
    chain_valid: true,
    count: 2,
    rows: [
      row("slice.evidence", "2026-11-15T12:12:58Z", "aa".repeat(32), { evidence_class: "SIMULATED" }),
      row("slice.evidence", "2026-11-15T12:13:00Z", "bb".repeat(32), { evidence_class: "SIMULATED" }),
    ],
  },
  github: {
    path: "github_receipts.jsonl",
    chain_valid: true,
    count: 1,
    rows: [row("github.proposal.denied", "2026-11-15T12:12:59Z", "cc".repeat(32), { decision: "DENY" })],
  },
}

test("a connected service is described by what it reports", () => {
  assert.deepEqual(summariseStatus(true, STATUS), {
    connected: true,
    service: "osiris-ide-api",
    apiVersion: "1.0.0",
    contract: "sha256:e6dd",
    githubWritesViaApi: false,
  })
  // The contract allows a null contract hash.
  assert.equal(summariseStatus(true, { ...STATUS, backend: { ...STATUS.backend, contract_sha256: null } }).contract, null)
})

test("GitHub writes are reported as the service states them, not assumed", () => {
  const enabled = summariseStatus(true, { ...STATUS, backend: { ...STATUS.backend, github_writes_via_api: true } })
  assert.equal(enabled.connected && enabled.githubWritesViaApi, true)
  // If the service does not say, the panel does not claim either way.
  const { github_writes_via_api: _omitted, ...silent } = STATUS.backend
  assert.equal(summariseStatus(true, { connected: true, backend: silent }).connected, false)
  assert.equal(summariseStatus(true, { connected: true, backend: { ...STATUS.backend, github_writes_via_api: "false" } }).connected, false)
})

test("anything but a well-formed connected answer is not connected", () => {
  assert.deepEqual(summariseStatus(false, { ok: false, error: "OSIRIS backend is disconnected." }), { connected: false, reason: "OSIRIS backend is disconnected." })
  assert.equal(summariseStatus(false, STATUS).connected, false, "a failed HTTP status")
  assert.equal(summariseStatus(true, { connected: "true", backend: STATUS.backend }).connected, false)
  assert.equal(summariseStatus(true, { connected: true }).connected, false)
  assert.equal(summariseStatus(true, { connected: true, backend: { service: "x" } }).connected, false)
  for (const body of [null, undefined, "connected", 1, []]) assert.equal(summariseStatus(true, body).connected, false)
})

test("receipts are summarised per chain, with the newest across both chains first", () => {
  const summary = summariseReceipts(RECEIPTS)
  assert.deepEqual(summary.chains, [
    { name: "slice", count: 2, chainValid: true, evidenceClasses: ["SIMULATED"] },
    { name: "github", count: 1, chainValid: true, evidenceClasses: [] },
  ])
  assert.deepEqual(summary.latest.map((r) => [r.chain, r.ts, r.hash.slice(0, 2)]), [
    ["slice", "2026-11-15T12:13:00Z", "bb"],
    ["github", "2026-11-15T12:12:59Z", "cc"],
    ["slice", "2026-11-15T12:12:58Z", "aa"],
  ])
  assert.equal(summariseReceipts(RECEIPTS, 1).latest.length, 1)
  assert.equal(summariseReceipts(RECEIPTS, 0).latest.length, 0)
})

test("every evidence class on a chain is listed, so a class other than SIMULATED would show", () => {
  const mixed = structuredClone(RECEIPTS)
  mixed.slice.rows[0].payload.evidence_class = "MEASURED"
  assert.deepEqual(summariseReceipts(mixed).chains[0].evidenceClasses, ["MEASURED", "SIMULATED"])
})

test("chain validity is shown only as the service reports it", () => {
  // The contract does not require chain_valid on the github chain.
  const silent = structuredClone(RECEIPTS)
  delete silent.github.chain_valid
  assert.equal(summariseReceipts(silent).chains[1].chainValid, null)
  const broken = structuredClone(RECEIPTS)
  broken.slice.chain_valid = false
  assert.equal(summariseReceipts(broken).chains[0].chainValid, false)

  assert.equal(chainLine({ name: "slice", count: 25, chainValid: true, evidenceClasses: ["SIMULATED"] }), "Simulator receipts: 25, chain valid, evidence class SIMULATED")
  assert.equal(chainLine({ name: "github", count: 3, chainValid: null, evidenceClasses: [] }), "GitHub governance receipts: 3, validity not reported")
  assert.equal(chainLine({ name: "slice", count: 2, chainValid: false, evidenceClasses: [] }), "Simulator receipts: 2, CHAIN NOT VALID")
})

test("a receipts answer in another shape shows nothing", () => {
  const without = (chain) => { const copy = structuredClone(RECEIPTS); delete copy[chain]; return copy }
  const cases = [
    null, "receipts", [], {},
    without("slice"), without("github"),
    { ...RECEIPTS, slice: { ...RECEIPTS.slice, count: "2" } },
    { ...RECEIPTS, slice: { ...RECEIPTS.slice, rows: {} } },
    { ...RECEIPTS, github: { ...RECEIPTS.github, rows: [{ kind: "x", ts: "t" }] } },
    { ...RECEIPTS, github: { ...RECEIPTS.github, rows: [null] } },
  ]
  for (const bad of cases) assert.equal(summariseReceipts(bad), null, JSON.stringify(bad)?.slice(0, 80))
})

test("the panel reads the status route and the governed receipts command, and computes nothing itself", () => {
  const panel = read("components/osiris-service-state.tsx")
  assert.match(panel, /const STATUS_ROUTE = "\/api\/osiris\/workbench\/status"/)
  assert.match(panel, /runGovernedCommand\("receipts"\)/)
  assert.match(panel, /summariseStatus\(/)
  assert.match(panel, /summariseReceipts\(/)
  assert.doesNotMatch(panel, /Math\.random|setInterval/)
})

test("the Bridge and the Sovereign Stack show the panel", () => {
  for (const page of ["app/osiris-bridge/page.tsx", "app/sovereign-stack/page.tsx"]) {
    const source = read(page)
    assert.match(source, /import \{ OsirisServiceState \} from "@\/components\/osiris-service-state"/, page)
    assert.match(source, /<OsirisServiceState /, page)
  }
  // The Sovereign Stack's animated numbers carry their evidence status next to them.
  const stack = read("app/sovereign-stack/page.tsx")
  assert.match(stack, /Demo values, generated in the browser · not measured/)
  assert.match(stack, /claimStatus\("CCCE_METRICS"\)/)
})
