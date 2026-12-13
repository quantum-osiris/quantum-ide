import { NextResponse, type NextRequest } from "next/server"
import {
  verifyProvenanceManifestHash,
  type ProvenanceManifest,
} from "@/lib/osiris/provenance-manifest"
import { DEMO_HELIOS_PROOF_ID, getReferencePublicProof } from "@/lib/osiris/public-proof"
import {
  verifyEvidenceReceiptBundle,
  type ReceiptVerificationReport,
} from "@/lib/quantum/evidence-receipt"
import { VERIFIED_EVIDENCE_LEDGER } from "@/lib/quantum/workspace-data"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }
const MAX_CAPSULE_FILE_BYTES = 524_288
const ZENODO_UA = "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)"

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export function parseZenodoIdentifier(raw: string): {
  ok: true
  environment: "production" | "sandbox"
  recordId: string
  canonicalDoi: string
  apiUrl: string
  recordHtmlUrl: string
} | {
  ok: false
  error: string
} {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: "Provide a Zenodo DOI (e.g. 10.5281/zenodo.19122425)." }

  const prodMatch =
    /^(?:https?:\/\/doi\.org\/)?(10\.5281\/zenodo\.(\d+))$/i.exec(trimmed) ??
    /^https?:\/\/(?:www\.)?zenodo\.org\/records?\/(\d+)\/?$/i.exec(trimmed)
  if (prodMatch) {
    const recordId = prodMatch[2] ?? prodMatch[1]
    return {
      ok: true,
      environment: "production",
      recordId,
      canonicalDoi: `10.5281/zenodo.${recordId}`,
      apiUrl: `https://zenodo.org/api/records/${recordId}`,
      recordHtmlUrl: `https://zenodo.org/records/${recordId}`,
    }
  }

  const sandboxMatch =
    /^(?:https?:\/\/doi\.org\/)?(10\.5072\/zenodo\.(\d+))$/i.exec(trimmed) ??
    /^https?:\/\/sandbox\.zenodo\.org\/records?\/(\d+)\/?$/i.exec(trimmed)
  if (sandboxMatch) {
    const recordId = sandboxMatch[2] ?? sandboxMatch[1]
    return {
      ok: true,
      environment: "sandbox",
      recordId,
      canonicalDoi: `10.5072/zenodo.${recordId}`,
      apiUrl: `https://sandbox.zenodo.org/api/records/${recordId}`,
      recordHtmlUrl: `https://sandbox.zenodo.org/records/${recordId}`,
    }
  }

  return {
    ok: false,
    error: "Invalid Zenodo identifier. Expected 10.5281/zenodo.<id>, 10.5072/zenodo.<id>, or a zenodo.org/records/<id> URL.",
  }
}

function isAllowedZenodoAssetUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr)
    return u.protocol === "https:" && (u.hostname === "zenodo.org" || u.hostname === "sandbox.zenodo.org")
  } catch {
    return false
  }
}

interface ZenodoRecordFile {
  key?: string
  size?: number
  checksum?: string
  links?: { self?: string }
}

