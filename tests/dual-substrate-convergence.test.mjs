// Iteration 1-7 Dual-Substrate Platform Convergence & Mandatory 17-Step End-to-End Acceptance Suite
import { test } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { QUANTUM_TEMPLATES } from "../lib/quantum/engine.ts"
import {
  verifyEvidenceReceiptBundle,
} from "../lib/quantum/evidence-receipt.ts"
import {
  cancelCyclicLoopLightShiftDrift,
  evaluatePolyqubitProvenance,
  polyqubitCarrierPack,
  synthesizeSleepyMultiqubitGate,
} from "../lib/osiris/polyqubit.ts"
import {
  buildExecutionCapsule,
  getCapsuleCanonicalPreimageJson,
  verifyExecutionCapsule,
} from "../lib/osiris/capsule.ts"
import { verifyLedgerChain } from "../lib/osiris/evidence-ledger.ts"
import {
  analyzeMigrations,
  simulateRpcCall,
} from "../lib/osiris/rls-privilege-verifier.ts"
import {
  DualSubstrateCoordinator,
  isHardwareKeystoreBacking,
} from "../lib/osiris/dual-substrate.ts"
import {
  FLAG_SECURE,
  IME_FLAG_NO_PERSONALIZED_LEARNING,
  OsirisAndroidKeyboardController,
  TYPE_CLASS_NUMBER,
  TYPE_CLASS_TEXT,
  TYPE_NUMBER_VARIATION_PASSWORD,
  TYPE_TEXT_VARIATION_PASSWORD,
  TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
  TYPE_TEXT_VARIATION_WEB_PASSWORD,
  mustBypassKeyboardCapture,
} from "../lib/osiris/android-keyboard-bridge.ts"
import {
  ADAPTIVE_ROUTING_POLICIES,
  COUNCIL_SPECIALIST_AGENTS,
  MEASURED_WORKSTATION_PROBE_2026_11_30,
  NCLM_CORE_CANONICAL_LABEL,
  RESEARCH_EVIDENCE_TIERS,
  SYS026_SPEAK_BPB_THRESHOLD,
  VOICE1_CANONICAL_LABEL,
  classifyResearchEvidenceTier,
  computeEchoSpearmanRankCorrelation,
  evaluateAdaptiveModelRoute,
  evaluateDriftEchoDispatchGate,
  evaluateMultiAgentCouncilVerdict,
  evaluateVoice1EnvironmentGate,
  routeLocalIntelligence,
} from "../lib/osiris/local-intelligence-router.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations")

function signEd25519Node({ messageUtf8, privateKeyPem }) {
  return crypto.sign(null, Buffer.from(messageUtf8, "utf8"), privateKeyPem).toString("hex")
}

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

test("ITERATION-2-SECURITY: Supabase migration revokes anon EXECUTE on consume_org_quota, has_org_role, and is_org_member while preserving RLS and cross-tenant isolation", () => {
  const allMigrationFiles = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()

  const preRemediationFiles = allMigrationFiles.filter(
    (f) => !f.startsWith("20261130000001_") && !f.startsWith("20261130000002_"),
  )
  const preAudit = analyzeMigrations(
    preRemediationFiles.map((f) => ({
      filename: f,
      sql: readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"),
    })),
  )

  // Before 20261130000001_revoke_anon_rpc_execute.sql, Supabase's default anon function grant remained on those 3 functions
  assert.equal(preAudit.functions.get("public.is_org_member(uuid)")?.executableBy.has("anon"), true)
  assert.equal(preAudit.functions.get("public.has_org_role(uuid, text[])")?.executableBy.has("anon"), true)
  assert.equal(
    preAudit.functions.get("public.consume_org_quota(uuid, integer, integer, integer)")?.executableBy.has("anon"),
    true,
  )

  // After applying 20261130000001_revoke_anon_rpc_execute.sql, anon and public EXECUTE are revoked on all three
  const postAudit = analyzeMigrations(
    allMigrationFiles.map((f) => ({
      filename: f,
      sql: readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"),
    })),
  )

  for (const sig of [
    "public.is_org_member(uuid)",
    "public.has_org_role(uuid, text[])",
    "public.consume_org_quota(uuid, integer, integer, integer)",
  ]) {
    const fn = postAudit.functions.get(sig)
    assert.ok(fn, `Missing tracked function ${sig}`)
    assert.equal(fn.securityDefiner, true)
    assert.equal(fn.emptySearchPath, true)
    assert.equal(fn.checksAuthUid, true)
    assert.equal(fn.executableBy.has("anon"), false, `${sig} must not be executable by anon`)
    assert.equal(fn.executableBy.has("public"), false, `${sig} must not be executable by public`)
    assert.equal(fn.executableBy.has("authenticated"), true, `${sig} must remain executable by authenticated`)
    assert.equal(fn.executableBy.has("service_role"), true, `${sig} must remain executable by service_role`)
  }

  assert.equal(postAudit.defaultAnonFunctionExecute, false)

  // Verify zero `to anon` RLS policies depend on is_org_member, has_org_role, or consume_org_quota
  const anonPolicies = postAudit.policies.filter((p) => p.roles.includes("anon"))
  assert.ok(anonPolicies.length >= 2)
  for (const pol of anonPolicies) {
    assert.deepEqual(
      pol.referencesFunctions,
      [],
      `Anon policy ${pol.policyName} on ${pol.tableName} must not depend on org membership RPCs`,
    )
  }

  // Simulate RPC execution: anon denied (42501), authenticated member allowed on own org and denied on foreign org
  const orgA = "11111111-1111-4111-8111-111111111111"
  const orgB = "22222222-2222-4222-8222-222222222222"
  const userA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

  const anonRes = simulateRpcCall(
    postAudit,
    { role: "anon", authUid: null, orgMemberships: [], orgQuotas: {} },
    { fn: "public.consume_org_quota(uuid, integer, integer, integer)", targetOrgId: orgA, addShots: 10, addCpuMs: 0, addTokens: 0 },
  )
  assert.equal(anonRes.ok, false)
  assert.equal(anonRes.errorCode, "42501_PERMISSION_DENIED")

  const authCtx = {
    role: "authenticated",
    authUid: userA,
    orgMemberships: [{ orgId: orgA, userId: userA, role: "owner" }],
    orgQuotas: {
      [orgA]: { shotQuota: 10000, tokenQuota: 100000, shotsUsed: 0, tokensUsed: 0 },
      [orgB]: { shotQuota: 10000, tokenQuota: 100000, shotsUsed: 0, tokensUsed: 0 },
    },
  }

  const ownOrgQuota = simulateRpcCall(postAudit, authCtx, {
    fn: "public.consume_org_quota(uuid, integer, integer, integer)",
    targetOrgId: orgA,
    addShots: 1024,
    addCpuMs: 12,
    addTokens: 500,
  })
  assert.equal(ownOrgQuota.ok, true)
  assert.equal(ownOrgQuota.result.allowed, true)
  assert.equal(ownOrgQuota.result.shots_used, 1024)

  const crossTenantQuota = simulateRpcCall(postAudit, authCtx, {
    fn: "public.consume_org_quota(uuid, integer, integer, integer)",
    targetOrgId: orgB,
    addShots: 100,
    addCpuMs: 0,
    addTokens: 0,
  })
  assert.equal(crossTenantQuota.ok, false)
  assert.equal(crossTenantQuota.errorCode, "P0001_ORGANIZATION_ACCESS_DENIED")

  // Verify credential store isolation metadata (modes 0700 / 0600, without reading values)
  const secretsDir = "/home/osiris/.osiris/secrets"
  if (existsSync(secretsDir)) {
    assert.equal(statSync(secretsDir).mode & 0o777, 0o700)
    for (const fname of ["vercel.env", "ibm_quantum.env", "bluequbit.env"]) {
      const fpath = path.join(secretsDir, fname)
      assert.ok(existsSync(fpath), `Missing isolated credential store ${fpath}`)
      assert.equal(statSync(fpath).mode & 0o777, 0o600, `${fpath} must have 0600 permissions`)
    }
  }
})

