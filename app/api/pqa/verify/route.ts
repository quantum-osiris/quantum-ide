import { type NextRequest, NextResponse } from "next/server"
import { receiptHashes } from "@/lib/osiris/mission-store"
import { verifyPqaPayload } from "@/lib/osiris/pqa-verify"
import { requestWorkbench, workbenchConfigured } from "@/lib/osiris/workbench"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

async function loadConnectedReceiptHashes(): Promise<Set<string> | null> {
  if (!workbenchConfigured()) return null
  try {
    const receipts = await requestWorkbench("receipts")
    const r = receipts as { slice?: { chain_valid?: unknown }; github?: { chain_valid?: unknown } } | null
    if (!r || r.slice?.chain_valid !== true) return null
    const hashes = receiptHashes(receipts)
    if (!hashes) return null
    try {
      const tasks = (await requestWorkbench("agentTasks")) as { chain_valid?: unknown; rows?: Array<{ hash?: unknown }> } | null
      if (tasks?.chain_valid === true && Array.isArray(tasks.rows)) {
        for (const row of tasks.rows) {
          if (typeof row?.hash === "string") hashes.add(row.hash.toLowerCase())
        }
      }
    } catch {
      // Optional agent task chain
    }
    return hashes
  } catch {
    return null
  }
}

export async function POST(request: NextRequest) {
  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return NextResponse.json(
      {
        verified: false,
        status: "MISSING_EVIDENCE",
        scientific_validity: "NOT_ESTABLISHED",
        error: "Invalid JSON request body.",
      },
      { status: 400, headers: NO_STORE },
    )
  }

  const ledgerHashes = await loadConnectedReceiptHashes()
  const outcome = verifyPqaPayload(rawBody, ledgerHashes)
  return NextResponse.json(outcome.body, { status: outcome.httpStatus, headers: NO_STORE })
}
