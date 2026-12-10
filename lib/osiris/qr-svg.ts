/**
 * Pure, zero-dependency ISO/IEC 18004 QR Code (Byte mode, ECC Level L, Versions 1..12) matrix generator
 * and compact URL-hash receipt permalink codec for mobile / Galaxy Z Fold 8 QR verification.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` loads and verifies it directly.
 */
import type { EvidenceReceiptBundleV2 } from "../quantum/evidence-receipt.ts"

export interface CompactMobileReceiptCard {
  v: 1
  id: string
  cls: "EDGE_MOBILE" | "CLASSICAL_SIMULATOR" | "HARDWARE_EMULATOR" | "PHYSICAL_QPU"
  sha: string
  src: string
  qasm: string
  shots: number
  seed: number
  prng: string
  ts: string
  top: Array<[string, number]>
}

function toBase64Url(utf8: string): string {
  const bytes = new TextEncoder().encode(utf8)
  let bin = ""
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64")
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

function fromBase64Url(b64url: string): string {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4)
  if (typeof atob === "function") {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new TextDecoder().decode(bytes)
  }
  return Buffer.from(b64, "base64").toString("utf8")
}

export function deriveCanonicalExecutionClass(bundle: EvidenceReceiptBundleV2): CompactMobileReceiptCard["cls"] {
  const r = bundle.receipt
  if (r.executor?.hardware === true || r.evidence_class === "HARDWARE_VERIFIED") return "PHYSICAL_QPU"
  const mode = `${r.executor?.execution_mode ?? ""} ${r.executor?.engine ?? ""}`.toLowerCase()
  if (mode.includes("edge") || mode.includes("mobile") || mode.includes("android")) return "EDGE_MOBILE"
  if (mode.includes("emulator") || mode.includes("noisy-hw")) return "HARDWARE_EMULATOR"
  return "CLASSICAL_SIMULATOR"
}

export function encodeCompactReceiptHash(bundle: EvidenceReceiptBundleV2): string {
  const r = bundle.receipt
  const entries = Object.entries(r.output_digest?.counts ?? {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
  const card: CompactMobileReceiptCard = {
    v: 1,
    id: r.receipt_id,
    cls: deriveCanonicalExecutionClass(bundle),
    sha: r.receipt_sha256,
    src: r.source_sha256.slice(0, 16),
    qasm: r.qasm_sha256.slice(0, 16),
    shots: r.execution_parameters.shots,
    seed: r.execution_parameters.seed,
    prng: r.executor.prng,
    ts: r.created_at,
    top: entries,
  }
  return toBase64Url(JSON.stringify(card))
}

export function decodeCompactReceiptHash(encoded: string): CompactMobileReceiptCard | null {
  try {
    const raw = JSON.parse(fromBase64Url(encoded.trim())) as Partial<CompactMobileReceiptCard>
    if (
      raw?.v !== 1 ||
      typeof raw.id !== "string" ||
      typeof raw.sha !== "string" ||
      !/^[0-9a-f]{64}$/i.test(raw.sha) ||
      typeof raw.shots !== "number" ||
      typeof raw.seed !== "number" ||
      !Array.isArray(raw.top)
    ) {
      return null
    }
    return raw as CompactMobileReceiptCard
  } catch {
    return null
  }
}

export function encodeFullReceiptBundleHash(bundle: EvidenceReceiptBundleV2): string {
  return toBase64Url(JSON.stringify(bundle))
}

export function decodeFullReceiptBundleHash(encoded: string): string | null {
  try {
    return fromBase64Url(encoded.trim())
  } catch {
    return null
  }
}

// ── ISO/IEC 18004 QR Code (ECC Level L, Versions 1..14, Single/Multi-block RS) ──
// [totalCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataCwGroup1, numBlocksGroup2, dataCwGroup2]
const VERSION_L_SPECS: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
  [0, 0, 0, 0, 0, 0],
  [26, 7, 1, 19, 0, 0],     // v1 (17 bytes)
  [44, 10, 1, 34, 0, 0],    // v2 (32 bytes)
  [70, 15, 1, 55, 0, 0],    // v3 (53 bytes)
  [100, 20, 1, 80, 0, 0],   // v4 (78 bytes)
  [134, 26, 1, 108, 0, 0],  // v5 (106 bytes)
  [172, 18, 2, 68, 0, 0],   // v6 (134 bytes)
  [196, 20, 2, 78, 0, 0],   // v7 (154 bytes)
  [242, 24, 2, 97, 0, 0],   // v8 (192 bytes)
  [292, 30, 2, 116, 0, 0],  // v9 (230 bytes)
  [346, 18, 2, 68, 2, 69],  // v10 (271 bytes)
  [404, 20, 4, 81, 0, 0],   // v11 (321 bytes)
  [466, 24, 2, 92, 2, 93],  // v12 (367 bytes)
  [532, 26, 4, 107, 0, 0],  // v13 (425 bytes)
  [581, 30, 3, 115, 1, 116], // v14 (458 bytes)
]

const ALIGNMENT_COORDS: ReadonlyArray<readonly number[]> = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
;(() => {
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
})()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen)
  const rem = new Uint8Array(ecLen)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecLen - 1] = 0
    for (let j = 0; j < ecLen; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor)
    }
  }
  return rem
}

