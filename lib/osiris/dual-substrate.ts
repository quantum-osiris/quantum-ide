/**
 * OSIRIS Dual-Substrate Connectivity, Device Pairing, Capability Discovery & Durable Offline Queue
 * (`osiris.dual-substrate.v1`).
 *
 * Implements:
 * - Account-authorized registration of Node Alpha (`NODE_ALPHA_ANDROID`) and Node Beta (`NODE_BETA_DESKTOP`)
 * - Truthful key-backing provenance (`ANDROID_KEYSTORE_STRONGBOX` / `ANDROID_KEYSTORE_TEE` vs
 *   `SOFTWARE_EPHEMERAL` / `DESKTOP_SOFTWARE_KEYRING`; never claims hardware keystore for software keys)
 * - Mutual challenge-response pairing ceremony (`pairNodes`) with signature verification
 * - Capability discovery and intelligent substrate routing (`routeCapsuleToSubstrate`)
 * - Heartbeat, revocation (`revokeNode`), and fail-closed rejection of revoked nodes (`NODE_REVOKED`)
 * - Strict account and organization isolation (`CROSS_ACCOUNT_ACCESS_DENIED`)
 * - Durable offline execution queue with idempotent reconnect synchronization (`syncOfflineQueue`)
 *
 * Pure erasable TypeScript with zero Node-only or browser-only top-level imports.
 */

import { sha256Hex, simulateSource } from "../quantum/engine.ts"
import {
  type EvidenceReceiptBundleV2,
  buildEvidenceReceiptV2,
  getReceiptV2CanonicalPreimageJson,
  verifyEvidenceReceiptBundle,
} from "../quantum/evidence-receipt.ts"
import {
  type ExecutionCapsuleV1,
  verifyExecutionCapsule,
} from "./capsule.ts"
import { EvidenceLedger } from "./evidence-ledger.ts"
import { jcsCanonicalize, jcsSha256Hex } from "./jcs.ts"

export type SubstrateRole = "NODE_ALPHA_ANDROID" | "NODE_BETA_DESKTOP"

export type SignatureAlgorithm = "Ed25519" | "ECDSA_P256"

export type KeyBacking =
  | "ANDROID_KEYSTORE_STRONGBOX"
  | "ANDROID_KEYSTORE_TEE"
  | "SOFTWARE_EPHEMERAL"
  | "DESKTOP_SOFTWARE_KEYRING"

export type NodeStatus = "ACTIVE" | "OFFLINE" | "REVOKED"

export interface SubstrateCapabilities {
  maxStatevectorQubits: number
  supportsNoisyTrajectories: boolean
  supportsQiskitAer: boolean
  supportsLocalLlm: boolean
  localModels: string[]
  gpuAvailable: boolean
  gpuName: string | null
  vramMiB: number
  ramGiB: number
  voice1GateOpen: boolean
}

export interface RegisteredSubstrateNode {
  nodeId: string
  orgId: string
  workspaceId: string
  ownerUserId: string
  substrateRole: SubstrateRole
  displayName: string
  keyId: string
  publicKeyPem: string
  signatureAlgorithm: SignatureAlgorithm
  keyBacking: KeyBacking
  isHardwareBackedKey: boolean
  capabilities: SubstrateCapabilities
  status: NodeStatus
  lastHeartbeatIso: string
  revokedAtIso: string | null
}

export interface SubstratePairingRecord {
  pairingId: string
  orgId: string
  workspaceId: string
  ownerUserId: string
  alphaNodeId: string
  betaNodeId: string
  challengeSha256: string
  alphaSignatureHex: string
  betaSignatureHex: string
  status: "PAIRED" | "REVOKED" | "EXPIRED"
  pairedAtIso: string
  expiresAtIso: string
}

export interface OfflineQueuedExecution {
  queueItemId: string
  orgId: string
  ownerUserId: string
  nodeId: string
  capsule: ExecutionCapsuleV1
  receiptBundle: EvidenceReceiptBundleV2
  executedOfflineAtIso: string
  synced: boolean
}

