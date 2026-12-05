// Phase 2 unit, conformance, scientific, and adversarial security tests:
// - RFC 8785 (JCS) canonicalization & strict I-JSON duplicate-key-rejecting parser (TS + Python parity)
// - Evidence Receipt v2 (osiris.evidence-receipt.v2) & Legacy v1 Bell fixture verification + tamper detection
// - Append-only hash-chained Evidence Ledger (intent, idempotency, chain tamper, truncation checkpoint, inclusion proof)
// - OSIRIS CLI Execution Capsule v1 (UNSIGNED browser default, Ed25519 signature policy, replay & expiration defense)
// - Adaptive QEC 14-case scientific validation suite (all 3 X locations, logical states, weight-2 & Z negative controls, noisy regimes)
// - Equivalence classifications (UNITARY_EQUIVALENT <=8Q, STATE-SPECIFIC AGREEMENT 9..12Q, UNVERIFIED-EQUIVALENCE >12Q/reset)
// - Governed Copilot tool loop (measured depth/2Q reductions, baseSourceSha256 stale-buffer rejection, non-unitary confirmation gate)
import { test } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  ADAPTIVE_QEC_SOURCE,
  runAdaptiveQecValidationSuite,
} from "../lib/quantum/adaptive-qec.ts"
import { opsFromGates } from "../lib/quantum/circuit-ops.ts"
import {
  compileSource,
  MAX_COMPILE_QUBITS,
  MAX_QUBITS,
  QUANTUM_TEMPLATES,
  sha256Hex,
  simulateSource,
} from "../lib/quantum/engine.ts"
import { checkEquivalence } from "../lib/quantum/equivalence.ts"
import {
  buildEvidenceReceiptV2,
  getReceiptV2CanonicalPreimageJson,
  verifyEvidenceReceiptBundle,
} from "../lib/quantum/evidence-receipt.ts"
import {
  compareUtf16CodeUnits,
  jcsCanonicalize,
  parseJsonStrict,
} from "../lib/osiris/jcs.ts"
import {
  EvidenceLedger,
  GENESIS_PREV_HASH,
  verifyLedgerChain,
} from "../lib/osiris/evidence-ledger.ts"
import {
  buildExecutionCapsule,
  formatCapsuleCliCommand,
  getCapsuleCanonicalPreimageJson,
  verifyExecutionCapsule,
} from "../lib/osiris/capsule.ts"
import {
  runDeterministicCopilotTurn,
  toolInspectExecutionPolicy,
  toolOptimizeCircuit,
  validatePatchApplication,
} from "../lib/osiris/copilot-tools.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

function verifyEd25519Node({ messageUtf8, signatureHex, publicKeyPem }) {
  try {
    return crypto.verify(
      null,
      Buffer.from(messageUtf8, "utf8"),
      publicKeyPem,
      Buffer.from(signatureHex, "hex"),
    )
  } catch {
    return false
  }
}

test("P2-SCHEMAS: all five versioned JSON schemas exist and parse under strict I-JSON rules", () => {
  const schemaFiles = [
    ["schemas/execution-request.schema.json", "osiris.execution-request.v1"],
    ["schemas/execution-result.schema.json", "osiris.execution-result.v1"],
    ["schemas/evidence-receipt.schema.json", "osiris.evidence-receipt.v2"],
    ["schemas/execution-capsule.schema.json", "osiris.execution-capsule.v1"],
    ["schemas/execution-event.schema.json", "osiris.execution-event.v1"],
  ]
  for (const [rel, expectedConst] of schemaFiles) {
    assert.ok(existsSync(path.join(ROOT, rel)), `Missing schema ${rel}`)
    const parsed = parseJsonStrict(read(rel))
    assert.equal(parsed.properties.schema_version.const, expectedConst)
  }
})

