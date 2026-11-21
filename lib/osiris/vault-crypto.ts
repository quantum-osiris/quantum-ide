/**
 * Pure AES-256-GCM envelope encryption helper for tenant OAuth & BYOK secrets (Sprint 2 / S2-01).
 *
 * Wire format: `v1:<24-hex-iv>:<32-hex-auth-tag>:<hex-ciphertext>`
 * Also supports legacy 3-part `<iv>:<tag>:<ciphertext>` payloads for decryption compatibility.
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` can import it directly.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto"

const HEX_KEY_RE = /^[0-9a-f]{64}$/i
const HEX_RE = /^[0-9a-f]+$/i
const VERSION_PREFIX = "v1"

export function parseMasterKey(masterKeyHex?: string | null): Buffer {
  const normalized = masterKeyHex?.trim() ?? ""
  if (!HEX_KEY_RE.test(normalized)) {
    throw new Error("OSIRIS_VAULT_MASTER_KEY must be a 64-character hex string (32 bytes)")
  }
  return Buffer.from(normalized, "hex")
}

export function encryptSecret(plaintext: string, masterKeyHex?: string | null): string {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new Error("Secret plaintext must be a non-empty string")
  }
  const key = parseMasterKey(masterKeyHex)
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${VERSION_PREFIX}:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`
}

export function decryptSecret(payload: string, masterKeyHex?: string | null): string {
  if (typeof payload !== "string" || payload.length === 0) {
    throw new Error("Encrypted secret payload is empty")
  }
  const key = parseMasterKey(masterKeyHex)
  const parts = payload.split(":")

  let ivHex: string
  let tagHex: string
  let dataHex: string

  if (parts.length === 4 && parts[0] === VERSION_PREFIX) {
    ;[, ivHex, tagHex, dataHex] = parts
  } else if (parts.length === 3) {
    ;[ivHex, tagHex, dataHex] = parts
  } else {
    throw new Error("Malformed encrypted secret payload")
  }

  if (
    ivHex.length !== 24 ||
    tagHex.length !== 32 ||
    dataHex.length === 0 ||
    dataHex.length % 2 !== 0 ||
    !HEX_RE.test(ivHex) ||
    !HEX_RE.test(tagHex) ||
    !HEX_RE.test(dataHex)
  ) {
    throw new Error("Malformed encrypted secret encoding")
  }

  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"))
  decipher.setAuthTag(Buffer.from(tagHex, "hex"))
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ])
  return decrypted.toString("utf8")
}

/** Deterministic non-reversible key fingerprint for UI display and audit logs. */
export function secretFingerprint(plaintext: string): string {
  return createHash("sha256").update(plaintext, "utf8").digest("hex").slice(0, 12)
}

/** Constant-time UTF-8 string comparison (for OAuth CSRF state checks). */
export function constantTimeEqualString(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest()
  const hb = createHash("sha256").update(b, "utf8").digest()
  return timingSafeEqual(ha, hb)
}