export function buildQrMatrix(text: string): boolean[][] {
  const payload = new TextEncoder().encode(text)
  let version = 1
  while (version <= 14) {
    const [, , b1, d1, b2, d2] = VERSION_L_SPECS[version]
    const totalDataCw = b1 * d1 + b2 * d2
    const headerBits = 4 + (version >= 10 ? 16 : 8)
    const maxBytes = Math.floor((totalDataCw * 8 - headerBits) / 8)
    if (payload.length <= maxBytes) break
    version++
  }
  if (version > 14) {
    throw new RangeError(`QR payload length (${payload.length} B) exceeds v14-L capacity (458 B)`)
  }

  const [, ecLen, b1, d1, b2, d2] = VERSION_L_SPECS[version]
  const totalDataCw = b1 * d1 + b2 * d2
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }

  pushBits(0b0100, 4) // Byte mode
  pushBits(payload.length, version >= 10 ? 16 : 8)
  for (let i = 0; i < payload.length; i++) pushBits(payload[i], 8)
  const maxDataBits = totalDataCw * 8
  pushBits(0, Math.min(4, maxDataBits - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)

  const dataBytes = new Uint8Array(totalDataCw)
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k]
    dataBytes[i] = b
  }
  let padToggle = true
  for (let i = bits.length / 8; i < totalDataCw; i++) {
    dataBytes[i] = padToggle ? 0xec : 0x11
    padToggle = !padToggle
  }

  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (let i = 0; i < b1; i++) {
    const blk = dataBytes.slice(offset, offset + d1)
    offset += d1
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecLen))
  }
  for (let i = 0; i < b2; i++) {
    const blk = dataBytes.slice(offset, offset + d2)
    offset += d2
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecLen))
  }

  const interleaved: number[] = []
  const maxBlkLen = Math.max(d1, d2)
  for (let col = 0; col < maxBlkLen; col++) {
    for (const blk of dataBlocks) if (col < blk.length) interleaved.push(blk[col])
  }
  for (let col = 0; col < ecLen; col++) {
    for (const blk of ecBlocks) interleaved.push(blk[col])
  }

  const size = version * 4 + 17
  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const isFunc: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    modules[r][c] = dark
    isFunc[r][c] = true
  }

  const drawFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunc(topR + dr, leftC + dc, inOuter && (onBorder || inCore))
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  const align = ALIGNMENT_COORDS[version]
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue
      const cr = align[i]
      const cc = align[j]
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1)
        }
      }
    }
  }

  // Reserve format info & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
    if (i < 8) {
      setFunc(8, size - 1 - i, false)
      setFunc(size - 1 - i, 8, false)
    }
  }
  setFunc(size - 8, 8, true)

  if (version >= 7) {
    let rem = version
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const vBits = (version << 12) | rem
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) !== 0
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunc(b, a, dark)
      setFunc(a, b, dark)
    }
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  let bitIdx = 0
  const totalBits = interleaved.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dc = 0; dc < 2; dc++) {
        const c = right - dc
        if (isFunc[r][c]) continue
        let dark = false
        if (bitIdx < totalBits) {
          dark = ((interleaved[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0
          bitIdx++
        }
        if ((r + c) % 2 === 0) dark = !dark
        modules[r][c] = dark
      }
    }
    upward = !upward
  }

  // Format bits for ECC Level L (01) + Mask 0 (000) -> data = 0b01000
  const fmtData = 0b01000
  let fRem = fmtData
  for (let i = 0; i < 10; i++) fRem = (fRem << 1) ^ ((fRem >>> 9) * 0x537)
  const fmtBits = ((fmtData << 10) | fRem) ^ 0x5412
  const getFmt = (idx: number) => ((fmtBits >>> idx) & 1) !== 0

  for (let i = 0; i <= 5; i++) setFunc(8, i, getFmt(14 - i))
  setFunc(8, 7, getFmt(8))
  setFunc(8, 8, getFmt(7))
  setFunc(7, 8, getFmt(6))
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, getFmt(14 - i))

  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, getFmt(i))
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, getFmt(i))

  return modules
}