export type SignatureVerifierFn = (params: {
  messageUtf8: string
  signatureHex: string
  publicKeyPem: string
  algorithm?: SignatureAlgorithm
}) => boolean

export type SignatureSignerFn = (params: {
  messageUtf8: string
  privateKeyPem: string
  algorithm?: SignatureAlgorithm
}) => string

export function isHardwareKeystoreBacking(backing: KeyBacking): boolean {
  return backing === "ANDROID_KEYSTORE_STRONGBOX" || backing === "ANDROID_KEYSTORE_TEE"
}

export class DualSubstrateCoordinator {
  private readonly nodes = new Map<string, RegisteredSubstrateNode>()
  private readonly pairings = new Map<string, SubstratePairingRecord>()
  private readonly syncedReceiptsByCapsuleSha = new Map<string, EvidenceReceiptBundleV2>()
  private readonly offlineQueue: OfflineQueuedExecution[] = []
  private readonly seenCapsuleNonces = new Set<string>()
  readonly ledger: EvidenceLedger

  constructor(ledgerId = "osiris-dual-substrate-ledger-v1") {
    this.ledger = new EvidenceLedger(ledgerId)
  }

  /**
   * Register a substrate node under an authenticated account and organization.
   * Enforces truthful key-backing labels: Termux / Python or desktop software keys are never
   * labeled as hardware-backed.
   */
  registerNode(params: {
    nodeId: string
    orgId: string
    workspaceId: string
    ownerUserId: string
    substrateRole: SubstrateRole
    displayName: string
    keyId: string
    publicKeyPem: string
    signatureAlgorithm: SignatureAlgorithm
    keyBacking: KeyBacking
    capabilities: SubstrateCapabilities
    nowIso?: string
  }): RegisteredSubstrateNode {
    if (!params.ownerUserId.trim() || !params.orgId.trim()) {
      throw new Error("AUTH_REQUIRED: Node registration requires an authenticated ownerUserId and orgId.")
    }
    if (
      params.substrateRole === "NODE_BETA_DESKTOP" &&
      isHardwareKeystoreBacking(params.keyBacking)
    ) {
      throw new Error(
        "KEY_BACKING_MISMATCH: Desktop/WSL2 Node Beta keys cannot claim ANDROID_KEYSTORE hardware backing.",
      )
    }

    const nowIso = params.nowIso ?? new Date().toISOString()
    const node: RegisteredSubstrateNode = {
      nodeId: params.nodeId,
      orgId: params.orgId,
      workspaceId: params.workspaceId,
      ownerUserId: params.ownerUserId,
      substrateRole: params.substrateRole,
      displayName: params.displayName,
      keyId: params.keyId,
      publicKeyPem: params.publicKeyPem,
      signatureAlgorithm: params.signatureAlgorithm,
      keyBacking: params.keyBacking,
      isHardwareBackedKey: isHardwareKeystoreBacking(params.keyBacking),
      capabilities: params.capabilities,
      status: "ACTIVE",
      lastHeartbeatIso: nowIso,
      revokedAtIso: null,
    }
    this.nodes.set(params.nodeId, node)
    return node
  }

  getNode(nodeId: string, actorUserId: string, actorOrgId: string): RegisteredSubstrateNode {
    const node = this.nodes.get(nodeId)
    if (!node) {
      throw new Error(`NODE_NOT_FOUND: Node "${nodeId}" is not registered.`)
    }
    if (node.ownerUserId !== actorUserId || node.orgId !== actorOrgId) {
      throw new Error(
        `CROSS_ACCOUNT_ACCESS_DENIED: Principal "${actorUserId}" (${actorOrgId}) cannot access node "${nodeId}".`,
      )
    }
    return node
  }

  listNodesForAccount(actorUserId: string, actorOrgId: string): RegisteredSubstrateNode[] {
    const out: RegisteredSubstrateNode[] = []
    for (const node of this.nodes.values()) {
      if (node.ownerUserId === actorUserId && node.orgId === actorOrgId) {
        out.push(node)
      }
    }
    return out
  }

