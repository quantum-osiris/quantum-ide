/**
 * Browser-side client for the governed OSIRIS routes that every terminal in the application
 * shares: /api/osiris/workbench/terminal (read-only commands) and /api/osiris/workbench/execute
 * (a DNA-Lang source to the simulator).
 *
 * The routes decide what is permitted. This file sends the request and turns the answer into
 * text. An answer that does not have the shape the IDE API contract gives it is reported as
 * such and is never shown as a result.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export const TERMINAL_ROUTE = "/api/osiris/workbench/terminal"
export const EXECUTE_ROUTE = "/api/osiris/workbench/execute"

/** The commands the terminal route accepts. It refuses everything else. */
export const GOVERNED_COMMANDS = ["help", "status", "repos", "governance", "jobs", "receipts", "claims", "examples"] as const
export type GovernedCommand = (typeof GOVERNED_COMMANDS)[number]

export type Reply = { ok: true; result: unknown } | { ok: false; error: string }

interface HttpAnswer {
  ok: boolean
  status: number
  json(): Promise<unknown>
}
export type FetchLike = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string; cache: "no-store" },
) => Promise<HttpAnswer>

export const UNREACHABLE = "Cannot reach the local Next.js server."

async function post(route: string, body: Record<string, unknown>, fetchImpl: FetchLike): Promise<Reply> {
  let answer: HttpAnswer
  try {
    answer = await fetchImpl(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    })
  } catch {
    return { ok: false, error: UNREACHABLE }
  }
  let data: unknown
  try {
    data = await answer.json()
  } catch {
    return { ok: false, error: `Request failed (${answer.status})` }
  }
  const reply = data as { ok?: unknown; result?: unknown; error?: unknown } | null
  if (answer.ok && reply !== null && typeof reply === "object" && reply.ok === true) return { ok: true, result: reply.result }
  const error =
    reply !== null && typeof reply === "object" && typeof reply.error === "string" && reply.error
      ? reply.error
      : `Request failed (${answer.status})`
  return { ok: false, error }
}

/** Send one command to the read-only terminal route. */
export function runGovernedCommand(command: string, fetchImpl: FetchLike = fetch): Promise<Reply> {
  return post(TERMINAL_ROUTE, { command }, fetchImpl)
}

/** Send a DNA-Lang source to the simulator through the governed execute route. */
export function runSource(source: string, fetchImpl: FetchLike = fetch): Promise<Reply> {
  return post(EXECUTE_ROUTE, { source }, fetchImpl)
}

/** A result as terminal text: a string as it is, anything else as indented JSON. */
export function formatResult(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined || value === null) return "No result returned."
  return JSON.stringify(value, null, 2)
}

export interface Example {
  name: string
  source: string
}

/** The `examples` result (GET /api/v1/examples: `{examples: [{name, source}]}`), or null for any other shape. */
export function parseExamples(result: unknown): Example[] | null {
  const list = (result as { examples?: unknown } | null)?.examples
  if (!Array.isArray(list)) return null
  const examples: Example[] = []
  for (const item of list as unknown[]) {
    const example = item as { name?: unknown; source?: unknown } | null
    if (example === null || typeof example !== "object" || typeof example.name !== "string" || typeof example.source !== "string") return null
    examples.push({ name: example.name, source: example.source })
  }
  return examples
}

const stem = (name: string): string => name.trim().toLowerCase().replace(/\.dna$/, "")

/** Find an example by the name a person would type: "bell.dna" or "bell". */
export function findExample(examples: Example[], wanted: string): Example | undefined {
  const name = stem(wanted)
  if (!name) return undefined
  return examples.find((example) => stem(example.name) === name)
}

const MAX_OUTCOMES = 8

/**
 * A slice-run result (osiris-slice-result/v1) as terminal lines.
 *
 * Returns null when the result does not carry what the contract requires, so a caller never
 * prints a success it did not receive. The contract fixes `evidence_class` to SIMULATED and
 * `hardware` to false; a result that says otherwise is not one this interface can describe.
 */
