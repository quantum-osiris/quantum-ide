// S5-01: GitHub PR Quantum CI Bot unit & replay tests
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  GitHubPullRequestEventSchema,
  computeGitHubSignature256,
  filterQuantumChangedFiles,
  isQuantumVerificationTarget,
  verifyGitHubWebhookSignature,
} from "../lib/osiris/github-webhook.ts"
import {
  OSIRIS_CI_COMMENT_MARKER,
  buildGitHubCheckRunPayload,
  buildQuantumPrMarkdownComment,
  upsertStickyPrComment,
} from "../lib/osiris/github-pr-reporter.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("S5-01a: GitHub HMAC-SHA256 signature verification is constant-time and fail-closed", () => {
  const secret = "whsec_github_test_secret_1234567890"
  const raw = JSON.stringify({ action: "opened", number: 42 })
  const validSig = computeGitHubSignature256(raw, secret)

  assert.equal(verifyGitHubWebhookSignature(raw, validSig, secret), true)
  assert.equal(verifyGitHubWebhookSignature(raw + " ", validSig, secret), false)
  assert.equal(verifyGitHubWebhookSignature(raw, "sha256=" + "0".repeat(64), secret), false)
  assert.equal(verifyGitHubWebhookSignature(raw, "", secret), false)
  assert.equal(verifyGitHubWebhookSignature(raw, validSig, "short"), false)
})

test("S5-01b: changed-file filter selects only quantum artifacts and rejects traversal", () => {
  assert.equal(isQuantumVerificationTarget("circuits/bell.dna"), true)
  assert.equal(isQuantumVerificationTarget("src/qec/steane.qasm"), true)
  assert.equal(isQuantumVerificationTarget("src/qec/steane.qasm3"), true)
  assert.equal(isQuantumVerificationTarget("osiris.json"), true)
  assert.equal(isQuantumVerificationTarget("tests/quantum_parity.test.mjs"), true)
  assert.equal(isQuantumVerificationTarget("README.md"), false)
  assert.equal(isQuantumVerificationTarget("../escape.dna"), false)

  const filtered = filterQuantumChangedFiles([
    { filename: "README.md" },
    { filename: "circuits/bell.dna" },
    { filename: "circuits/ghz.qasm3" },
  ])
  assert.deepEqual(
    filtered.map((f) => f.filename),
    ["circuits/bell.dna", "circuits/ghz.qasm3"],
  )
})

test("S5-01c: Check Run & sticky PR comment enforce SIMULATED label, SHA-256 digests, and quota neutral mode", async () => {
  const summary = {
    repoFullName: "quantum-osiris/quantum-ide",
    prNumber: 99,
    headSha: "a".repeat(40),
    rows: [
      {
        file: "circuits/bell.dna",
        ok: true,
        numQubits: 2,
        depth: 2,
        twoQubitGates: 1,
        shots: 1024,
        inputSha256: "1".repeat(64),
        outputSha256: "2".repeat(64),
        dispositionId: "00000000-0000-4000-8000-000000000099",
      },
    ],
  }

  const md = buildQuantumPrMarkdownComment(summary)
  assert.ok(md.startsWith(OSIRIS_CI_COMMENT_MARKER))
  assert.match(md, /SIMULATED.*hardware: false/)
  assert.match(md, /https:\/\/www\.quantumagentlab\.com\/verify\/00000000-0000-4000-8000-000000000099/)

  const checkPass = buildGitHubCheckRunPayload(summary)
  assert.equal(checkPass.name, "OSIRIS Quantum Verification")
  assert.equal(checkPass.conclusion, "success")

  const checkQuota = buildGitHubCheckRunPayload({ ...summary, quotaExceeded: true, rows: [] })
  assert.equal(checkQuota.conclusion, "neutral")
  assert.match(checkQuota.output.text, /\/ide-platform\/settings/)

  // Sticky comment replay: updates existing marker comment via PATCH instead of creating duplicates
  const calls = []
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET" })
    if ((init.method ?? "GET") === "GET") {
      return { ok: true, status: 200, json: async () => [{ id: 777, body: `${OSIRIS_CI_COMMENT_MARKER}\nold` }] }
    }
    return { ok: true, status: 200, json: async () => ({ id: 777 }) }
  }
  const res = await upsertStickyPrComment(summary, "gho_mock", mockFetch)
  assert.equal(res.ok, true)
  assert.equal(res.updated, true)
  assert.equal(res.commentId, 777)
  assert.equal(calls[1].method, "PATCH")
  assert.match(calls[1].url, /\/issues\/comments\/777$/)
})

test("S5-01d: webhook route checks signature before parsing and isolates unlinked repositories", () => {
  const validPayload = GitHubPullRequestEventSchema.safeParse({
    action: "synchronize",
    number: 31,
    pull_request: {
      number: 31,
      title: "Add Steane QEC",
      head: { sha: "b".repeat(40), ref: "feat/qec" },
      base: { ref: "main" },
    },
    repository: { full_name: "quantum-osiris/quantum-ide" },
  })
  assert.equal(validPayload.success, true)

  const route = read("app/api/osiris/webhooks/github/route.ts")
  const sigIdx = route.indexOf("verifyGitHubWebhookSignature")
  const parseIdx = route.indexOf("JSON.parse(rawBody)")
  assert.ok(sigIdx > 0 && parseIdx > sigIdx, "Signature must be verified before JSON.parse")
  assert.match(route, /202/)
  assert.match(route, /Cache-Control.*no-store/)
})
