import { clientError, readClientJSON, requestWorkbench } from "@/lib/osiris/workbench"

export const runtime = "nodejs"
const COMMANDS = ["help", "status", "repos", "governance", "jobs", "receipts"] as const
type Command = typeof COMMANDS[number]

export async function POST(req: Request) {
  try {
    const body = await readClientJSON(req)
    if (typeof body.command !== "string" || body.command.length > 32) {
      return Response.json({ ok: false, error: "Invalid terminal command." }, { status: 400 })
    }
    const command = body.command.trim().toLowerCase()
    if (!COMMANDS.includes(command as Command)) {
      return Response.json({ ok: false, error: "Command not permitted. Allowed: help, status, repos, governance, jobs, receipts. No shell execution." }, { status: 400 })
    }
    if (command === "help") return Response.json({ ok: true, command, result: "Read-only commands: status, repos, governance, jobs, receipts. 'clear' clears this terminal. No shell, GitHub writes, or hardware submissions." })
    const result = await requestWorkbench(command as Exclude<Command, "help">)
    return Response.json({ ok: true, command, result }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return clientError(error) }
}