export async function GET(request: NextRequest) {
  const rawDoi = new URL(request.url).searchParams.get("doi") ?? ""
  const parsed = parseZenodoIdentifier(rawDoi)
  if (!parsed.ok) {
    return jsonNoStore({ ok: false, error: parsed.error, error_code: "INVALID_ZENODO_DOI" }, 400)
  }

  const curatedMatch = VERIFIED_EVIDENCE_LEDGER.find(
    (entry) => entry.doi?.toLowerCase() === parsed.canonicalDoi.toLowerCase(),
  )
  const refProof = getReferencePublicProof(DEMO_HELIOS_PROOF_ID)
  const sampleProofMatch =
    refProof?.zenodo_doi && refProof.zenodo_doi.toLowerCase() === parsed.canonicalDoi.toLowerCase()
      ? DEMO_HELIOS_PROOF_ID
      : null

  const ledgerCrossRef = {
    curatedLedgerId: curatedMatch?.id ?? null,
    curatedTitle: curatedMatch?.title ?? null,
    curatedVerdict: curatedMatch?.verdictLabel ?? curatedMatch?.verdict ?? null,
    curatedEvidenceClass: curatedMatch?.evidenceClass ?? null,
    publicProofDispositionId: sampleProofMatch,
  }

  let recRes: Response
  try {
    recRes = await fetch(parsed.apiUrl, {
      headers: {
        Accept: "application/json",
        "User-Agent": ZENODO_UA,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    })
  } catch {
    return jsonNoStore(
      {
        ok: false,
        doi: parsed.canonicalDoi,
        environment: parsed.environment,
        recordUrl: parsed.recordHtmlUrl,
        ledgerCrossRef,
        error: "Zenodo API could not be reached from this runtime; no live record metadata or capsule hashes were fabricated.",
        error_code: "ZENODO_UNREACHABLE",
      },
      502,
    )
  }

  if (!recRes.ok) {
    return jsonNoStore(
      {
        ok: false,
        doi: parsed.canonicalDoi,
        environment: parsed.environment,
        recordUrl: parsed.recordHtmlUrl,
        upstreamStatus: recRes.status,
        ledgerCrossRef,
        error:
          recRes.status === 404
            ? `Zenodo record ${parsed.canonicalDoi} was not found (HTTP 404).`
            : `Zenodo API returned HTTP ${recRes.status}.`,
        error_code: recRes.status === 404 ? "ZENODO_RECORD_NOT_FOUND" : "ZENODO_UPSTREAM_ERROR",
      },
      recRes.status === 404 ? 404 : 502,
    )
  }

  const recJson = (await recRes.json().catch(() => null)) as {
    id?: number
    doi?: string
    links?: { html?: string; latest_html?: string }
    metadata?: {
      title?: string
      publication_date?: string
      creators?: Array<{ name?: string; affiliation?: string }>
      resource_type?: { type?: string; title?: string }
      license?: { id?: string }
    }
    files?: ZenodoRecordFile[]
  } | null

  if (!recJson || typeof recJson !== "object") {
    return jsonNoStore({ ok: false, error: "Malformed JSON returned by Zenodo API." }, 502)
  }

  const files = Array.isArray(recJson.files) ? recJson.files : []
  const normalizedFiles = files.map((f) => ({
    key: typeof f.key === "string" ? f.key : "unknown",
    size: typeof f.size === "number" ? f.size : 0,
    checksum: typeof f.checksum === "string" ? f.checksum : null,
    downloadUrl: typeof f.links?.self === "string" && isAllowedZenodoAssetUrl(f.links.self) ? f.links.self : null,
  }))

  // Inspect attached OSIRIS capsule artifacts (bounded <= 512 KiB, strict host check)
  let capsuleKind:
    | "OSIRIS_RECEIPT_V2"
    | "OSIRIS_PROVENANCE_V1"
    | "ARCHIVAL_RECORD_NO_EMBEDDED_RECEIPT" = "ARCHIVAL_RECORD_NO_EMBEDDED_RECEIPT"
  let integrityVerified: boolean | null = null
  let receiptReport: ReceiptVerificationReport | null = null
  let manifestSha256: string | null = null

  const receiptCandidate = normalizedFiles.find(
    (f) =>
      f.downloadUrl &&
      f.size > 0 &&
      f.size <= MAX_CAPSULE_FILE_BYTES &&
      (f.key.endsWith(".receipt.json") || f.key.endsWith(".bundle.json")),
  )
  const provenanceCandidate = normalizedFiles.find(
    (f) => f.downloadUrl && f.size > 0 && f.size <= MAX_CAPSULE_FILE_BYTES && f.key === "osiris-provenance.json",
  )

  if (receiptCandidate?.downloadUrl) {
    try {
      const fRes = await fetch(receiptCandidate.downloadUrl, {
        headers: { Accept: "application/json", "User-Agent": ZENODO_UA },
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      })
      if (fRes.ok) {
        const rawText = await fRes.text()
        if (Buffer.byteLength(rawText, "utf8") <= MAX_CAPSULE_FILE_BYTES) {
          capsuleKind = "OSIRIS_RECEIPT_V2"
          receiptReport = verifyEvidenceReceiptBundle(rawText)
          integrityVerified =
            receiptReport.ok && receiptReport.dimensions.payload_integrity === "INTEGRITY_VERIFIED"
        }
      }
    } catch {
      // Leave integrityVerified = null if bucket fetch timed out
    }
  } else if (provenanceCandidate?.downloadUrl) {
    try {
      const fRes = await fetch(provenanceCandidate.downloadUrl, {
        headers: { Accept: "application/json", "User-Agent": ZENODO_UA },
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      })
      if (fRes.ok) {
        const rawText = await fRes.text()
        if (Buffer.byteLength(rawText, "utf8") <= MAX_CAPSULE_FILE_BYTES) {
          const parsedManifest = JSON.parse(rawText) as ProvenanceManifest
          if (parsedManifest?.schema === "osiris-provenance/v1") {
            capsuleKind = "OSIRIS_PROVENANCE_V1"
            integrityVerified = verifyProvenanceManifestHash(parsedManifest)
            manifestSha256 =
              typeof parsedManifest.manifest_sha256 === "string" ? parsedManifest.manifest_sha256 : null
          }
        }
      }
    } catch {
      // Leave integrityVerified = null on parse/timeout
    }
  }

  return jsonNoStore({
    ok: true,
    doi: recJson.doi ?? parsed.canonicalDoi,
    environment: parsed.environment,
    recordId: recJson.id ?? Number(parsed.recordId),
    recordUrl: recJson.links?.html ?? recJson.links?.latest_html ?? parsed.recordHtmlUrl,
    metadata: {
      title: recJson.metadata?.title ?? "Untitled Zenodo Record",
      publicationDate: recJson.metadata?.publication_date ?? null,
      creators: (recJson.metadata?.creators ?? []).map((c) => ({
        name: c.name ?? "Unknown",
        affiliation: c.affiliation ?? null,
      })),
      uploadType: recJson.metadata?.resource_type?.title ?? recJson.metadata?.resource_type?.type ?? null,
      license: recJson.metadata?.license?.id ?? null,
    },
    files: normalizedFiles.map(({ key, size, checksum }) => ({ key, size, checksum })),
    capsuleVerification: {
      kind: capsuleKind,
      integrityVerified,
      receiptSha256: receiptReport?.computed_receipt_sha256 ?? null,
      payloadIntegrity: receiptReport?.dimensions.payload_integrity ?? null,
      hardwareProvenance: receiptReport?.dimensions.hardware_provenance ?? null,
      manifestSha256,
    },
    ledgerCrossRef,
    disclaimer:
      "Zenodo DOI resolution verifies archival existence and recomputes embedded OSIRIS RFC 8785 / provenance digests when present. It does not by itself establish scientific validity or physical QPU execution.",
  })
}
