import { NextResponse } from "next/server"
import { VERIFIED_EVIDENCE_LEDGER } from "@/lib/quantum/workspace-data"

export const dynamic = "force-dynamic"

export async function GET() {
  const items = VERIFIED_EVIDENCE_LEDGER
    .filter((entry) => entry.evidenceClass === "HARDWARE_ATTESTED" && entry.evidenceTag === "HARDWARE" && typeof entry.doi === "string")
    .slice(0, 12)
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      doi: entry.doi,
      backend: entry.backend ?? "not recorded",
      shots: Number.isSafeInteger(entry.shots) ? entry.shots : null,
      verdict: entry.verdictLabel ?? entry.verdict ?? "not recorded",
      provenance: "LOCAL_VERIFIED_EVIDENCE_LEDGER",
    }))
  return NextResponse.json({ items, disclaimer: "Curated evidence catalog only. Verify each linked artifact before making scientific or QPU claims." }, { headers: { "Cache-Control": "no-store" } })
}