test("P2-JCS: RFC 8785 UTF-16 code-unit key sorting, IEEE-754 number formatting, and strict duplicate-key rejection", () => {
  // Astral U+1F600 (UTF-16: 0xD83D, 0xDE00) must sort BEFORE BMP U+E000 (UTF-16: 0xE000)
  assert.ok(compareUtf16CodeUnits("\ud83d\ude00", "\ue000") < 0)
  const sample = {
    "\ue000": "bmp",
    "\ud83d\ude00": "astral",
    "11": 530,
    "00": 494,
    "2": "two",
    "10": "ten",
    numbers: [-0, 0, 1e-6, 1e-7, 1e20, 1e21, 4.5],
    controls: "\b\t\n\f\r\x00\x1f\"\\/",
  }
  const canonical = jcsCanonicalize(sample)
  assert.equal(
    canonical,
    '{"00":494,"10":"ten","11":530,"2":"two","controls":"\\b\\t\\n\\f\\r\\u0000\\u001f\\"\\\\/","numbers":[0,0,0.000001,1e-7,100000000000000000000,1e+21,4.5],"😀":"\u0061stral","\ue000":"bmp"}',
  )

  // Rejects non-JSON values & unpaired surrogates
  assert.throws(() => jcsCanonicalize(NaN), TypeError)
  assert.throws(() => jcsCanonicalize(Infinity), TypeError)
  assert.throws(() => jcsCanonicalize({ a: undefined }), TypeError)
  assert.throws(() => jcsCanonicalize("\ud800"), TypeError)

  // Strict parser rejects duplicate keys at root and nested levels, trailing tokens, leading zeros, unpaired surrogates
  assert.throws(() => parseJsonStrict('{"a":1,"a":2}'), /Duplicate object key "a"/)
  assert.throws(() => parseJsonStrict('{"nested":{"x":true,"x":false}}'), /Duplicate object key "x"/)
  assert.throws(() => parseJsonStrict('{"a":01}'), SyntaxError)
  assert.throws(() => parseJsonStrict('{"a":1} trailing'), SyntaxError)
  assert.throws(() => parseJsonStrict('{"a":"\\uD800"}'), SyntaxError)

  // Prototype pollution guard: "__proto__" is defined as an own enumerable data property without mutating prototype
  const protoObj = parseJsonStrict('{"__proto__":{"polluted":true},"safe":1}')
  assert.equal(({}).polluted, undefined)
  assert.equal(Object.prototype.hasOwnProperty.call(protoObj, "__proto__"), true)
})