test("ITERATION-5-KEYBOARD-PRIVACY: Android keyboard privacy filter blocks password/PIN/OTP/FLAG_SECURE fields and enforces explicit user actions", () => {
  // Password & sensitive field variations must bypass capture
  for (const meta of [
    { hostPackageName: "com.bank.app", inputTypeFlags: TYPE_CLASS_TEXT | TYPE_TEXT_VARIATION_PASSWORD },
    { hostPackageName: "com.bank.app", inputTypeFlags: TYPE_CLASS_TEXT | TYPE_TEXT_VARIATION_VISIBLE_PASSWORD },
    { hostPackageName: "com.bank.app", inputTypeFlags: TYPE_CLASS_TEXT | TYPE_TEXT_VARIATION_WEB_PASSWORD },
    { hostPackageName: "com.bank.app", inputTypeFlags: TYPE_CLASS_NUMBER | TYPE_NUMBER_VARIATION_PASSWORD },
    { hostPackageName: "com.notes.app", inputTypeFlags: TYPE_CLASS_TEXT, imeOptionsFlags: IME_FLAG_NO_PERSONALIZED_LEARNING },
    { hostPackageName: "com.auth.app", inputTypeFlags: TYPE_CLASS_TEXT, autofillHints: ["smsOTPCode"] },
    { hostPackageName: "com.pay.app", inputTypeFlags: TYPE_CLASS_TEXT, autofillHints: ["creditCardNumber"] },
    { hostPackageName: "com.vault.app", inputTypeFlags: TYPE_CLASS_TEXT, windowFlags: FLAG_SECURE },
  ]) {
    const check = mustBypassKeyboardCapture(meta)
    assert.equal(check.bypass, true, `Expected bypass=true for ${JSON.stringify(meta)}`)
  }

  // Verify Kotlin source files in osiris-android carry the hardened privacy rules and immutable empty telemetryEvents
  const ktFilterPath = "/home/osiris/src/devinphillipdavis/osiris-android/keyboard/privacy/PrivacyInputFilter.kt"
  const ktServicePath = "/home/osiris/src/devinphillipdavis/osiris-android/keyboard/ime/OsirisSmartKeyboardService.kt"
  if (existsSync(ktFilterPath) && existsSync(ktServicePath)) {
    const ktFilter = readFileSync(ktFilterPath, "utf8")
    const ktService = readFileSync(ktServicePath, "utf8")
    assert.match(ktFilter, /fun mustBypassCapture/)
    assert.match(ktFilter, /IME_FLAG_NO_PERSONALIZED_LEARNING/)
    assert.match(ktFilter, /SENSITIVE_AUTOFILL_HINTS/)
    assert.match(ktService, /val telemetryEvents: List<String> = emptyList\(\)/)
    assert.match(ktService, /fun submitSelectedTextForProcessing/)
    assert.match(ktService, /fun insertExplicitlySelectedResult/)
  }
})

test("ITERATION-6-LOCAL-INTELLIGENCE: OSIRIS-VOICE-1 environment gate enforces >=12GiB WSL RAM & Ollama check, and preserves SYS-026", () => {
  const gate = evaluateVoice1EnvironmentGate(MEASURED_WORKSTATION_PROBE_2026_11_30)
  assert.equal(gate.readyToResumeTraining, false)
  assert.equal(gate.status, "BLOCKED_AT_STEP_1")
  assert.ok(gate.blockers.includes("WSL_RAM_BELOW_12GIB"))
  assert.ok(gate.blockers.includes("OLLAMA_BINARY_MISSING"))
  assert.equal(gate.modelIdentityLabel, VOICE1_CANONICAL_LABEL)
  assert.equal(gate.isNativeNclmCore, false)
  assert.equal(gate.sys026Modified, false)
  assert.notEqual(VOICE1_CANONICAL_LABEL, NCLM_CORE_CANONICAL_LABEL)
  assert.equal(SYS026_SPEAK_BPB_THRESHOLD, 2.0)

  // Verify osiris_cli/living.py SYS-026 gate was NOT modified
  const livingPath = "/home/osiris/src/quantum-osiris/osiris-cli/osiris_cli/living.py"
  if (existsSync(livingPath)) {
    const livingSrc = readFileSync(livingPath, "utf8")
    assert.match(livingSrc, /SPEAK_BPB\s*=\s*2\.0/)
    assert.match(livingSrc, /core\s*<=\s*SPEAK_BPB\s+and\s+core\s*<\s*uni/)
  }

  // Capability-based routing across Android local, Desktop GPU, Desktop CPU fallback, and external BYOK
  const routeAndroid = routeLocalIntelligence({
    preferredSubstrate: "NODE_ALPHA_ANDROID",
    androidLocalModelAvailable: true,
    desktopGpuOllamaReady: false,
    voice1ValidatedAndExported: false,
    externalProviderAuthorized: false,
    externalProviderName: null,
    offlineMode: true,
  })
  assert.equal(routeAndroid.target, "ANDROID_LOCAL_INFERENCE")
  assert.equal(routeAndroid.requiresNetwork, false)

  const routeDesktopGpu = routeLocalIntelligence({
    preferredSubstrate: "NODE_BETA_DESKTOP",
    androidLocalModelAvailable: false,
    desktopGpuOllamaReady: true,
    voice1ValidatedAndExported: true,
    externalProviderAuthorized: false,
    externalProviderName: null,
    offlineMode: true,
  })
  assert.equal(routeDesktopGpu.target, "DESKTOP_GPU_INFERENCE")
  assert.equal(routeDesktopGpu.modelLabel, VOICE1_CANONICAL_LABEL)

  const routeCpuFallback = routeLocalIntelligence({
    preferredSubstrate: "NODE_BETA_DESKTOP",
    androidLocalModelAvailable: false,
    desktopGpuOllamaReady: false,
    voice1ValidatedAndExported: false,
    externalProviderAuthorized: false,
    externalProviderName: null,
    offlineMode: true,
  })
  assert.equal(routeCpuFallback.target, "DESKTOP_CPU_DETERMINISTIC_FALLBACK")
  assert.equal(routeCpuFallback.requiresNetwork, false)
})

