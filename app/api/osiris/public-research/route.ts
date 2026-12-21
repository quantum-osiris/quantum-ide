import { NextResponse, type NextRequest } from "next/server"
import { VERIFIED_EVIDENCE_LEDGER } from "@/lib/quantum/workspace-data"
import { searchGithubTwoPass, searchZenodoTwoPass } from "@/lib/osiris/research-radar"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const query = (params.get("q") ?? "quantum error correction").trim().slice(0, 160)
  const limitValue = Number(params.get("limit") ?? 6)
  const limit = Number.isInteger(limitValue) ? Math.max(1, Math.min(8, limitValue)) : 6
  if (!query || /[\u0000-\u001f\u007f]/.test(query)) {
    return NextResponse.json({ error: "Enter a bounded search query." }, { status: 400, headers: NO_STORE })
  }

  try {
    const [zenodo, github] = await Promise.all([
      searchZenodoTwoPass({ query, limit }),
      searchGithubTwoPass({ query, limit }),
    ])
    const ledgerFallback = VERIFIED_EVIDENCE_LEDGER
      .filter((entry) => entry.evidenceClass === "HARDWARE_REPORTED" && typeof entry.doi === "string")
      .slice(0, 4)
      .map((entry) => ({
        id: `ledger:${entry.id}`,
        source: "zenodo" as const,
        title: entry.title,
        summary: entry.summary,
        url: `https://doi.org/${entry.doi}`,
        doi: entry.doi,
        publishedAt: undefined,
        resourceType: "curated evidence ledger entry",
        provenance: "LOCAL_LEDGER" as const,
      }))

    return NextResponse.json({
      query,
      zenodo: zenodo.items,
      github: github.items,
      fallback: zenodo.items.length === 0 ? ledgerFallback : [],
      sources: {
        zenodo: zenodo.items.length ? "LIVE_PUBLIC_API" : ledgerFallback.length ? "LOCAL_VERIFIED_LEDGER" : "NO_RESULTS",
        github: github.items.length ? "LIVE_PUBLIC_API" : "NO_RESULTS",
      },
      disclaimer: "Public metadata search does not prove hardware execution. Local ledger entries are labeled separately from live API results.",
    }, { headers: NO_STORE })
  } catch {
    return NextResponse.json({ error: "Research services are temporarily unavailable.", fallback: [] }, { status: 502, headers: NO_STORE })
  }
}