test("P2-RECEIPT: Bell fixture v1 & v2 digests, 6-dimension verification, 1-shot tamper failure, and TS <-> Python parity", () => {
  const bell = QUANTUM_TEMPLATES.find((t) => t.id === "bell-2q")
  const sim = simulateSource(bell.source, {
    shots: 1024,
    seed: 42,
    noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
    timestamp: "2026-11-30T00:00:00.000Z",
  })
  assert.equal(sim.ok, true)
  assert.deepEqual(sim.counts, { "00": 494, "11": 530 })

  const bundle = buildEvidenceReceiptV2(sim, {
    source: bell.source,
    templateId: "bell-2q",
    executionMode: "web-worker-ts",
    createdAt: "2026-11-30T00:00:00.000Z",
  })

  // Exact v1 and v2 digest reproduction
  assert.equal(
    bundle.receipt.source_sha256,
    "9f9c2d93bdcdab0e8532a1021992d0d98d13ea950f2b909a4951e3670c646151",
  )
  assert.equal(
    bundle.receipt.qasm_sha256,
    "d968a17773b836bfcab2ce5eebf273c94697438547217c362f734c9c94bb0ffa",
  )
  assert.equal(
    bundle.receipt.legacy_v1_output_sha256,
    "bb6158efeec83f680a220036ff9fb59b889e6172094854f5951c65ea4474f5e1",
  )
  assert.equal(
    bundle.receipt.legacy_v1_receipt_sha256,
    "174437a509c496cc80541f1e99b5413cf19e4717abc8bd0dbe907ab0ec57ec9f",
  )
  assert.equal(
    bundle.receipt.output_sha256,
    "75aaceb741ced419dcf46139e6147fac764a2967c36a8b8e31a6b19562af4293",
  )
  assert.equal(
    bundle.receipt.receipt_sha256,
    "6b51f3e2762fab660f9ffa34af7b8d1117445ef216552dde595ca594e09628b9",
  )

  const report = verifyEvidenceReceiptBundle(JSON.stringify(bundle))
  assert.equal(report.ok, true)
  assert.equal(report.detected_version, "v2-rfc8785")
  assert.deepEqual(report.dimensions, {
    payload_integrity: "INTEGRITY_VERIFIED",
    signature_validity: "UNSIGNED",
    signer_trust: "NO_SIGNATURE",
    ledger_inclusion: "NOT_IN_LEDGER",
    execution_provenance: "SIMULATED",
    hardware_provenance: "SIMULATION_ONLY",
  })

  // Mandatory acceptance tamper check: 1-shot mutation (00=495, 11=529) keeping sum=1024 fails both TS and Python verifiers
  const tampered1Shot = structuredClone(bundle)
  tampered1Shot.receipt.output_digest.counts = { "00": 495, "11": 529 }
  const repTampered = verifyEvidenceReceiptBundle(tampered1Shot)
  assert.equal(repTampered.ok, false)
  assert.equal(repTampered.dimensions.payload_integrity, "DIGEST_MISMATCH")

  // Cross-verify in Python independent verifier subprocess
  const pyOut = execFileSync(
    "python3",
    [
      "-c",
      `import sys, json; from worker.osiris_receipt_verifier import verify_evidence_receipt_bundle; ` +
        `b = json.loads(sys.stdin.read()); ` +
        `r_ok = verify_evidence_receipt_bundle(b["valid"]); ` +
        `r_bad = verify_evidence_receipt_bundle(b["tampered"]); ` +
        `print(json.dumps({"ok": r_ok["ok"], "sha": r_ok["computed_receipt_sha256"], "bad_ok": r_bad["ok"], "bad_dim": r_bad["dimensions"]["payload_integrity"]}))`,
    ],
    {
      cwd: ROOT,
      input: JSON.stringify({ valid: bundle, tampered: tampered1Shot }),
      encoding: "utf8",
    },
  )
  const pyRes = JSON.parse(pyOut)
  assert.equal(pyRes.ok, true)
  assert.equal(pyRes.sha, bundle.receipt.receipt_sha256)
  assert.equal(pyRes.bad_ok, false)
  assert.equal(pyRes.bad_dim, "DIGEST_MISMATCH")

  // Signed receipt verification (trusted vs untrusted signer)
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString()
  const preimageJson = getReceiptV2CanonicalPreimageJson(bundle.receipt)
  const sigHex = crypto.sign(null, Buffer.from(preimageJson, "utf8"), privateKey).toString("hex")

  const signedBundle = structuredClone(bundle)
  signedBundle.receipt.signature = {
    status: "SIGNED",
    algorithm: "Ed25519",
    key_id: "lab-key-1",
    public_key_pem: pubPem,
    signature_hex: sigHex,
  }

  const repTrusted = verifyEvidenceReceiptBundle(signedBundle, {
    trustedSigners: { "lab-key-1": pubPem },
    verifyEd25519Signature: verifyEd25519Node,
  })
  assert.equal(repTrusted.ok, true)
  assert.equal(repTrusted.dimensions.signature_validity, "SIGNATURE_VALID")
  assert.equal(repTrusted.dimensions.signer_trust, "SIGNER_TRUSTED")

  const repUntrusted = verifyEvidenceReceiptBundle(signedBundle, {
    trustedSigners: {},
    verifyEd25519Signature: verifyEd25519Node,
  })
  assert.equal(repUntrusted.ok, true)
  assert.equal(repUntrusted.dimensions.signature_validity, "SIGNATURE_VALID")
  assert.equal(repUntrusted.dimensions.signer_trust, "SIGNER_UNTRUSTED")
})

