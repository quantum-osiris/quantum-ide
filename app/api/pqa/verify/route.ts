import { type NextRequest, NextResponse } from "next/server"
import { indexReceiptRows, type ReceiptIndex, verifyPqaPayload } from "@/lib/osiris/pqa-verify"
import { requestWorkbench, workbenchConfigured } from "@/lib/osiris/workbench"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

type Chain = { chain_valid?: unknown; rows?: unknown }

/** Rows of the connected receipt chains, or null when the ledger is unavailable or a chain is invalid. */
async function loadConnectedReceipts(): Promise<ReceiptIndex | null> {
  if (!workbenchConfigured()) return null
  try {
    const receipts = (await requestWorkbench("receipts")) as { slice?: Chain; github?: Chain } | null
    if (!receipts || receipts.slice?.chain_valid !== true) return null
    const rows: unknown[] = []
    for (const chain of [receipts.slice, receipts.github]) {
      if (!Array.isArray(chain?.rows)) return null
      rows.push(...chain.rows)
    }
    try {
      const tasks = (await requestWorkbench("agentTasks")) as Chain | null
      if (tasks?.chain_valid === true && Array.isArray(tasks.rows)) rows.push(...tasks.rows)
    } catch {
      // Optional agent task chain
    }
    return indexReceiptRows(rows)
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

  const ledger = await loadConnectedReceipts()
  const outcome = verifyPqaPayload(rawBody, ledger)
  return NextResponse.json(outcome.body, { status: outcome.httpStatus, headers: NO_STORE })
}