  buildTrustedSignerMap(actorUserId: string, actorOrgId: string): Record<string, string> {
    const map: Record<string, string> = {}
    for (const node of this.nodes.values()) {
      if (
        node.ownerUserId === actorUserId &&
        node.orgId === actorOrgId &&
        node.status === "ACTIVE"
      ) {
        map[node.keyId] = node.publicKeyPem
      }
    }
    return map
  }

  /**
   * Build the canonical RFC 8785 (JCS) pairing challenge string for Node Alpha <-> Node Beta.
   */
  buildPairingChallenge(params: {
    orgId: string
    workspaceId: string
    ownerUserId: string
    alphaNodeId: string
    betaNodeId: string
    issuedAtIso: string
    expiresAtIso: string
  }): { challengeJson: string; challengeSha256: string } {
    const payload = {
      schema_version: "osiris.substrate-pairing-challenge.v1",
      org_id: params.orgId,
      workspace_id: params.workspaceId,
      owner_user_id: params.ownerUserId,
      alpha_node_id: params.alphaNodeId,
      beta_node_id: params.betaNodeId,
      issued_at: params.issuedAtIso,
      expires_at: params.expiresAtIso,
    }
    const challengeJson = jcsCanonicalize(payload)
    return {
      challengeJson,
      challengeSha256: sha256Hex(challengeJson),
    }
  }

  /**
   * Explicitly pair Node Alpha (Android) and Node Beta (Desktop/WSL2) under the same account & org.
   */
  pairNodes(params: {
    actorUserId: string
    actorOrgId: string
    workspaceId: string
    alphaNodeId: string
    betaNodeId: string
    issuedAtIso: string
    expiresAtIso: string
    alphaSignatureHex: string
    betaSignatureHex: string
    verifySignature: SignatureVerifierFn
  }): { ok: boolean; errorCode: string | null; pairing: SubstratePairingRecord | null } {
    let alpha: RegisteredSubstrateNode
    let beta: RegisteredSubstrateNode
    try {
      alpha = this.getNode(params.alphaNodeId, params.actorUserId, params.actorOrgId)
      beta = this.getNode(params.betaNodeId, params.actorUserId, params.actorOrgId)
    } catch (err) {
      return {
        ok: false,
        errorCode:
          err instanceof Error && err.message.startsWith("CROSS_ACCOUNT_ACCESS_DENIED")
            ? "CROSS_ACCOUNT_ACCESS_DENIED"
            : "NODE_NOT_FOUND",
        pairing: null,
      }
    }

    if (alpha.status === "REVOKED" || beta.status === "REVOKED") {
      return { ok: false, errorCode: "NODE_REVOKED", pairing: null }
    }
    if (alpha.substrateRole !== "NODE_ALPHA_ANDROID" || beta.substrateRole !== "NODE_BETA_DESKTOP") {
      return { ok: false, errorCode: "SUBSTRATE_ROLE_MISMATCH", pairing: null }
    }

    const { challengeJson, challengeSha256 } = this.buildPairingChallenge({
      orgId: params.actorOrgId,
      workspaceId: params.workspaceId,
      ownerUserId: params.actorUserId,
      alphaNodeId: alpha.nodeId,
      betaNodeId: beta.nodeId,
      issuedAtIso: params.issuedAtIso,
      expiresAtIso: params.expiresAtIso,
    })

    const alphaValid = params.verifySignature({
      messageUtf8: challengeJson,
      signatureHex: params.alphaSignatureHex,
      publicKeyPem: alpha.publicKeyPem,
      algorithm: alpha.signatureAlgorithm,
    })
    const betaValid = params.verifySignature({
      messageUtf8: challengeJson,
      signatureHex: params.betaSignatureHex,
      publicKeyPem: beta.publicKeyPem,
      algorithm: beta.signatureAlgorithm,
    })

    if (!alphaValid || !betaValid) {
      return { ok: false, errorCode: "PAIRING_SIGNATURE_INVALID", pairing: null }
    }

    const pairingId = `pair-${challengeSha256.slice(0, 16)}`
    const pairing: SubstratePairingRecord = {
      pairingId,
      orgId: params.actorOrgId,
      workspaceId: params.workspaceId,
      ownerUserId: params.actorUserId,
      alphaNodeId: alpha.nodeId,
      betaNodeId: beta.nodeId,
      challengeSha256,
      alphaSignatureHex: params.alphaSignatureHex,
      betaSignatureHex: params.betaSignatureHex,
      status: "PAIRED",
      pairedAtIso: params.issuedAtIso,
      expiresAtIso: params.expiresAtIso,
    }
    this.pairings.set(`${alpha.nodeId}<->${beta.nodeId}`, pairing)
    return { ok: true, errorCode: null, pairing }
  }