test("P2-LEDGER: append-only EvidenceLedger enforces intent-first, idempotency, hash chain integrity, and checkpoint truncation detection", () => {
  const bell = QUANTUM_TEMPLATES.find((t) => t.id === "bell-2q")
  const sim = simulateSource(bell.source, { shots: 1024, seed: 42, timestamp: "2026-11-30T00:00:00.000Z" })
  const bundle = buildEvidenceReceiptV2(sim, {
    source: bell.source,
    templateId: "bell-2q",
    createdAt: "2026-11-30T00:00:00.000Z",
  })

  const ledger = new EvidenceLedger("test-ledger-v1")
  const r1 = ledger.recordExecutionIntent({
    requestId: "req-1",
    idempotencyKey: "idem-1",
    requestSha256: "a".repeat(64),
    sourceSha256: bundle.receipt.source_sha256,
    qasmSha256: bundle.receipt.qasm_sha256,
    target: "browser-statevector-ts",
    hardware: false,
    timestamp: "2026-11-30T00:00:00.000Z",
  })
  assert.equal(r1.kind, "RESERVED")
  assert.equal(r1.entry.sequence, 0)
  assert.equal(r1.entry.previous_entry_sha256, GENESIS_PREV_HASH)

  // Same idempotencyKey with different requestSha256 -> CONFLICT
  const rConflict = ledger.recordExecutionIntent({
    requestId: "req-2",
    idempotencyKey: "idem-1",
    requestSha256: "b".repeat(64),
    sourceSha256: bundle.receipt.source_sha256,
    qasmSha256: bundle.receipt.qasm_sha256,
    target: "browser-statevector-ts",
    hardware: false,
  })
  assert.equal(rConflict.kind, "CONFLICT")

  ledger.recordAuthDisposition({
    requestId: "req-1",
    idempotencyKey: "idem-1",
    allowed: true,
    scope: "local:sim-only",
    signerStatus: "UNSIGNED",
    reason: "local sim",
    timestamp: "2026-11-30T00:00:01.000Z",
  })
  ledger.recordExecutionStart({
    requestId: "req-1",
    idempotencyKey: "idem-1",
    executor: "dna-lang-ts-statevector",
    executionMode: "web-worker-ts",
    timestamp: "2026-11-30T00:00:02.000Z",
  })
  ledger.recordTerminalOutcome({
    requestId: "req-1",
    idempotencyKey: "idem-1",
    status: "COMPLETED",
    outputSha256: bundle.receipt.output_sha256,
    errorCode: null,
    timestamp: "2026-11-30T00:00:03.000Z",
  })
  const { proof } = ledger.includeReceipt(bundle.receipt, {
    requestId: "req-1",
    idempotencyKey: "idem-1",
    timestamp: "2026-11-30T00:00:04.000Z",
  })

  // Same idempotencyKey after completion -> REPLAY with receipt_sha256
  const rReplay = ledger.recordExecutionIntent({
    requestId: "req-1",
    idempotencyKey: "idem-1",
    requestSha256: "a".repeat(64),
    sourceSha256: bundle.receipt.source_sha256,
    qasmSha256: bundle.receipt.qasm_sha256,
    target: "browser-statevector-ts",
    hardware: false,
  })
  assert.equal(rReplay.kind, "REPLAY")
  assert.equal(rReplay.terminal_receipt_sha256, bundle.receipt.receipt_sha256)

  // Verify ledger inclusion dimension transitions from NOT_IN_LEDGER -> INCLUDED_VERIFIED
  const bundleWithProof = structuredClone(bundle)
  bundleWithProof.receipt.ledger_proof = proof
  const verifiedInLedger = verifyEvidenceReceiptBundle(bundleWithProof, {
    verifyLedgerProof: (p, sha) => ledger.verifyReceiptInclusion(p, sha),
  })
  assert.equal(verifiedInLedger.ok, true)
  assert.equal(verifiedInLedger.dimensions.ledger_inclusion, "INCLUDED_VERIFIED")

  // Chain verification & adversarial tamper / truncation tests
  const entries = ledger.getEntries()
  const checkpoint = ledger.getCheckpoint()
  assert.equal(verifyLedgerChain(entries, checkpoint).ok, true)

  // Mutating middle entry breaks chain
  const mutatedEntries = structuredClone(entries)
  mutatedEntries[2].payload.executor = "tampered-executor"
  const mutatedCheck = verifyLedgerChain(mutatedEntries, checkpoint)
  assert.equal(mutatedCheck.ok, false)
  assert.equal(mutatedCheck.failed_sequence, 2)

  // Truncating tail entry fails against pinned checkpoint
  const truncatedEntries = entries.slice(0, entries.length - 1)
  const truncatedCheck = verifyLedgerChain(truncatedEntries, checkpoint)
  assert.equal(truncatedCheck.ok, false)
  assert.match(truncatedCheck.error ?? "", /Ledger truncation detected/)
})

