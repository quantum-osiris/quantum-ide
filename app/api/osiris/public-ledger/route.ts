import { NextResponse } from "next/server"
import { VERIFIED_EVIDENCE_LEDGER } from "@/lib/quantum/workspace-data"
import { canonicalFromLedger, INTEGRITY_IS_NOT_VALIDITY } from "@/lib/quantum/evidence-taxonomy"

export const dynamic = "force-dynamic"

export async function GET() {
  const items = VERIFIED_EVIDENCE_LEDGER
    .filter((entry) => entry.evidenceClass === "HARDWARE_ATTESTED" && entry.evidenceTag === "HARDWARE" && typeof entry.doi === "string")
    .slice(0, 12)
    .map((entry) => {
      const canonical = canonicalFromLedger(entry)
      return {
        id: entry.id,
        title: entry.title,
        doi: entry.doi,
        backend: entry.backend ?? "not recorded",
        shots: Number.isSafeInteger(entry.shots) ? entry.shots : null,
        verdict: entry.verdictLabel ?? entry.verdict ?? "not recorded",
        provenance: "LOCAL_VERIFIED_EVIDENCE_LEDGER",
        // Shared vocabulary (lib/quantum/evidence-taxonomy.ts): evidence source and verdict are independent fields.
        canonicalEvidenceClass: canonical.evidenceClass,
        experimentVerdict: canonical.verdict,
        evidenceBasis: canonical.basis,
      }
    })
  return NextResponse.json({ items, disclaimer: "Curated evidence catalog only. Verify each linked artifact before making scientific or QPU claims.", integrity: INTEGRITY_IS_NOT_VALIDITY }, { headers: { "Cache-Control": "no-store" } })
}
