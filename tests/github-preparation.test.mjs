import assert from "node:assert/strict"
import test from "node:test"
import {
  bindChange, GITHUB_REPOSITORIES, prepareChange, redactCredentialText, safeCircuitName, suggestedDraft,
} from "../lib/horus/github-preparation.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"

const repo = GITHUB_REPOSITORIES[0]
const source = "f".repeat(64)
const draft = suggestedDraft("example.qasm", source, "develop")

test("preparation is scoped to a known repository and distinct, safe Git branches", () => {
  assert.equal(draft.base, "develop")
  assert.equal(draft.head, "circuit/" + source.slice(0, 12))
  assert.equal(suggestedDraft("test.dna", source).base, "main")
  assert.throws(() => prepareChange("arbitrary/repository", draft), /repository/)
  for (const head of [draft.base, "", "main..old", "HEAD", "a.lock/sub", "@{upstream}", "--bad", "bad\nref", "a//b", "ghp_" + "x".repeat(28)]) {
    assert.throws(() => prepareChange(repo, { ...draft, head }), /branch/)
  }
  for (const title of [" ", "two\nlines", "\0hidden", "a".repeat(121)]) {
    assert.throws(() => prepareChange(repo, { ...draft, title }), /title/)
  }
  for (const name of ["../etc.dna", "--help.dna", "ghp_" + "x".repeat(25) + ".dna"]) {
    assert.equal(safeCircuitName(name), "active-circuit.dna")
  }
  assert.equal(safeCircuitName("nested/f.qasm"), "active-circuit.qasm")
})

test("redaction covers PR and commit text, quoted assignments and multiline private keys", () => {
  const change = prepareChange(repo, {
    ...draft,
    title: "Review GITHUB_TOKEN=placeholder",
    message: "Update ghp_" + "x".repeat(26),
    body: 'Study "api_key":"sensitive words"\nBearer private-fixture\n-----BEGIN PRIVATE KEY-----\nopaque==\n-----END PRIVATE KEY-----',
  })
  assert.equal(change.credential_redactions, 5)
  assert.doesNotMatch(JSON.stringify(change), /placeholder|ghp_|sensitive|private-fixture|opaque|BEGIN PRIVATE/)
  assert.match(change.pull_request.title, /REDACTED/)
  assert.equal(redactCredentialText("-----BEGIN PRIVATE KEY-----\ntruncated").value, "[REDACTED_CREDENTIAL]")
})

test("the exported local draft commits to the redacted files and matching provenance", () => {
  const change = prepareChange(repo, draft)
  const files = { "test.dna": "redacted source", "openqasm/active.qasm": "lowered" }
  const original = bindChange(change, files, source)
  assert.equal(original.change_request.delivery, "local_export")
  assert.equal(original.change_request.repository, repo)
  assert.equal(original.change_request.pull_request.draft, true)
  assert.equal(original.change_request.provenance_sha256, source)
  assert.deepEqual(original.change_request.paths, Object.keys(files).sort())
  assert.equal(original.change_request.files_sha256, jcsSha256Hex(files))
  assert.equal(original.change_request_sha256, jcsSha256Hex(original.change_request))
  assert.notEqual(original.change_request_sha256, bindChange(change, { ...files, "test.dna": "edited" }, source).change_request_sha256)
  assert.notEqual(original.change_request_sha256, bindChange(change, files, "0".repeat(64)).change_request_sha256)
})