test("P2-CAPSULE: content-addressed capsule handoff for >12Q, Ed25519 privileged gate, expiration, and replay defense", () => {
  // 13-qubit circuit compiles cleanly (MAX_COMPILE_QUBITS=64) but simulateSource rejects browser run (>12Q)
  const qasm13 = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[13] q;",
    "bit[13] c;",
    "h q[0];",
    "cx q[0], q[12];",
    "measure q -> c;",
  ].join("\n")

  const compiled13 = compileSource(qasm13)
  assert.equal(compiled13.ok, true)
  assert.equal(compiled13.numQubits, 13)
  assert.equal(MAX_QUBITS, 12)
  assert.equal(MAX_COMPILE_QUBITS, 64)

  const sim13 = simulateSource(qasm13)
  assert.equal(sim13.ok, false)
  assert.equal(sim13.status, "REJECTED")
  assert.match(sim13.compile.diagnostics[0].message, /BROWSER_QUBIT_LIMIT_EXCEEDED/)

  const policy13 = toolInspectExecutionPolicy(qasm13)
  assert.equal(policy13.browserEligible, false)
  assert.equal(policy13.requiresCliCapsuleHandoff, true)
  assert.equal(policy13.handoffReason, "QUBIT_COUNT_EXCEEDS_BROWSER_LIMIT")

  const capsule13 = buildExecutionCapsule({
    source: qasm13,
    shots: 1024,
    seed: 42,
    issuedAt: "2026-11-30T00:00:00.000Z",
    ttlSeconds: 3600,
  })
  assert.equal(capsule13.signature.status, "UNSIGNED")
  assert.equal(capsule13.handoff_reason, "QUBIT_COUNT_EXCEEDS_BROWSER_LIMIT")
  assert.equal(capsule13.scope, "local:sim-only")
  const cmds = formatCapsuleCliCommand(capsule13)
  assert.equal(cmds.specCommand, `osiris run --capsule ./${cmds.capsuleFilename}`)
  assert.equal(cmds.capsuleFilename, `osiris-capsule-${capsule13.capsule_sha256.slice(0, 12)}.json`)

  const seenNonces = new Set()
  const ver1 = verifyExecutionCapsule(capsule13, {
    nowIso: "2026-11-30T00:10:00.000Z",
    seenNonces,
  })
  assert.equal(ver1.ok, true)
  assert.equal(ver1.allowed_to_execute, true)

  // Replay of same nonce rejected
  const verReplay = verifyExecutionCapsule(capsule13, {
    nowIso: "2026-11-30T00:10:01.000Z",
    seenNonces,
  })
  assert.equal(verReplay.ok, false)
  assert.equal(verReplay.error_code, "CAPSULE_REPLAY_DETECTED")

  // Expired capsule rejected
  const verExpired = verifyExecutionCapsule(capsule13, {
    nowIso: "2026-11-30T02:00:00.000Z",
  })
  assert.equal(verExpired.ok, false)
  assert.equal(verExpired.error_code, "CAPSULE_EXPIRED")

  // Unsigned hardware=true capsule rejected fail-closed
  const hwUnsigned = buildExecutionCapsule({
    source: qasm13,
    hardware: true,
    issuedAt: "2026-11-30T00:00:00.000Z",
    ttlSeconds: 3600,
  })
  const verHwUnsigned = verifyExecutionCapsule(hwUnsigned, {
    nowIso: "2026-11-30T00:10:00.000Z",
  })
  assert.equal(verHwUnsigned.ok, false)
  assert.equal(verHwUnsigned.error_code, "PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE")

  // Signed hardware=true capsule with trusted Ed25519 key accepted
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString()
  const hwPreimage = getCapsuleCanonicalPreimageJson(hwUnsigned)
  const hwSigHex = crypto.sign(null, Buffer.from(hwPreimage, "utf8"), privateKey).toString("hex")
  const hwSigned = structuredClone(hwUnsigned)
  hwSigned.signature = {
    status: "SIGNED",
    algorithm: "Ed25519",
    key_id: "hw-authority-1",
    public_key_pem: pubPem,
    signature_hex: hwSigHex,
  }
  const verHwTrusted = verifyExecutionCapsule(hwSigned, {
    nowIso: "2026-11-30T00:10:00.000Z",
    trustedSigners: { "hw-authority-1": pubPem },
    verifyEd25519Signature: verifyEd25519Node,
  })
  assert.equal(verHwTrusted.ok, true)
  assert.equal(verHwTrusted.allowed_to_execute, true)
  assert.equal(verHwTrusted.signature_validity, "SIGNATURE_VALID")
  assert.equal(verHwTrusted.signer_trust, "SIGNER_TRUSTED")
})