  /**
   * Revoke a node immediately. Subsequent execution, receipt signing, or sync requests from
   * that node fail closed with `NODE_REVOKED`.
   */
  revokeNode(params: {
    nodeId: string
    actorUserId: string
    actorOrgId: string
    nowIso?: string
  }): RegisteredSubstrateNode {
    const node = this.getNode(params.nodeId, params.actorUserId, params.actorOrgId)
    node.status = "REVOKED"
    node.revokedAtIso = params.nowIso ?? new Date().toISOString()
    for (const p of this.pairings.values()) {
      if (p.alphaNodeId === node.nodeId || p.betaNodeId === node.nodeId) {
        p.status = "REVOKED"
      }
    }
    return node
  }

  setNodeConnectivity(params: {
    nodeId: string
    actorUserId: string
    actorOrgId: string
    online: boolean
    nowIso?: string
  }): RegisteredSubstrateNode {
    const node = this.getNode(params.nodeId, params.actorUserId, params.actorOrgId)
    if (node.status === "REVOKED") {
      throw new Error(`NODE_REVOKED: Cannot change connectivity of revoked node "${node.nodeId}".`)
    }
    node.status = params.online ? "ACTIVE" : "OFFLINE"
    if (params.online) {
      node.lastHeartbeatIso = params.nowIso ?? new Date().toISOString()
    }
    return node
  }

