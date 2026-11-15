import { clientError, readClientJSON, requestWorkbench } from "@/lib/osiris/workbench"
import { formatClaimsRegister } from "@/lib/osiris/evidence"

export const runtime = "nodejs"
const COMMANDS = ["help", "status", "repos", "governance", "jobs", "receipts", "claims", "examples"] as const
type Command = typeof COMMANDS[number]

export async function POST(req: Request) {
  try {
    const body = await readClientJSON(req)
    if (typeof body.command !== "string" || body.command.length > 32) {
      return Response.json({ ok: false, error: "Invalid terminal command." }, { status: 400 })
    }
    const command = body.command.trim().toLowerCase()
    if (!COMMANDS.includes(command as Command)) {
      return Response.json({ ok: false, error: "Command not permitted. Allowed: help, status, repos, governance, jobs, receipts, claims, examples. No shell execution." }, { status: 400 })
    }
    if (command === "help") return Response.json({ ok: true, command, result: "Read-only commands: status, repos, governance, jobs, receipts, claims, examples. 'clear' clears this terminal. No shell, GitHub writes, or hardware submissions." })
    // The claims register, with each claim's verdict and standing, as readable text.
    if (command === "claims") {
      return Response.json({ ok: true, command, result: formatClaimsRegister(await requestWorkbench("claims")) }, { headers: { "Cache-Control": "no-store" } })
    }
    // `examples` lists the DNA-Lang examples the service ships (name and source); it runs nothing.
    const result = await requestWorkbench(command as Exclude<Command, "help" | "claims">)
    return Response.json({ ok: true, command, result }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return clientError(error) }
}
