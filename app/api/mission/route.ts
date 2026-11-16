import { randomUUID } from "node:crypto"
import { clientError, readClientJSON, requestWorkbench, verifyLocalRequest, WorkbenchError } from "@/lib/osiris/workbench"
import { loadMission, updateMission } from "@/lib/osiris/mission-file"
import { apply, agentTaskReceiptHashes, MissionError, receiptHashes } from "@/lib/osiris/mission-store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const NO_STORE = { "Cache-Control": "no-store" }

export async function GET(req: Request) {
  try {
    verifyLocalRequest(req)
    return Response.json({ ok: true, state: await loadMission() }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof WorkbenchError) return clientError(error)
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "Could not read the stored projects." }, { status: 500, headers: NO_STORE })
  }
}

/** Is this hash in the OSIRIS service's receipt chains right now? Any failure means no. */
async function receiptKnown(hash: unknown): Promise<boolean> {
  if (typeof hash !== "string") return false
  const target = hash.trim().toLowerCase()
  try {
    const hashes = receiptHashes(await requestWorkbench("receipts"))
    if (hashes !== null && hashes.has(target)) return true
  } catch { return false }
  try {
    const agentHashes = agentTaskReceiptHashes(await requestWorkbench("agentTasks"))
    return agentHashes !== null && agentHashes.has(target)
  } catch { return false }
}

export async function POST(req: Request) {
  try {
    const action = await readClientJSON(req)
    const needsReceipt = action.type === "research.verify" || action.type === "disposition.record"
    const known = needsReceipt ? await receiptKnown(action.receiptHash) : false
    const state = await updateMission((current) => apply(current, action, { now: new Date().toISOString(), newId: () => randomUUID().slice(0, 12), receiptKnown: known }))
    return Response.json({ ok: true, state }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof MissionError) return Response.json({ ok: false, error: error.message }, { status: 400, headers: NO_STORE })
    if (error instanceof WorkbenchError) return clientError(error)
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "Could not save." }, { status: 500, headers: NO_STORE })
  }
}