export function summariseRun(result: unknown): string[] | null {
  const run = result as Record<string, unknown> | null
  if (run === null || typeof run !== "object" || run.schema !== "osiris-slice-result/v1") return null
  if (typeof run.run_id !== "string" || typeof run.status !== "string") return null
  if (run.evidence_class !== "SIMULATED" || run.hardware !== false) return null

  const lines = [`Run ${run.run_id}: ${run.status}`, "Evidence class: SIMULATED | hardware: no"]

  if (Array.isArray(run.stages)) {
    for (const item of run.stages as unknown[]) {
      const stage = item as { name?: unknown; status?: unknown } | null
      if (stage !== null && typeof stage === "object" && typeof stage.name === "string" && stage.status !== "OK") {
        lines.push(`Stage ${stage.name}: ${typeof stage.status === "string" ? stage.status : "unknown"}`)
      }
    }
  }

  const simulation = run.simulation as { counts?: unknown; shots?: unknown; seed?: unknown; backend?: unknown } | undefined
  if (simulation !== undefined && simulation !== null && typeof simulation === "object" && simulation.counts !== null && typeof simulation.counts === "object") {
    const counts = Object.entries(simulation.counts as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === "number")
    const total = counts.reduce((sum, [, n]) => sum + n, 0)
    // `backend` names the simulator; `label` repeats the evidence class, which is already printed.
    const backend = typeof simulation.backend === "string" && simulation.backend ? simulation.backend : "simulator"
    const shots = typeof simulation.shots === "number" ? simulation.shots : total
    const seed = typeof simulation.seed === "number" ? `, seed ${simulation.seed}` : ""
    lines.push(`Simulator: ${backend}, ${shots} shots${seed}`)
    counts.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    for (const [outcome, n] of counts.slice(0, MAX_OUTCOMES)) {
      lines.push(`  ${outcome}: ${n}${total > 0 ? ` (${((100 * n) / total).toFixed(1)}%)` : ""}`)
    }
    if (counts.length > MAX_OUTCOMES) lines.push(`  ... ${counts.length - MAX_OUTCOMES} more outcomes`)
  }

  const claim = run.claim as { category?: unknown; statement?: unknown; not_claimed?: unknown } | undefined
  if (claim !== undefined && claim !== null && typeof claim === "object" && typeof claim.category === "string") {
    lines.push(`Claim: ${claim.category}`)
    if (typeof claim.statement === "string") lines.push(`  ${claim.statement}`)
    if (typeof claim.not_claimed === "string") lines.push(`Not claimed: ${claim.not_claimed}`)
  }

  const receipt = run.receipt as { kind?: unknown; hash?: unknown; chain_valid?: unknown } | undefined
  if (receipt !== undefined && receipt !== null && typeof receipt === "object" && typeof receipt.hash === "string" && typeof receipt.kind === "string") {
    lines.push(`Receipt: ${receipt.kind} ${receipt.hash.slice(0, 16)}... | chain ${receipt.chain_valid === true ? "valid" : "NOT VALID"}`)
  } else {
    lines.push("Receipt: none returned")
  }
  return lines
}

/** The examples as terminal lines, for instance "bell.dna (12 lines)". */
export function formatExamples(examples: Example[]): string[] {
  if (examples.length === 0) return ["The service ships no examples."]
  return examples.map((example) => `${example.name} (${example.source.split("\n").length} lines)`)
}

/** The verbs a line-based terminal hands to `governedOutput`. */
export const TERMINAL_VERBS = ["osiris", "status", "ls", "cat", "express"] as const
export type TerminalVerb = (typeof TERMINAL_VERBS)[number]

export function isTerminalVerb(word: string): word is TerminalVerb {
  return (TERMINAL_VERBS as readonly string[]).includes(word)
}

const failure = (message: string): string[] => [`[ERROR] ${message}`]
const EXAMPLES_SHAPE = "The examples route returned an unexpected shape; nothing is shown."

/**
 * What a line-based terminal prints for a governed command. Lines beginning with [ERROR] or
 * [SUCCESS] follow the convention of the IDE terminal, which colours them.
 *
 *   osiris <command>   one of GOVERNED_COMMANDS, sent to the read-only terminal route
 *   status             the service's own status
 *   ls                 the DNA-Lang examples the service ships
 *   cat <name>         the source of one example
 *   express <name>     one example run on the simulator, through the governed execute route
 *
 * Nothing is printed that the service did not return.
 */
export async function governedOutput(verb: TerminalVerb, args: string[], fetchImpl: FetchLike = fetch): Promise<string[]> {
  if (verb === "osiris" || verb === "status") {
    const command = verb === "status" ? "status" : (args[0] ?? "help").toLowerCase()
    const reply = await runGovernedCommand(command, fetchImpl)
    if (!reply.ok) return failure(reply.error)
    if (command === "examples") {
      const examples = parseExamples(reply.result)
      return examples === null ? failure(EXAMPLES_SHAPE) : formatExamples(examples)
    }
    return formatResult(reply.result).split("\n")
  }

  const listing = await runGovernedCommand("examples", fetchImpl)
  if (!listing.ok) return failure(listing.error)
  const examples = parseExamples(listing.result)
  if (examples === null) return failure(EXAMPLES_SHAPE)
  if (verb === "ls") return examples.length > 0 ? examples.map((example) => example.name) : ["The service ships no examples."]

  const wanted = args[0]
  if (!wanted) return failure(`Usage: ${verb} <filename>`)
  const example = findExample(examples, wanted)
  if (example === undefined) return failure(`No such example: ${wanted}. 'ls' lists them.`)
  if (verb === "cat") return example.source.split("\n")

  const reply = await runSource(example.source, fetchImpl)
  if (!reply.ok) return failure(`NOT EXECUTED: ${reply.error}`)
  const summary = summariseRun(reply.result)
  if (summary === null) return failure("The service returned a result this terminal cannot describe; nothing is shown.")
  const completed = (reply.result as { status?: unknown }).status === "COMPLETED"
  return [
    `Expressing organism: ${example.name} (simulator, through the governed OSIRIS service)`,
    ...summary,
    completed ? "[SUCCESS] Simulation completed. Nothing ran on hardware." : "[ERROR] The run did not complete.",
  ]
}