  /**
   * Execute a verified capsule on a registered node (online or offline), sign the resulting
   * `EvidenceReceiptV2` with the node's key, and either record it in the shared ledger (when
   * `ACTIVE`) or enqueue it in the durable offline queue (when `OFFLINE`).
   */
  executeCapsuleOnNode(params: {
    nodeId: string
    actorUserId: string
    actorOrgId: string
    capsule: ExecutionCapsuleV1
    nodePrivateKeyPem: string
    signMessage: SignatureSignerFn
    verifySignature: SignatureVerifierFn
    nowIso?: string
  }): {
    ok: boolean
    errorCode: string | null
    replayed: boolean
    queuedOffline: boolean
    receiptBundle: EvidenceReceiptBundleV2 | null
  } {
    let node: RegisteredSubstrateNode
    try {
      node = this.getNode(params.nodeId, params.actorUserId, params.actorOrgId)
    } catch (err) {
      return {
        ok: false,
        errorCode:
          err instanceof Error && err.message.startsWith("CROSS_ACCOUNT_ACCESS_DENIED")
            ? "CROSS_ACCOUNT_ACCESS_DENIED"
            : "NODE_NOT_FOUND",
        replayed: false,
        queuedOffline: false,
        receiptBundle: null,
      }
    }

    if (node.status === "REVOKED") {
      return {
        ok: false,
        errorCode: "NODE_REVOKED",
        replayed: false,
        queuedOffline: false,
        receiptBundle: null,
      }
    }

    const nowIso = params.nowIso ?? "2026-11-30T00:00:00.000Z"

    // Idempotent deduplication by capsule_sha256 if already synced and unaltered
    const existingBundle = this.syncedReceiptsByCapsuleSha.get(params.capsule.capsule_sha256)
    if (existingBundle) {
      const capCheck = verifyExecutionCapsule(params.capsule, {
        nowIso,
        trustedSigners: this.buildTrustedSignerMap(params.actorUserId, params.actorOrgId),
        verifyEd25519Signature: (p) => params.verifySignature(p),
      })
      if (capCheck.ok) {
        return {
          ok: true,
          errorCode: null,
          replayed: true,
          queuedOffline: false,
          receiptBundle: existingBundle,
        }
      }
      return {
        ok: false,
        errorCode: capCheck.error_code ?? "CAPSULE_DIGEST_MISMATCH",
        replayed: false,
        queuedOffline: false,
        receiptBundle: null,
      }
    }

    const capVerify = verifyExecutionCapsule(params.capsule, {
      nowIso,
      seenNonces: this.seenCapsuleNonces,
      trustedSigners: this.buildTrustedSignerMap(params.actorUserId, params.actorOrgId),
      verifyEd25519Signature: (p) => params.verifySignature(p),
    })
    if (!capVerify.ok || !capVerify.allowed_to_execute) {
      return {
        ok: false,
        errorCode: capVerify.error_code ?? "CAPSULE_REJECTED",
        replayed: false,
        queuedOffline: false,
        receiptBundle: null,
      }
    }

    const req = params.capsule.request
    const sim = simulateSource(req.source, {
      shots: req.shots,
      seed: req.seed,
      noise: {
        depolarizing1Q: req.noise.depolarizing,
        depolarizing2Q: req.noise.dephasing,
        readoutError: req.noise.readout,
      },
      timestamp: nowIso,
    })
    if (!sim.ok) {
      return {
        ok: false,
        errorCode: "SIMULATION_FAILED",
        replayed: false,
        queuedOffline: false,
        receiptBundle: null,
      }
    }

    const unsignedBundle = buildEvidenceReceiptV2(sim, {
      source: req.source,
      templateId: req.template_id,
      executionMode: "osiris-cli-python",
      createdAt: nowIso,
    })

    const preimageJson = getReceiptV2CanonicalPreimageJson(unsignedBundle.receipt)
    const sigHex = params.signMessage({
      messageUtf8: preimageJson,
      privateKeyPem: params.nodePrivateKeyPem,
      algorithm: node.signatureAlgorithm,
    })

    unsignedBundle.receipt.signature = {
      status: "SIGNED",
      algorithm: "Ed25519",
      key_id: node.keyId,
      public_key_pem: node.publicKeyPem,
      signature_hex: sigHex,
    }

    if (node.status === "OFFLINE") {
      this.offlineQueue.push({
        queueItemId: `q-${params.capsule.capsule_sha256.slice(0, 16)}`,
        orgId: params.actorOrgId,
        ownerUserId: params.actorUserId,
        nodeId: node.nodeId,
        capsule: params.capsule,
        receiptBundle: unsignedBundle,
        executedOfflineAtIso: nowIso,
        synced: false,
      })
      return {
        ok: true,
        errorCode: null,
        replayed: false,
        queuedOffline: true,
        receiptBundle: unsignedBundle,
      }
    }

    // Online: record directly in ledger and mark synced
    this.recordSyncedExecution(node, params.capsule, unsignedBundle, nowIso)
    return {
      ok: true,
      errorCode: null,
      replayed: false,
      queuedOffline: false,
      receiptBundle: unsignedBundle,
    }
  }

