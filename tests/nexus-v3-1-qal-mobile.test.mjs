import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import {
  auditDraftAgainstGroundingCorpus,
  buildGroundingCorpusSnapshot,
  CANONICAL_EXECUTION_CLASSES,
  extractBearerToken,
  GROUNDING_CORPUS_SCHEMA,
} from "../lib/osiris/grounding-corpus.ts"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

test("NEXUS-V3.1-DISPATCH-ROUTE: fixes Fold 8 edgeBridgePort=8080, gemma3:1b, and requires explicitUserTap without .default(true)", () => {
  const src = readFileSync(path.join(ROOT, "app/api/osiris/substrate/dispatch/route.ts"), "utf8")
  assert.match(src, /edgeBridgePort:\s*8080\b/)
  assert.doesNotMatch(src, /edgeBridgePort:\s*18080\b/)
  assert.match(src, /localOllamaModel:\s*"gemma3:1b"/)
  assert.match(src, /explicitUserTap:\s*z\.boolean\(\)\s*,/)
  assert.doesNotMatch(src, /explicitUserTap:\s*z\.boolean\(\)\.default\(true\)/)
  assert.match(src, /explicitUserTapClaimed:\s*explicitUserTap/)
})

test("NEXUS-V3.1-BENCHMARKS-BEARER-RLS: supports Authorization Bearer JWT under publishable-key RLS without service_role keys", () => {
  const sessionSrc = readFileSync(path.join(ROOT, "lib/osiris-hosted-workspace/session.ts"), "utf8")
  const benchSrc = readFileSync(path.join(ROOT, "app/api/osiris/benchmarks/route.ts"), "utf8")

  assert.match(sessionSrc, /export async function workspaceClientForRequest/)
  assert.doesNotMatch(sessionSrc, /SUPABASE_SERVICE_ROLE_KEY|sb_secret_/)
  assert.match(benchSrc, /workspaceClientForRequest\(request,\s*\{\s*writable:\s*false\s*\}\)/)

  assert.equal(extractBearerToken(null), null)
  assert.equal(extractBearerToken("Basic dXNlcjpwYXNz"), null)
  assert.equal(extractBearerToken("Bearer not-a-jwt"), null)
  assert.equal(
    extractBearerToken("  bearer hdrB64_1.payB64_2.sigB64_3  "),
    "hdrB64_1.payB64_2.sigB64_3",
  )
})

test("NEXUS-V3.1-GROUNDING-CORPUS: deterministic RFC 8785 corpus_sha256, literal dna::}{::lang, and SYS-024/advantage claim stripping", () => {
  const snap1 = buildGroundingCorpusSnapshot()
  const snap2 = buildGroundingCorpusSnapshot()

  assert.equal(snap1.schema, GROUNDING_CORPUS_SCHEMA)
  assert.equal(snap1.canonical_identifier, "dna::}{::lang")
  assert.deepEqual(snap1.execution_classes, [...CANONICAL_EXECUTION_CLASSES])
  assert.match(snap1.corpus_sha256, /^[0-9a-f]{64}$/)
  assert.equal(snap1.corpus_sha256, snap2.corpus_sha256)

  const mixedDraft =
    "Quantum Agent Lab runs 1,024-shot statevector benchmarks with RFC 8785 SHA-256 receipts. " +
    "Our phase lock hits theta_lock = 51.843 deg and F_max = 0.97871. " +
    "This proves exponential quantum advantage today!"

  const audited = auditDraftAgainstGroundingCorpus(mixedDraft)
  assert.equal(
    audited.cleanText,
    "Quantum Agent Lab runs 1,024-shot statevector benchmarks with RFC 8785 SHA-256 receipts.",
  )
  assert.equal(audited.droppedClaims.length, 2)
  assert.ok(audited.violations.some((v) => v.includes("51.843")))
  assert.ok(audited.violations.some((v) => v.includes("0.97871")))
  assert.ok(audited.violations.some((v) => v.includes("quantum advantage")))
  assert.equal(audited.corpusSha256, snap1.corpus_sha256)
})
