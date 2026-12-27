import { NextResponse, type NextRequest } from "next/server"
import { searchGithubTwoPass, searchLocalLedgerPriorArt, searchZenodoTwoPass, specificTopic } from "@/lib/osiris/research-radar"

export const runtime = "nodejs"

const NO_STORE = { "Cache-Control": "no-store" }
// Successful source answers are shared on the server for an hour: they hold public metadata only, and
// anonymous GitHub search allows few requests a minute. Next.js does not store failed responses.
const sharedFetch: typeof fetch = (input, init) => fetch(input, { ...init, next: { revalidate: 3600 } })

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
      searchZenodoTwoPass({ query, limit, fetchImpl: sharedFetch }),
      searchGithubTwoPass({ query, limit, fetchImpl: sharedFetch }),
    ])
    // Pinned records are offered only when they share the query's most specific word.
    const fallback = zenodo.items.length === 0 ? searchLocalLedgerPriorArt(specificTopic(query), 4) : []

    return NextResponse.json({
      query,
      zenodo: zenodo.items,
      github: github.items,
      fallback,
      sources: {
        zenodo: zenodo.items.length ? "LIVE_PUBLIC_API" : fallback.length ? "LOCAL_VERIFIED_LEDGER" : "NO_RESULTS",
        github: github.items.length ? "LIVE_PUBLIC_API" : "NO_RESULTS",
      },
      status: { zenodo: zenodo.status, github: github.status },
      disclaimer: "Public metadata search does not prove hardware execution. Local ledger entries are labeled separately from live API results.",
    }, { headers: NO_STORE })
  } catch {
    return NextResponse.json({ error: "Research services are temporarily unavailable.", fallback: [] }, { status: 502, headers: NO_STORE })
  }
}