test("P2-QEC-SCIENTIFIC-VALIDATION: 14-case Adaptive QEC validation suite passes positive and negative controls", () => {
  const report = runAdaptiveQecValidationSuite(512, 42)
  assert.equal(report.ok, true)
  assert.equal(report.cases.length, 14)
  assert.equal(report.codeParameters.bitFlipDistance, 3)
  assert.equal(report.codeParameters.phaseFlipDistance, 1)
  assert.equal(report.codeParameters.correctsSingleBitFlip, true)
  assert.equal(report.codeParameters.correctsPhaseFlip, false)

  for (const c of report.cases) {
    assert.equal(c.passedValidation, true, `QEC validation case ${c.id} failed: ${JSON.stringify(c)}`)
  }
})

test("P2-EQUIVALENCE-SEMANTICS: checkEquivalence distinguishes UNITARY_EQUIVALENT (<=8Q), STATE-SPECIFIC AGREEMENT (9..12Q), and UNVERIFIED-EQUIVALENCE (>12Q/reset)", () => {
  // 2Q circuit -> UNITARY_EQUIVALENT
  const c2 = compileSource("OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];")
  const eq2 = checkEquivalence(opsFromGates(c2.gates), opsFromGates(c2.gates), 2)
  assert.equal(eq2.status, "EQUIVALENT")
  assert.equal(eq2.classification, "UNITARY_EQUIVALENT")

  // 10Q circuit -> STATE-SPECIFIC AGREEMENT (only |0...0⟩ checked)
  const c10 = compileSource("OPENQASM 3.0;\nqubit[10] q;\nh q[0];\ncx q[0], q[9];")
  const eq10 = checkEquivalence(opsFromGates(c10.gates), opsFromGates(c10.gates), 10)
  assert.equal(eq10.status, "EQUIVALENT")
  assert.equal(eq10.classification, "STATE-SPECIFIC AGREEMENT")

  // 13Q circuit -> UNVERIFIED-EQUIVALENCE
  const c13 = compileSource("OPENQASM 3.0;\nqubit[13] q;\nh q[0];\ncx q[0], q[12];")
  const eq13 = checkEquivalence(opsFromGates(c13.gates), opsFromGates(c13.gates), 13)
  assert.equal(eq13.status, "UNVERIFIED")
  assert.equal(eq13.classification, "UNVERIFIED-EQUIVALENCE")

  // Reset in circuit -> UNVERIFIED-EQUIVALENCE
  const cReset = compileSource("OPENQASM 3.0;\nqubit[2] q;\nh q[0];\nreset q[0];")
  const eqReset = checkEquivalence(opsFromGates(cReset.gates), opsFromGates(cReset.gates), 2)
  assert.equal(eqReset.status, "UNVERIFIED")
  assert.equal(eqReset.classification, "UNVERIFIED-EQUIVALENCE")
})