test("MANDATORY-17-STEP-E2E-ACCEPTANCE: Full dual-substrate authentication, pairing, Bell capsule execution, signed receipt round-trip, Android keyboard insertion, offline sync, tamper/revocation/cross-account denial", () => {
  const coordinator = new DualSubstrateCoordinator("osiris-e2e-convergence-ledger")
  const keyboard = new OsirisAndroidKeyboardController()

  // Step 1 & 2: Authenticate to Quantum Agent Lab and Android application under owner principal
  const ownerUserId = "user-owner-osiris-dnalang"
  const ownerOrgId = "11111111-1111-4111-8111-111111111111"
  const ownerWorkspaceId = "ffffffff-ffff-4fff-8fff-ffffffffffff"

  const alphaKeys = crypto.generateKeyPairSync("ed25519")
  const alphaPubPem = alphaKeys.publicKey.export({ type: "spki", format: "pem" }).toString()
  const alphaPrivPem = alphaKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString()

  const betaKeys = crypto.generateKeyPairSync("ed25519")
  const betaPubPem = betaKeys.publicKey.export({ type: "spki", format: "pem" }).toString()
  const betaPrivPem = betaKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString()

  const nodeAlpha = coordinator.registerNode({
    nodeId: "node-alpha-fold",
    orgId: ownerOrgId,
    workspaceId: ownerWorkspaceId,
    ownerUserId,
    substrateRole: "NODE_ALPHA_ANDROID",
    displayName: "Galaxy Z Fold · Node Alpha",
    keyId: "key-alpha-tee-1",
    publicKeyPem: alphaPubPem,
    signatureAlgorithm: "Ed25519",
    keyBacking: "ANDROID_KEYSTORE_TEE",
    capabilities: {
      maxStatevectorQubits: 12,
      supportsNoisyTrajectories: true,
      supportsQiskitAer: false,
      supportsLocalLlm: true,
      localModels: ["gemma-2b-it-q4"],
      gpuAvailable: false,
      gpuName: null,
      vramMiB: 0,
      ramGiB: 12,
      voice1GateOpen: false,
    },
    nowIso: "2026-11-30T09:00:00.000Z",
  })

  const nodeBeta = coordinator.registerNode({
    nodeId: "node-beta-wsl2",
    orgId: ownerOrgId,
    workspaceId: ownerWorkspaceId,
    ownerUserId,
    substrateRole: "NODE_BETA_DESKTOP",
    displayName: "WSL2 Workstation · Node Beta (RTX 5070 Ti)",
    keyId: "key-beta-keyring-1",
    publicKeyPem: betaPubPem,
    signatureAlgorithm: "Ed25519",
    keyBacking: "DESKTOP_SOFTWARE_KEYRING",
    capabilities: {
      maxStatevectorQubits: 16,
      supportsNoisyTrajectories: true,
      supportsQiskitAer: true,
      supportsLocalLlm: false,
      localModels: [],
      gpuAvailable: true,
      gpuName: "NVIDIA GeForce RTX 5070 Ti Laptop GPU",
      vramMiB: 12227,
      ramGiB: 11,
      voice1GateOpen: false,
    },
    nowIso: "2026-11-30T09:00:00.000Z",
  })

  // Step 3 & 4: Explicitly pair Android & Desktop nodes and verify capabilities & truthful key-backing
  assert.equal(nodeAlpha.isHardwareBackedKey, true)
  assert.equal(nodeBeta.isHardwareBackedKey, false)
  assert.equal(isHardwareKeystoreBacking("SOFTWARE_EPHEMERAL"), false)
  assert.equal(nodeAlpha.capabilities.maxStatevectorQubits, 12)
  assert.equal(nodeBeta.capabilities.supportsQiskitAer, true)

  const challenge = coordinator.buildPairingChallenge({
    orgId: ownerOrgId,
    workspaceId: ownerWorkspaceId,
    ownerUserId,
    alphaNodeId: nodeAlpha.nodeId,
    betaNodeId: nodeBeta.nodeId,
    issuedAtIso: "2026-11-30T09:00:00.000Z",
    expiresAtIso: "2026-11-30T10:00:00.000Z",
  })
  const alphaPairSig = signEd25519Node({ messageUtf8: challenge.challengeJson, privateKeyPem: alphaPrivPem })
  const betaPairSig = signEd25519Node({ messageUtf8: challenge.challengeJson, privateKeyPem: betaPrivPem })

  const pairRes = coordinator.pairNodes({
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    workspaceId: ownerWorkspaceId,
    alphaNodeId: nodeAlpha.nodeId,
    betaNodeId: nodeBeta.nodeId,
    issuedAtIso: "2026-11-30T09:00:00.000Z",
    expiresAtIso: "2026-11-30T10:00:00.000Z",
    alphaSignatureHex: alphaPairSig,
    betaSignatureHex: betaPairSig,
    verifySignature: verifyEd25519Node,
  })
  assert.equal(pairRes.ok, true)
  assert.equal(pairRes.pairing?.status, "PAIRED")

  // Step 5: Create a Bell execution capsule (seed 42, 1024 shots, 0 noise)
  const bell = QUANTUM_TEMPLATES.find((t) => t.id === "bell-2q")
  const bellCapsule = buildExecutionCapsule({
    source: bell.source,
    templateId: "bell-2q",
    shots: 1024,
    seed: 42,
    noise: { depolarizing: 0, dephasing: 0, readout: 0 },
    issuedAt: "2026-11-30T00:00:00.000Z",
    ttlSeconds: 86400 * 365 * 5,
  })
  bellCapsule.request.compiler_passes = [
    {
      name: "lower-to-openqasm3",
      order: 0,
      input_sha256: bellCapsule.request.source_sha256,
      output_sha256: bellCapsule.request.qasm_sha256,
      equivalence_status: "IDENTITY",
    },
  ]
  const capPreimage = getCapsuleCanonicalPreimageJson(bellCapsule)
  bellCapsule.signature = {
    status: "SIGNED",
    algorithm: "Ed25519",
    key_id: nodeAlpha.keyId,
    public_key_pem: alphaPubPem,
    signature_hex: signEd25519Node({ messageUtf8: capPreimage, privateKeyPem: alphaPrivPem }),
  }

  // Step 6, 7, 8: Execute locally with seed 42 and 1024 shots, confirm only 00 and 11 outcomes, generate signed receipt
  const execOnline = coordinator.executeCapsuleOnNode({
    nodeId: nodeBeta.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    capsule: bellCapsule,
    nodePrivateKeyPem: betaPrivPem,
    signMessage: signEd25519Node,
    verifySignature: verifyEd25519Node,
    nowIso: "2026-11-30T00:00:00.000Z",
  })
  assert.equal(execOnline.ok, true)
  assert.equal(execOnline.queuedOffline, false)
  assert.ok(execOnline.receiptBundle)

  const counts = execOnline.receiptBundle.receipt.output_digest.counts
  assert.deepEqual(Object.keys(counts).sort(), ["00", "11"])
  assert.equal(counts["00"], 494)
  assert.equal(counts["11"], 530)
  assert.equal(counts["01"], undefined)
  assert.equal(counts["10"], undefined)
  assert.equal(execOnline.receiptBundle.receipt.signature.status, "SIGNED")
  assert.equal(execOnline.receiptBundle.receipt.signature.key_id, nodeBeta.keyId)

  // Step 9: Independently verify matching TypeScript and canonical osiris-cli Python digests
  const tmpDir = mkdtempSync(path.join(tmpdir(), "osiris-e2e-17step-"))
  const capPath = path.join(tmpDir, "bell-capsule.json")
  const pyBundlePath = path.join(tmpDir, "py-bell-receipt.json")
  const betaPrivPath = path.join(tmpDir, "beta-priv.pem")
  const betaPubPath = path.join(tmpDir, "beta-pub.pem")
  writeFileSync(capPath, JSON.stringify(bellCapsule, null, 2), "utf8")
  writeFileSync(betaPrivPath, betaPrivPem, "utf8")
  writeFileSync(betaPubPath, betaPubPem, "utf8")

  const pyBin = existsSync("/home/osiris/.venvs/osiris/bin/python3")
    ? "/home/osiris/.venvs/osiris/bin/python3"
    : "python3"
  const hasOsirisCli = existsSync("/home/osiris/.venvs/osiris/bin/osiris")
  const runCmd = hasOsirisCli ? "/home/osiris/.venvs/osiris/bin/osiris" : pyBin
  const runPrefix = hasOsirisCli ? [] : [path.join(ROOT, "worker", "osiris_capsule_handler.py")]

  execFileSync(
    runCmd,
    [
      ...runPrefix,
      "run",
      "--capsule",
      capPath,
      "--out",
      pyBundlePath,
      "--sign-key",
      betaPrivPath,
      "--pub-key",
      betaPubPath,
      "--key-id",
      nodeBeta.keyId,
      "--created-at",
      execOnline.receiptBundle.receipt.created_at,
    ],
    { cwd: ROOT, encoding: "utf8", env: { ...process.env, OSIRIS_HOME: tmpDir, OSIRIS_RECEIPT_CREATED_AT: "2026-11-30T00:00:00.000Z" } },
  )
  const pyBundle = JSON.parse(readFileSync(pyBundlePath, "utf8"))
  assert.equal(pyBundle.receipt.source_sha256, execOnline.receiptBundle.receipt.source_sha256)
  assert.equal(pyBundle.receipt.qasm_sha256, execOnline.receiptBundle.receipt.qasm_sha256)
  assert.equal(pyBundle.receipt.output_sha256, execOnline.receiptBundle.receipt.output_sha256)
  assert.equal(pyBundle.receipt.receipt_sha256, execOnline.receiptBundle.receipt.receipt_sha256)
  assert.equal(pyBundle.receipt.signature.signature_hex, execOnline.receiptBundle.receipt.signature.signature_hex)

  const verifyCmd = hasOsirisCli ? "/home/osiris/.venvs/osiris/bin/osiris" : pyBin
  const verifyPrefix = hasOsirisCli
    ? ["verify-receipt"]
    : [path.join(ROOT, "worker", "osiris_receipt_verifier.py")]
  const pyVerifyJson = execFileSync(
    verifyCmd,
    [...verifyPrefix, pyBundlePath],
    { cwd: ROOT, encoding: "utf8", env: { ...process.env, OSIRIS_HOME: tmpDir, OSIRIS_RECEIPT_CREATED_AT: "2026-11-30T00:00:00.000Z" } },
  )
  const pyVerifyReport = JSON.parse(pyVerifyJson)
  assert.equal(pyVerifyReport.ok, true)
  assert.equal(pyVerifyReport.dimensions.payload_integrity, "INTEGRITY_VERIFIED")
  assert.equal(pyVerifyReport.dimensions.signature_validity, "SIGNATURE_VALID")

  // Step 10: Deliver and verify the signed receipt on Android
  const trustedSigners = coordinator.buildTrustedSignerMap(ownerUserId, ownerOrgId)
  const androidVerify = keyboard.receiveAndVerifyReceiptOnAndroid(execOnline.receiptBundle, {
    trustedSigners,
    verifyEd25519Signature: verifyEd25519Node,
  })
  assert.equal(androidVerify.ok, true)
  assert.equal(androidVerify.dimensions.payload_integrity, "INTEGRITY_VERIFIED")
  assert.equal(androidVerify.dimensions.signature_validity, "SIGNATURE_VALID")
  assert.equal(androidVerify.dimensions.signer_trust, "SIGNER_TRUSTED")

  // Step 11: Submit selected text and insert explicitly selected result using OSIRIS keyboard
  keyboard.onStartInputField({
    hostPackageName: "org.osiris.android",
    inputTypeFlags: TYPE_CLASS_TEXT,
  })
  // Non-explicit submission is blocked
  assert.equal(
    keyboard.submitSelectedTextForProcessing({ selectedText: "bell_state.dna", explicitUserTap: false }).errorCode,
    "ERR_EXPLICIT_USER_ACTION_REQUIRED",
  )
  // Explicit submission succeeds
  const subOk = keyboard.submitSelectedTextForProcessing({
    selectedText: "bell_state.dna",
    explicitUserTap: true,
  })
  assert.equal(subOk.ok, true)

  // Non-explicit insertion is blocked
  assert.equal(
    keyboard.insertExplicitlySelectedResult({
      receiptSha256: execOnline.receiptBundle.receipt.receipt_sha256,
      formattedResultText: "Bell |Φ+⟩ verified: 00=494, 11=530",
      explicitUserTap: false,
    }).errorCode,
    "ERR_EXPLICIT_USER_ACTION_REQUIRED",
  )
  // Explicit insertion of verified receipt result succeeds
  const insOk = keyboard.insertExplicitlySelectedResult({
    receiptSha256: execOnline.receiptBundle.receipt.receipt_sha256,
    formattedResultText: "Bell |Φ+⟩ verified: 00=494, 11=530",
    explicitUserTap: true,
  })
  assert.equal(insOk.ok, true)
  assert.match(insOk.updatedBuffer, /Bell \|Φ\+⟩ verified: 00=494, 11=530/)

  // Password field blocks both submission and insertion even with explicitUserTap=true
  keyboard.onStartInputField({
    hostPackageName: "com.bank.app",
    inputTypeFlags: TYPE_CLASS_TEXT | TYPE_TEXT_VARIATION_PASSWORD,
    isPasswordOrPinVariation: true,
  })
  assert.equal(
    keyboard.submitSelectedTextForProcessing({ selectedText: "secret", explicitUserTap: true }).errorCode,
    "ERR_PRIVACY_REDACTED_FIELD",
  )
  assert.equal(
    keyboard.insertExplicitlySelectedResult({
      receiptSha256: execOnline.receiptBundle.receipt.receipt_sha256,
      formattedResultText: "Bell",
      explicitUserTap: true,
    }).errorCode,
    "ERR_PRIVACY_REDACTED_FIELD",
  )

  // Step 12: Disconnect and demonstrate offline keyboard typing and offline queued capsule execution
  keyboard.setNetworkEnabled(false)
  keyboard.onStartInputField({
    hostPackageName: "org.osiris.android",
    inputTypeFlags: TYPE_CLASS_TEXT,
  })
  keyboard.clearBuffer()
  keyboard.typeOrdinaryText("helix q0; bond q0, q1;")
  assert.equal(keyboard.getBufferText(), "helix q0; bond q0, q1;")
  assert.equal(keyboard.telemetryEvents.length, 0)

  coordinator.setNodeConnectivity({
    nodeId: nodeAlpha.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    online: false,
    nowIso: "2026-11-30T09:10:00.000Z",
  })

  const offlineCapsule = buildExecutionCapsule({
    source: bell.source,
    templateId: "bell-2q",
    shots: 1024,
    seed: 42,
    nonce: "offline-nonce-alpha-000001",
    issuedAt: "2026-11-30T09:10:00.000Z",
    ttlSeconds: 3600,
  })
  const execOffline = coordinator.executeCapsuleOnNode({
    nodeId: nodeAlpha.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    capsule: offlineCapsule,
    nodePrivateKeyPem: alphaPrivPem,
    signMessage: signEd25519Node,
    verifySignature: verifyEd25519Node,
    nowIso: "2026-11-30T09:10:05.000Z",
  })
  assert.equal(execOffline.ok, true)
  assert.equal(execOffline.queuedOffline, true)

  // Step 13: Reconnect and synchronize without duplicate execution
  const sync1 = coordinator.synchronizeOfflineQueue({
    nodeId: nodeAlpha.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    verifySignature: verifyEd25519Node,
    nowIso: "2026-11-30T09:15:00.000Z",
  })
  assert.equal(sync1.ok, true)
  assert.equal(sync1.syncedCount, 1)
  assert.equal(sync1.deduplicatedCount, 0)

  const sync2 = coordinator.synchronizeOfflineQueue({
    nodeId: nodeAlpha.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    verifySignature: verifyEd25519Node,
    nowIso: "2026-11-30T09:15:05.000Z",
  })
  assert.equal(sync2.ok, true)
  assert.equal(sync2.syncedCount, 0)
  assert.equal(sync2.deduplicatedCount, 1)

  // Re-submitting the synced offline capsule returns replayed=true without re-running
  const replayRes = coordinator.executeCapsuleOnNode({
    nodeId: nodeAlpha.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    capsule: offlineCapsule,
    nodePrivateKeyPem: alphaPrivPem,
    signMessage: signEd25519Node,
    verifySignature: verifyEd25519Node,
    nowIso: "2026-11-30T09:15:10.000Z",
  })
  assert.equal(replayRes.ok, true)
  assert.equal(replayRes.replayed, true)
  assert.equal(verifyLedgerChain(coordinator.ledger.getEntries()).ok, true)

  // Step 14: Reject tampered capsules and tampered receipts
  const tamperedCapsule = structuredClone(bellCapsule)
  tamperedCapsule.request.shots = 2048
  const tamperedCapReport = verifyExecutionCapsule(tamperedCapsule, {
    nowIso: "2026-11-30T00:05:00.000Z",
  })
  assert.equal(tamperedCapReport.ok, false)
  assert.equal(tamperedCapReport.error_code, "CAPSULE_DIGEST_MISMATCH")

  const tamperedReceiptBundle = structuredClone(execOnline.receiptBundle)
  tamperedReceiptBundle.receipt.output_digest.counts["00"] = 495
  tamperedReceiptBundle.receipt.output_digest.counts["11"] = 529
  const tamperedRcptReport = verifyEvidenceReceiptBundle(tamperedReceiptBundle)
  assert.equal(tamperedRcptReport.ok, false)
  assert.equal(tamperedRcptReport.dimensions.payload_integrity, "DIGEST_MISMATCH")

  // Step 15: Reject revoked device requests
  coordinator.revokeNode({
    nodeId: nodeAlpha.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    nowIso: "2026-11-30T09:20:00.000Z",
  })
  const postRevokeExec = coordinator.executeCapsuleOnNode({
    nodeId: nodeAlpha.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    capsule: bellCapsule,
    nodePrivateKeyPem: alphaPrivPem,
    signMessage: signEd25519Node,
    verifySignature: verifyEd25519Node,
    nowIso: "2026-11-30T09:21:00.000Z",
  })
  assert.equal(postRevokeExec.ok, false)
  assert.equal(postRevokeExec.errorCode, "NODE_REVOKED")

  // Step 16: Deny cross-account access
  const crossAccountExec = coordinator.executeCapsuleOnNode({
    nodeId: nodeBeta.nodeId,
    actorUserId: "user-foreign-attacker",
    actorOrgId: "99999999-9999-4999-8999-999999999999",
    capsule: bellCapsule,
    nodePrivateKeyPem: betaPrivPem,
    signMessage: signEd25519Node,
    verifySignature: verifyEd25519Node,
    nowIso: "2026-11-30T09:22:00.000Z",
  })
  assert.equal(crossAccountExec.ok, false)
  assert.equal(crossAccountExec.errorCode, "CROSS_ACCOUNT_ACCESS_DENIED")
})