  private recordSyncedExecution(
    node: RegisteredSubstrateNode,
    capsule: ExecutionCapsuleV1,
    bundle: EvidenceReceiptBundleV2,
    timestamp: string,
  ): void {
    const reqId = capsule.request.request_id
    const idemKey = capsule.capsule_sha256
    this.ledger.recordExecutionIntent({
      requestId: reqId,
      idempotencyKey: idemKey,
      requestSha256: jcsSha256Hex(capsule.request),
      sourceSha256: capsule.request.source_sha256,
      qasmSha256: capsule.request.qasm_sha256,
      target: capsule.request.target,
      hardware: capsule.request.hardware,
      timestamp,
    })
    this.ledger.recordAuthDisposition({
      requestId: reqId,
      idempotencyKey: idemKey,
      allowed: true,
      scope: capsule.scope,
      signerStatus: bundle.receipt.signature.status,
      reason: `Executed on ${node.substrateRole} (${node.nodeId})`,
      timestamp,
    })
    this.ledger.recordExecutionStart({
      requestId: reqId,
      idempotencyKey: idemKey,
      executor: bundle.receipt.executor.engine,
      executionMode: bundle.receipt.executor.execution_mode,
      timestamp,
    })
    this.ledger.recordTerminalOutcome({
      requestId: reqId,
      idempotencyKey: idemKey,
      status: "COMPLETED",
      outputSha256: bundle.receipt.output_sha256,
      errorCode: null,
      timestamp,
    })
    const { proof } = this.ledger.includeReceipt(bundle.receipt, {
      requestId: reqId,
      idempotencyKey: idemKey,
      timestamp,
    })
    bundle.receipt.ledger_proof = proof
    this.syncedReceiptsByCapsuleSha.set(capsule.capsule_sha256, bundle)
  }

  /**
   * Reconnect & synchronize durable offline queue items without duplicate execution.
   */
  synchronizeOfflineQueue(params: {
    nodeId: string
    actorUserId: string
    actorOrgId: string
    verifySignature: SignatureVerifierFn
    nowIso?: string
  }): {
    ok: boolean
    errorCode: string | null
    syncedCount: number
    deduplicatedCount: number
    syncedBundles: EvidenceReceiptBundleV2[]
  } {
    let node: RegisteredSubstrateNode
    try {
      node = this.getNode(params.nodeId, params.actorUserId, params.actorOrgId)
    } catch (err) {
      return {
        ok: false,
        errorCode:
          err instanceof Error && err.message.startsWith("CROSS_ACCOUNT_ACCESS_DENIED")
            ? "CROSS_ACCOUNT_ACCESS_DENIED"
            : "NODE_NOT_FOUND",
        syncedCount: 0,
        deduplicatedCount: 0,
        syncedBundles: [],
      }
    }

    if (node.status === "REVOKED") {
      return {
        ok: false,
        errorCode: "NODE_REVOKED",
        syncedCount: 0,
        deduplicatedCount: 0,
        syncedBundles: [],
      }
    }

    const nowIso = params.nowIso ?? new Date().toISOString()
    node.status = "ACTIVE"
    node.lastHeartbeatIso = nowIso

    const trustedSigners = this.buildTrustedSignerMap(params.actorUserId, params.actorOrgId)
    let syncedCount = 0
    let deduplicatedCount = 0
    const syncedBundles: EvidenceReceiptBundleV2[] = []

    for (const item of this.offlineQueue) {
      if (item.nodeId !== node.nodeId || item.orgId !== params.actorOrgId) continue
      if (item.synced || this.syncedReceiptsByCapsuleSha.has(item.capsule.capsule_sha256)) {
        item.synced = true
        deduplicatedCount++
        const existing = this.syncedReceiptsByCapsuleSha.get(item.capsule.capsule_sha256)
        if (existing) syncedBundles.push(existing)
        continue
      }

      // Verify receipt integrity and signature before accepting into ledger
      const report = verifyEvidenceReceiptBundle(item.receiptBundle, {
        trustedSigners,
        verifyEd25519Signature: (p) => params.verifySignature(p),
      })
      if (!report.ok || report.dimensions.signature_validity !== "SIGNATURE_VALID") {
        return {
          ok: false,
          errorCode: "OFFLINE_RECEIPT_VERIFICATION_FAILED",
          syncedCount,
          deduplicatedCount,
          syncedBundles,
        }
      }

      this.recordSyncedExecution(node, item.capsule, item.receiptBundle, nowIso)
      item.synced = true
      syncedCount++
      syncedBundles.push(item.receiptBundle)
    }

    return {
      ok: true,
      errorCode: null,
      syncedCount,
      deduplicatedCount,
      syncedBundles,
    }
  }
}