test("P2-COPILOT-GOVERNED-PATCH: deterministic tool loop computes measured depth reduction, rejects stale buffers, and gates non-unitary patches", () => {
  const turn = runDeterministicCopilotTurn({
    prompt: "Explain this circuit and optimize its gate depth",
    activeFile: "adaptive_qec.dna",
    activeSource: ADAPTIVE_QEC_SOURCE,
    seed: 20261130,
  })

  assert.equal(turn.toolCalls.length, 5)
  assert.ok(turn.patch)
  assert.equal(turn.patch.beforeMetrics.depth, 23)
  assert.equal(turn.patch.afterMetrics.depth, 15)
  assert.equal(turn.patch.depthDelta, -8)
  assert.equal(turn.patch.equivalence.classification, "UNITARY_EQUIVALENT")
  assert.equal(turn.patch.requiresNonUnitaryConfirmation, false)
  assert.equal(turn.patch.baseSourceSha256, sha256Hex(ADAPTIVE_QEC_SOURCE))

  // Valid application on unchanged buffer
  const checkOk = validatePatchApplication(turn.patch, ADAPTIVE_QEC_SOURCE, false)
  assert.equal(checkOk.allowed, true)
  assert.equal(checkOk.errorCode, null)

  // Stale buffer rejection when editor source changed after patch generation
  const checkStale = validatePatchApplication(
    turn.patch,
    ADAPTIVE_QEC_SOURCE + "\n// user edited buffer\n",
    false,
  )
  assert.equal(checkStale.allowed, false)
  assert.equal(checkStale.errorCode, "STALE_BUFFER_SHA256_MISMATCH")

  // 10Q circuit patch has STATE-SPECIFIC AGREEMENT and requires explicit user confirmation
  const qasm10 = "OPENQASM 3.0;\nqubit[10] q;\nh q[0];\nh q[0];\ncx q[0], q[9];\n"
  const opt10 = toolOptimizeCircuit(qasm10, { filePath: "ghz10.qasm" })
  assert.equal(opt10.ok, true)
  assert.ok(opt10.patch)
  assert.equal(opt10.patch.equivalence.classification, "STATE-SPECIFIC AGREEMENT")
  assert.equal(opt10.patch.requiresNonUnitaryConfirmation, true)

  const checkUnconfirmed = validatePatchApplication(opt10.patch, qasm10, false)
  assert.equal(checkUnconfirmed.allowed, false)
  assert.equal(checkUnconfirmed.errorCode, "CONFIRMATION_REQUIRED_FOR_NON_UNITARY_EQUIVALENCE")

  const checkConfirmed = validatePatchApplication(opt10.patch, qasm10, true)
  assert.equal(checkConfirmed.allowed, true)
})