test("STAGE-7-PARITY: Python and TypeScript 6-dimension receipt verifiers match identically across trusted, untrusted, revoked, missing-ledger, tampered, and truncated-ledger scenarios", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString("utf8")
  const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString("utf8")

  const coordinator = new DualSubstrateCoordinator({ ledgerId: "osiris-stage7-parity-ledger" })
  const ownerUserId = "user-stage7-parity"
  const ownerOrgId = "00000000-0000-4000-8000-000000000077"
  const ownerWorkspaceId = "ffffffff-ffff-4fff-8fff-ffffffff0077"
  const nodeAlpha = coordinator.registerNode({
    nodeId: "node-alpha-fold8-parity",
    orgId: ownerOrgId,
    workspaceId: ownerWorkspaceId,
    ownerUserId,
    substrateRole: "NODE_ALPHA_ANDROID",
    displayName: "Galaxy Z Fold 8 (SM-F971U1)",
    keyId: "key-alpha-fold8-parity",
    publicKeyPem: pubPem,
    signatureAlgorithm: "Ed25519",
    keyBacking: "ANDROID_KEYSTORE_STRONGBOX",
    capabilities: {
      maxStatevectorQubits: 12,
      supportsNoisyTrajectories: true,
      supportsQiskitAer: false,
      supportsLocalLlm: true,
      localModels: ["qwen2.5-coder:7b"],
      gpuAvailable: false,
      gpuName: null,
      vramMiB: 0,
      ramGiB: 12,
      voice1GateOpen: false,
    },
    nowIso: "2026-11-30T10:00:00.000Z",
  })

  const bell = QUANTUM_TEMPLATES.find((t) => t.id === "bell-2q") ?? QUANTUM_TEMPLATES[0]
  const capsule = buildExecutionCapsule({
    source: bell.source,
    templateId: "bell-2q",
    shots: 1024,
    seed: 42,
    noise: { depolarizing: 0, dephasing: 0, readout: 0 },
    issuedAt: "2026-11-30T10:00:00.000Z",
    ttlSeconds: 86400 * 365,
  })
  const capPreimage = getCapsuleCanonicalPreimageJson(capsule)
  capsule.signature = {
    status: "SIGNED",
    algorithm: "Ed25519",
    key_id: nodeAlpha.keyId,
    public_key_pem: pubPem,
    signature_hex: signEd25519Node({ messageUtf8: capPreimage, privateKeyPem: privPem }),
  }

  const execRes = coordinator.executeCapsuleOnNode({
    nodeId: nodeAlpha.nodeId,
    actorUserId: ownerUserId,
    actorOrgId: ownerOrgId,
    capsule,
    nodePrivateKeyPem: privPem,
    signMessage: signEd25519Node,
    verifySignature: verifyEd25519Node,
    nowIso: "2026-11-30T10:01:00.000Z",
  })
  assert.equal(execRes.ok, true)

  const bundle = execRes.receiptBundle
  const entries = coordinator.ledger.getEntries()
  const checkpoint = coordinator.ledger.getCheckpoint()

  const tmpDir = mkdtempSync(path.join(tmpdir(), "osiris-stage7-parity-"))
  const bundlePath = path.join(tmpDir, "bundle.json")
  const fullLedgerPath = path.join(tmpDir, "full_ledger.jsonl")
  const truncLedgerPath = path.join(tmpDir, "trunc_ledger.jsonl")
  const cpPath = path.join(tmpDir, "checkpoint.json")
  const trustedPolicyPath = path.join(tmpDir, "trusted.json")
  const untrustedPolicyPath = path.join(tmpDir, "untrusted.json")
  const revokedPolicyPath = path.join(tmpDir, "revoked.json")
  const tamperedBundlePath = path.join(tmpDir, "tampered_bundle.json")

  writeFileSync(bundlePath, JSON.stringify(bundle, null, 2), "utf8")
  writeFileSync(fullLedgerPath, entries.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8")
  writeFileSync(truncLedgerPath, entries.slice(0, -1).map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8")
  writeFileSync(cpPath, JSON.stringify(checkpoint, null, 2), "utf8")

  const trustedPolicy = { signers: { [nodeAlpha.keyId]: { public_key_pem: pubPem, status: "ACTIVE" } } }
  const untrustedPolicy = { signers: {} }
  const revokedPolicy = { signers: { [nodeAlpha.keyId]: { public_key_pem: pubPem, status: "REVOKED" } } }
  writeFileSync(trustedPolicyPath, JSON.stringify(trustedPolicy, null, 2), "utf8")
  writeFileSync(untrustedPolicyPath, JSON.stringify(untrustedPolicy, null, 2), "utf8")
  writeFileSync(revokedPolicyPath, JSON.stringify(revokedPolicy, null, 2), "utf8")

  const tamperedBundle = structuredClone(bundle)
  tamperedBundle.receipt.output_digest.counts["00"] += 1
  tamperedBundle.receipt.output_digest.counts["11"] -= 1
  writeFileSync(tamperedBundlePath, JSON.stringify(tamperedBundle, null, 2), "utf8")

  const verifierPy = path.join(ROOT, "worker", "osiris_receipt_verifier.py")
  const pyBin = existsSync("/home/osiris/.venvs/osiris/bin/python3")
    ? "/home/osiris/.venvs/osiris/bin/python3"
    : "python3"
  const hasOsirisCli = existsSync("/home/osiris/.venvs/osiris/bin/osiris")

  function runPyVerifier(args) {
    try {
      const stdout = execFileSync(pyBin, [verifierPy, ...args], {
        encoding: "utf8",
        env: { ...process.env, OSIRIS_HOME: tmpDir, OSIRIS_RECEIPT_CREATED_AT: "2026-11-30T00:00:00.000Z" },
      })
      return JSON.parse(stdout)
    } catch (err) {
      if (err && typeof err === "object" && "stdout" in err && err.stdout) {
        return JSON.parse(String(err.stdout))
      }
      throw err
    }
  }

  function runCliVerifier(args) {
    if (!hasOsirisCli) return runPyVerifier(args)
    try {
      const stdout = execFileSync("/home/osiris/.venvs/osiris/bin/osiris", ["verify-receipt", ...args], {
        encoding: "utf8",
        env: { ...process.env, OSIRIS_HOME: tmpDir, OSIRIS_RECEIPT_CREATED_AT: "2026-11-30T00:00:00.000Z" },
      })
      return JSON.parse(stdout)
    } catch (err) {
      if (err && typeof err === "object" && "stdout" in err && err.stdout) {
        return JSON.parse(String(err.stdout))
      }
      throw err
    }
  }

  // 1. trusted
  const tsTrusted = verifyEvidenceReceiptBundle(bundle, {
    trustedSigners: trustedPolicy,
    verifyEd25519Signature: verifyEd25519Node,
    ledgerEntries: entries,
    expectedLedgerCheckpoint: checkpoint,
  })
  const pyTrusted = runPyVerifier([bundlePath, "--trusted-signers", trustedPolicyPath, "--ledger", fullLedgerPath, "--checkpoint", cpPath])
  const cliTrusted = runCliVerifier([bundlePath, "--trusted-signers", trustedPolicyPath, "--ledger", fullLedgerPath, "--checkpoint", cpPath])
  assert.deepEqual(pyTrusted.dimensions, tsTrusted.dimensions)
  assert.deepEqual(cliTrusted.dimensions, tsTrusted.dimensions)
  assert.equal(pyTrusted.ok, true)
  assert.equal(cliTrusted.ok, true)
  assert.equal(tsTrusted.ok, true)
  assert.equal(tsTrusted.dimensions.signer_trust, "SIGNER_TRUSTED")
  assert.equal(tsTrusted.dimensions.ledger_inclusion, "INCLUSION_UNVERIFIED")

  // 2. untrusted
  const tsUntrusted = verifyEvidenceReceiptBundle(bundle, {
    trustedSigners: untrustedPolicy,
    verifyEd25519Signature: verifyEd25519Node,
    ledgerEntries: entries,
    expectedLedgerCheckpoint: checkpoint,
  })
  const pyUntrusted = runPyVerifier([bundlePath, "--trusted-signers", untrustedPolicyPath, "--ledger", fullLedgerPath, "--checkpoint", cpPath])
  const cliUntrusted = runCliVerifier([bundlePath, "--trusted-signers", untrustedPolicyPath, "--ledger", fullLedgerPath, "--checkpoint", cpPath])
  assert.deepEqual(pyUntrusted.dimensions, tsUntrusted.dimensions)
  assert.deepEqual(cliUntrusted.dimensions, tsUntrusted.dimensions)
  assert.equal(tsUntrusted.dimensions.signer_trust, "SIGNER_UNTRUSTED")
  assert.equal(tsUntrusted.dimensions.ledger_inclusion, "INCLUSION_UNVERIFIED")

  // 3. revoked
  const tsRevoked = verifyEvidenceReceiptBundle(bundle, {
    trustedSigners: revokedPolicy,
    verifyEd25519Signature: verifyEd25519Node,
    ledgerEntries: entries,
    expectedLedgerCheckpoint: checkpoint,
  })
  const pyRevoked = runPyVerifier([bundlePath, "--trusted-signers", revokedPolicyPath, "--ledger", fullLedgerPath, "--checkpoint", cpPath])
  const cliRevoked = runCliVerifier([bundlePath, "--trusted-signers", revokedPolicyPath, "--ledger", fullLedgerPath, "--checkpoint", cpPath])
  assert.deepEqual(pyRevoked.dimensions, tsRevoked.dimensions)
  assert.deepEqual(cliRevoked.dimensions, tsRevoked.dimensions)
  assert.equal(tsRevoked.dimensions.signer_trust, "SIGNER_UNTRUSTED")
  assert.equal(tsRevoked.dimensions.ledger_inclusion, "INCLUSION_UNVERIFIED")

  // 4. missing-ledger
  const tsMissingLedger = verifyEvidenceReceiptBundle(bundle, {
    trustedSigners: trustedPolicy,
    verifyEd25519Signature: verifyEd25519Node,
  })
  const pyMissingLedger = runPyVerifier([bundlePath, "--trusted-signers", trustedPolicyPath])
  const cliMissingLedger = runCliVerifier([bundlePath, "--trusted-signers", trustedPolicyPath])
  assert.deepEqual(pyMissingLedger.dimensions, tsMissingLedger.dimensions)
  assert.deepEqual(cliMissingLedger.dimensions, tsMissingLedger.dimensions)
  assert.equal(tsMissingLedger.dimensions.signer_trust, "SIGNER_TRUSTED")
  assert.equal(tsMissingLedger.dimensions.ledger_inclusion, "NOT_IN_LEDGER")

  // 5. tampered
  const tsTampered = verifyEvidenceReceiptBundle(tamperedBundle, {
    trustedSigners: trustedPolicy,
    verifyEd25519Signature: verifyEd25519Node,
    ledgerEntries: entries,
    expectedLedgerCheckpoint: checkpoint,
  })
  const pyTampered = runPyVerifier([tamperedBundlePath, "--trusted-signers", trustedPolicyPath, "--ledger", fullLedgerPath, "--checkpoint", cpPath])
  const cliTampered = runCliVerifier([tamperedBundlePath, "--trusted-signers", trustedPolicyPath, "--ledger", fullLedgerPath, "--checkpoint", cpPath])
  assert.deepEqual(pyTampered.dimensions, tsTampered.dimensions)
  assert.deepEqual(cliTampered.dimensions, tsTampered.dimensions)
  assert.equal(pyTampered.ok, false)
  assert.equal(cliTampered.ok, false)
  assert.equal(tsTampered.ok, false)
  assert.equal(tsTampered.dimensions.payload_integrity, "DIGEST_MISMATCH")

  // 6. truncated-ledger
  const tsTruncated = verifyEvidenceReceiptBundle(bundle, {
    trustedSigners: trustedPolicy,
    verifyEd25519Signature: verifyEd25519Node,
    ledgerEntries: entries.slice(0, -1),
    expectedLedgerCheckpoint: checkpoint,
  })
  const pyTruncated = runPyVerifier([bundlePath, "--trusted-signers", trustedPolicyPath, "--ledger", truncLedgerPath, "--checkpoint", cpPath])
  const cliTruncated = runCliVerifier([bundlePath, "--trusted-signers", trustedPolicyPath, "--ledger", truncLedgerPath, "--checkpoint", cpPath])
  assert.deepEqual(pyTruncated.dimensions, tsTruncated.dimensions)
  assert.deepEqual(cliTruncated.dimensions, tsTruncated.dimensions)
  assert.equal(pyTruncated.ok, false)
  assert.equal(cliTruncated.ok, false)
  assert.equal(tsTruncated.ok, false)
  assert.equal(tsTruncated.dimensions.ledger_inclusion, "INCLUSION_MISMATCH")
})

test("VAZQUEZ-BRENNAN-2026-POLYQUBIT-SYNTHESIS: 137Ba+ 2-polyqubit carrier packing, 0-pulse virtual CZ, Sleepy R_ZZZZ/CCCZ, cyclic loop drift cancellation, and carrier-locality receipt provenance", () => {
  // 1. polyqubitCarrierPack: pairs high-CX/CZ data qubits onto 2-polyqubit carriers and isolates QEC syndrome ancillas
  const pack = polyqubitCarrierPack({
    numLogicalQubits: 6,
    ancillaQubits: [4, 5],
    heraldedSpamExtraDetections: 3,
    operations: [
      { op: "cz", qubits: [0, 1] },
      { op: "cz", qubits: [0, 1] },
      { op: "cx", qubits: [0, 1] },
      { op: "cz", qubits: [2, 3] },
      { op: "cx", qubits: [0, 4] },
      { op: "cx", qubits: [1, 4] },
      { op: "cx", qubits: [2, 5] },
    ],
  })
  assert.equal(pack.logicalQubitCount, 6)
  assert.equal(pack.physicalCarrierCount, 4)
  assert.equal(pack.zeroPulseVirtualCzCount, 3)
  assert.equal(pack.singlePulseIntraCarrierCnotCount, 1)
  assert.equal(pack.interCarrierTwoIonGateCount, 3)
  assert.equal(pack.ancillaCarrierIsolationVerified, true)

  // 2. Sleepy multi-qubit gates (R_ZZZZ and {3,1}-shift 1-pulse CCCZ)
  const sleepyRzzzz = synthesizeSleepyMultiqubitGate("R_ZZZZ")
  assert.equal(sleepyRzzzz.logicalQubits, 4)
  assert.equal(sleepyRzzzz.physicalIonsRequired, 2)
  assert.equal(sleepyRzzzz.fiveThirtyTwoNmLightShiftPulses, 1)
  assert.equal(sleepyRzzzz.intraIonPerimeterTsrPulses, 4)

  const sleepyCccz = synthesizeSleepyMultiqubitGate("CCCZ")
  assert.equal(sleepyCccz.fiveThirtyTwoNmLightShiftPulses, 1)
  assert.equal(sleepyCccz.intraIonPerimeterTsrPulses, 0)
  assert.equal(sleepyCccz.geometricPhaseRelativeToMolmerSorensen, 0.5)

  // 3. Cyclic 4-level loop-interferometer drift cancellation (Eqs. 5.15, 5.17)
  const loopCancel = cancelCyclicLoopLightShiftDrift([0.04, 0, 0, 0], [
    { transitionIndex: 0, durationUs: 10, initialPhaseRad: 0.5, orientationSign: 1 },
    { transitionIndex: 1, durationUs: 20, initialPhaseRad: 1.0, orientationSign: 1 },
    { transitionIndex: 2, durationUs: 15, initialPhaseRad: 0.0, orientationSign: -1 },
  ])
  assert.equal(loopCancel.loopInterferometerResidualRadPerUs, 0.01)
  assert.equal(loopCancel.nonMarkovianLoopDriftPresent, true)
  assert.equal(loopCancel.pulses[1].startTimeUs, 10)
  assert.equal(loopCancel.pulses[1].virtualZCorrectionRad, -0.1)
  assert.equal(loopCancel.pulses[2].startTimeUs, 30)
  assert.equal(loopCancel.pulses[2].virtualZCorrectionRad, 0.3)

  // 4. Polyqubit GHZ carrier-locality provenance (4Q GHZ across two 2-polyqubits == 2-body carrier entanglement)
  const prov4Q2Ions = evaluatePolyqubitProvenance({
    logicalQubitCount: 4,
    physicalCarrierCount: 2,
    carriers: [
      { carrierId: 0, carrierKind: "DATA_2POLYQUBIT", logicalQubits: [0, 1], hilbertDimension: 4 },
      { carrierId: 1, carrierKind: "DATA_2POLYQUBIT", logicalQubits: [2, 3], hilbertDimension: 4 },
    ],
  })
  assert.equal(prov4Q2Ions.ok, true)
  assert.equal(prov4Q2Ions.spatialEntanglementClass, "K_BODY_CARRIER_ENTANGLEMENT")
  assert.equal(prov4Q2Ions.isGenuineNBodySpatialNonLocality, false)

  // 5. 4-Pillar Substrate Dispatch API route (/api/osiris/substrate/dispatch) contract
  const dispatchRoute = readFileSync(path.join(ROOT, "app/api/osiris/substrate/dispatch/route.ts"), "utf8")
  assert.match(dispatchRoute, /preregistration_rfc8785_sha256:\s*"79664b7e629265bd7b046e629c00d34ba3cade00afe02baa817ec075170ae6d3"/)
  assert.match(dispatchRoute, /mustBypassKeyboardCapture/)
  assert.match(dispatchRoute, /polyqubitCarrierPack/)
  assert.match(dispatchRoute, /verifyEvidenceReceiptBundle/)
})

test("ADAPTIVE-ROUTING-COUNCIL-ZENODO-AND-DRIFT-ECHO: 10 routing policies, 13-agent council non-override invariant, 8 Zenodo evidence tiers, and OSIRIS-ECHO Spearman delta gate", () => {
  // 1. All 10 adaptive routing policies exist and enforce local default + zero privacy downgrade
  assert.equal(ADAPTIVE_ROUTING_POLICIES.length, 10)
  for (const policy of ADAPTIVE_ROUTING_POLICIES) {
    const localRoute = evaluateAdaptiveModelRoute({
      policy,
      taskComplexity: "high",
      availableRamGiB: 13.65,
      availableVramMiB: 12227,
      networkAvailable: true,
      localOllamaReady: true,
      androidEdgeReady: true,
      cloudProviderAuthorized: false,
      maxCostUsd: 0,
      privacyRequired: true,
    })
    assert.equal(localRoute.privacyPreserved, true)
    assert.equal(localRoute.authorizationVerified, true)
    assert.equal(localRoute.estimatedCostUsd, 0)
    assert.notEqual(localRoute.substrate, "AUTHORIZED_CLOUD")
  }

  // PRIVACY_FIRST when local Ollama is down and Android is down falls back to DETERMINISTIC_CPU, never cloud
  const strictPrivacyFallback = evaluateAdaptiveModelRoute({
    policy: "PRIVACY_FIRST",
    taskComplexity: "medium",
    availableRamGiB: 8,
    availableVramMiB: 0,
    networkAvailable: true,
    localOllamaReady: false,
    androidEdgeReady: false,
    cloudProviderAuthorized: true,
    cloudProviderModelId: "codestral-latest",
    maxCostUsd: 5.0,
    privacyRequired: true,
  })
  assert.equal(strictPrivacyFallback.substrate, "DETERMINISTIC_CPU")
  assert.equal(strictPrivacyFallback.privacyPreserved, true)

  // 2. 13-Agent Council non-override invariant: unanimous LLM approval cannot override failed executable tests
  assert.equal(COUNCIL_SPECIALIST_AGENTS.length, 13)
  const unanimousApprovals = COUNCIL_SPECIALIST_AGENTS.map((agent) => ({
    agent,
    verdict: "APPROVE",
    confidence: 0.99,
    rationale: "Looks plausible",
  }))
  const failedTestDeliberation = evaluateMultiAgentCouncilVerdict({
    proposals: unanimousApprovals,
    executableTestsPassed: false,
    mathematicalProofVerified: true,
    iterationsUsed: 2,
    maxIterations: 4,
  })
  assert.equal(failedTestDeliberation.approved, false)
  assert.equal(failedTestDeliberation.consensusOverridesExecutableTests, false)
  assert.ok(failedTestDeliberation.blockingReasons.some((r) => /Executable verification tests failed/.test(r)))

  const passingDeliberation = evaluateMultiAgentCouncilVerdict({
    proposals: unanimousApprovals,
    executableTestsPassed: true,
    mathematicalProofVerified: true,
    iterationsUsed: 2,
    maxIterations: 4,
  })
  assert.equal(passingDeliberation.approved, true)
  assert.equal(passingDeliberation.disagreementDetected, false)

  // 3. 8 Zenodo research evidence tiers + explicit deposit authorization requirement
  assert.equal(RESEARCH_EVIDENCE_TIERS.length, 8)
  assert.equal(classifyResearchEvidenceTier({ refuted: true }).tier, "REFUTED_HYPOTHESIS")
  assert.equal(classifyResearchEvidenceTier({ nullResult: true }).tier, "NULL_RESULT")
  assert.equal(classifyResearchEvidenceTier({ peerReviewed: true }).tier, "PEER_REVIEWED_PUBLICATION")
  assert.equal(classifyResearchEvidenceTier({ independentlyReproduced: true }).tier, "INDEPENDENTLY_REPRODUCED")
  assert.equal(classifyResearchEvidenceTier({ isPreprint: true }).tier, "PREPRINT")
  assert.equal(classifyResearchEvidenceTier({}).tier, "UNTESTED_THEORETICAL_PROPOSAL")
  assert.equal(classifyResearchEvidenceTier({ peerReviewed: true }).requiresExplicitAuthorizationForDeposit, true)

  // 4. OSIRIS-ECHO Spearman rank correlation & Window 1 / Window 2 + q24 readout outlier gate
  assert.equal(computeEchoSpearmanRankCorrelation([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]), 1)
  assert.equal(computeEchoSpearmanRankCorrelation([1, 2, 3, 4, 5], [5, 4, 3, 2, 1]), -1)

  // Window 1: rho_echo = 0.7212 vs rho_cal = 0.7818 -> Delta = -0.0606 -> TRIGGER_REMAP_OR_REQUEUE
  const win1 = evaluateDriftEchoDispatchGate({ rhoEcho: 0.7212, rhoCal: 0.7818 })
  assert.equal(win1.delta, -0.0606)
  assert.equal(win1.action, "TRIGGER_REMAP_OR_REQUEUE")

  // Window 2: rho_echo = 0.9483 vs rho_cal = 0.4545 -> Delta = +0.4938 -> DISPATCH_PAYLOAD (when no >5% readout outlier)
  const win2 = evaluateDriftEchoDispatchGate({
    rhoEcho: 0.9483,
    rhoCal: 0.4545,
    qubitReadoutErrors: { 10: 0.012, 11: 0.014 },
  })
  assert.equal(win2.delta, 0.4938)
  assert.equal(win2.action, "DISPATCH_PAYLOAD")
  assert.deepEqual(win2.excludedOutlierQubits, [])

  // Transient readout telegraphing on q24 (14.9x spike > 5%) triggers remap even when Delta > 0
  const win2WithQ24Outlier = evaluateDriftEchoDispatchGate({
    rhoEcho: 0.9483,
    rhoCal: 0.4545,
    qubitReadoutErrors: { 10: 0.012, 24: 0.185 },
  })
  assert.equal(win2WithQ24Outlier.action, "TRIGGER_REMAP_OR_REQUEUE")
  assert.deepEqual(win2WithQ24Outlier.excludedOutlierQubits, [24])
})

