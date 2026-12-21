import { randomInt } from "node:crypto"
import { runSimulation } from "../../../../lib/calibration/run.ts"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const headers = {"Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff"}

// Fixed-cost in-process simulation only. No circuit, provider, key or shot budget from the client.
export async function POST(request: Request) {
  const url = new URL(request.url)
  if (request.method !== "POST" || url.search || request.headers.get("origin") !== url.origin ||
    request.headers.get("x-horus-experiment") !== "calibration-v1" || request.headers.has("authorization") ||
    request.headers.has("transfer-encoding") || Number(request.headers.get("content-length")) > 0 ||
    (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
    return Response.json({error:"Invalid simulation request"},{status:400,headers})
  }
  try {
    // Some runtimes expose an empty stream even for a bodyless POST.
    if (request.body) {
      const reader = request.body.getReader()
      const {done} = await reader.read()
      if (!done) {
        await reader.cancel()
        return Response.json({error:"Unexpected request body"},{status:400,headers})
      }
    }
    const report=runSimulation(randomInt(1,0x100000000),new Date().toISOString())
    return Response.json(report,{headers})
  } catch {
    return Response.json({error:"Simulation unavailable"},{status:503,headers})
  }
}
