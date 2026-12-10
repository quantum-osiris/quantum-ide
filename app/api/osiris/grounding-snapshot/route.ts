import { NextResponse } from "next/server"
import { buildGroundingCorpusSnapshot } from "@/lib/osiris/grounding-corpus"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const snapshot = buildGroundingCorpusSnapshot()
  return NextResponse.json(snapshot, {
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=300",
      "X-Osiris-Corpus-Sha256": snapshot.corpus_sha256,
    },
  })
}
