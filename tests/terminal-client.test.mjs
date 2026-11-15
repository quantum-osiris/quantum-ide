// Tests for the governed terminal client every terminal shares (lib/osiris/terminal-client.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  EXECUTE_ROUTE,
  findExample,
  formatExamples,
  formatResult,
  GOVERNED_COMMANDS,
  governedOutput,
  isTerminalVerb,
  parseExamples,
  runGovernedCommand,
  runSource,
  summariseRun,
  TERMINAL_ROUTE,
  TERMINAL_VERBS,
  UNREACHABLE,
} from "../lib/osiris/terminal-client.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

const BELL = "organism Bell {\n  gene g() on a, b { helix a; bond a, b; }\n}"
const EXAMPLES = { examples: [{ name: "bell.dna", source: BELL }, { name: "ghz.dna", source: "organism GHZ {\n}" }] }

/** A slice-run result with the fields the IDE API contract defines (osiris-slice-result/v1). */
const RUN = {
  api_version: "1.0.0",
  schema: "osiris-slice-result/v1",
  run_id: "slice-0123456789ab",
  status: "COMPLETED",
  evidence_class: "SIMULATED",
  hardware: false,
  stages: [{ name: "compile", status: "OK" }, { name: "simulate", status: "OK" }, { name: "verify", status: "OK" }],
  compile: {},
  simulation: { backend: "qiskit_aer.AerSimulator (noiseless, optimization_level=0)", label: "SIMULATED", shots: 2000, seed: 1234, counts: { "11": 999, "00": 1001 } },
  claim: { category: "SIMULATOR_VALIDATED", statement: "Noiseless sampling is consistent.", not_claimed: "Nothing about quantum hardware." },
  receipt: { path: "x.jsonl", hash: "ab".repeat(32), prev: "cd".repeat(32), kind: "slice.evidence", chain_valid: true },
}

/** A fetch stand-in that records every call and answers from a table keyed by route and command. */
function fakeFetch(answers) {
  const calls = []
  const impl = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, init, body })
    const key = url === TERMINAL_ROUTE ? `terminal:${body.command}` : "execute"
    const answer = answers[key]
    if (answer === undefined) return { ok: false, status: 400, json: async () => ({ ok: false, error: "Command not permitted." }) }
    if (answer instanceof Error) throw answer
    return { ok: answer.status === 200, status: answer.status, json: async () => answer.body }
  }
  return { impl, calls }
}
const ok = (result) => ({ status: 200, body: { ok: true, result } })

test("a command is posted as JSON to the terminal route and its result returned", async () => {
  const { impl, calls } = fakeFetch({ "terminal:status": ok({ api_version: "1.0.0" }) })
  const reply = await runGovernedCommand("status", impl)
  assert.deepEqual(reply, { ok: true, result: { api_version: "1.0.0" } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, TERMINAL_ROUTE)
  assert.deepEqual(calls[0].body, { command: "status" })
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.headers["Content-Type"], "application/json")
  assert.equal(calls[0].init.cache, "no-store")
})

test("a refusal, a broken answer and an unreachable server are failures, never results", async () => {
  const refused = fakeFetch({})
  assert.deepEqual(await runGovernedCommand("rm -rf /", refused.impl), { ok: false, error: "Command not permitted." })

  const notJson = { impl: async () => ({ ok: false, status: 502, json: async () => { throw new Error("not json") } }) }
  assert.deepEqual(await runGovernedCommand("status", notJson.impl), { ok: false, error: "Request failed (502)" })

  const down = fakeFetch({ "terminal:status": new Error("ECONNREFUSED") })
  assert.deepEqual(await runGovernedCommand("status", down.impl), { ok: false, error: UNREACHABLE })

  // HTTP 200 is not enough: the body must say ok: true.
  for (const body of [{ result: "x" }, { ok: "true", result: "x" }, null, "ok", []]) {
    const odd = { impl: async () => ({ ok: true, status: 200, json: async () => body }) }
    assert.equal((await runGovernedCommand("status", odd.impl)).ok, false, JSON.stringify(body))
  }
  // A body that says ok: true on a failed HTTP status is a failure too.
  const mixed = { impl: async () => ({ ok: false, status: 503, json: async () => ({ ok: true, result: "x" }) }) }
  assert.deepEqual(await runGovernedCommand("status", mixed.impl), { ok: false, error: "Request failed (503)" })
})

test("a source is posted to the execute route", async () => {
  const { impl, calls } = fakeFetch({ execute: ok(RUN) })
  const reply = await runSource(BELL, impl)
  assert.equal(reply.ok, true)
  assert.equal(calls[0].url, EXECUTE_ROUTE)
  assert.deepEqual(calls[0].body, { source: BELL })
})

test("formatResult shows text as it is and anything else as JSON", () => {
  assert.equal(formatResult("plain"), "plain")
  assert.equal(formatResult(null), "No result returned.")
  assert.equal(formatResult(undefined), "No result returned.")
  assert.equal(formatResult({ a: 1 }), '{\n  "a": 1\n}')
})

test("examples are accepted only in the contract's shape", () => {
  assert.deepEqual(parseExamples(EXAMPLES), EXAMPLES.examples)
  assert.deepEqual(parseExamples({ examples: [] }), [])
  for (const bad of [null, "x", {}, { examples: "bell" }, { examples: [{ name: "a" }] }, { examples: [{ name: 1, source: "" }] }, { examples: [null] }]) {
    assert.equal(parseExamples(bad), null, JSON.stringify(bad))
  }
  assert.deepEqual(formatExamples(EXAMPLES.examples), ["bell.dna (3 lines)", "ghz.dna (2 lines)"])
  assert.deepEqual(formatExamples([]), ["The service ships no examples."])
})

test("an example is found by its file name or its stem, in any case", () => {
  const list = EXAMPLES.examples
  assert.equal(findExample(list, "bell.dna").name, "bell.dna")
  assert.equal(findExample(list, "bell").name, "bell.dna")
  assert.equal(findExample(list, " GHZ.DNA ").name, "ghz.dna")
  assert.equal(findExample(list, "grover"), undefined)
  assert.equal(findExample(list, ""), undefined)
  assert.equal(findExample(list, ".dna"), undefined)
})

test("a run is summarised from what the service returned", () => {
  assert.deepEqual(summariseRun(RUN), [
    "Run slice-0123456789ab: COMPLETED",
    "Evidence class: SIMULATED | hardware: no",
    "Simulator: qiskit_aer.AerSimulator (noiseless, optimization_level=0), 2000 shots, seed 1234",
    "  00: 1001 (50.0%)",
    "  11: 999 (50.0%)",
    "Claim: SIMULATOR_VALIDATED",
    "  Noiseless sampling is consistent.",
    "Not claimed: Nothing about quantum hardware.",
    "Receipt: slice.evidence abababababababab... | chain valid",
  ])
})

test("a result that is not a simulation in the contract's shape is not summarised", () => {
  for (const [label, change] of [
    ["another schema", { schema: "osiris-slice-result/v2" }],
    ["no run id", { run_id: undefined }],
    ["no status", { status: 7 }],
    ["claims hardware", { hardware: true }],
    ["claims to be measured", { evidence_class: "MEASURED" }],
  ]) {
    assert.equal(summariseRun({ ...RUN, ...change }), null, label)
  }
  for (const bad of [null, undefined, "COMPLETED", [], 3]) assert.equal(summariseRun(bad), null)
})

test("a failed stage, an invalid chain and a missing receipt are all stated", () => {
  const rejected = summariseRun({ ...RUN, status: "REJECTED", stages: [{ name: "compile", status: "OK" }, { name: "admission", status: "FAILED" }], simulation: undefined, receipt: undefined })
  assert.deepEqual(rejected.slice(0, 3), ["Run slice-0123456789ab: REJECTED", "Evidence class: SIMULATED | hardware: no", "Stage admission: FAILED"])
  assert.equal(rejected.at(-1), "Receipt: none returned")

  const broken = summariseRun({ ...RUN, receipt: { ...RUN.receipt, chain_valid: false } })
  assert.match(broken.at(-1), /chain NOT VALID$/)
  // Anything but an explicit true is not a valid chain.
  assert.match(summariseRun({ ...RUN, receipt: { ...RUN.receipt, chain_valid: "true" } }).at(-1), /chain NOT VALID$/)
})

test("only the eight most frequent outcomes are listed", () => {
  const counts = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i.toString(2).padStart(4, "0"), 100 - i]))
  const lines = summariseRun({ ...RUN, simulation: { label: "SIMULATED", shots: 1134, seed: 1, counts } })
  // Without a backend name the line still says what ran.
  assert.ok(lines.includes("Simulator: simulator, 1134 shots, seed 1"))
  const outcomes = lines.filter((line) => /^ {2}[01]{4}: /.test(line))
  assert.equal(outcomes.length, 8)
  assert.equal(outcomes[0], "  0000: 100 (8.8%)")
  assert.ok(lines.includes("  ... 4 more outcomes"))
})

test("ls, cat and express work on the examples the service ships", async () => {
  const table = { "terminal:examples": ok(EXAMPLES), execute: ok(RUN) }

  assert.deepEqual(await governedOutput("ls", [], fakeFetch(table).impl), ["bell.dna", "ghz.dna"])
  assert.deepEqual(await governedOutput("cat", ["bell"], fakeFetch(table).impl), BELL.split("\n"))
  assert.deepEqual(await governedOutput("cat", [], fakeFetch(table).impl), ["[ERROR] Usage: cat <filename>"])
  assert.deepEqual(await governedOutput("cat", ["grover.dna"], fakeFetch(table).impl), ["[ERROR] No such example: grover.dna. 'ls' lists them."])

  const { impl, calls } = fakeFetch(table)
  const lines = await governedOutput("express", ["bell.dna"], impl)
  // The example's own source is what is sent to the simulator.
  assert.deepEqual(calls.map((c) => c.url), [TERMINAL_ROUTE, EXECUTE_ROUTE])
  assert.deepEqual(calls[1].body, { source: BELL })
  assert.equal(lines[0], "Expressing organism: bell.dna (simulator, through the governed OSIRIS service)")
  assert.deepEqual(lines.slice(1, -1), summariseRun(RUN))
  assert.equal(lines.at(-1), "[SUCCESS] Simulation completed. Nothing ran on hardware.")
})

test("express never reports success it did not receive", async () => {
  const refused = await governedOutput("express", ["bell"], fakeFetch({ "terminal:examples": ok(EXAMPLES), execute: { status: 503, body: { ok: false, error: "OSIRIS backend is disconnected." } } }).impl)
  assert.deepEqual(refused, ["[ERROR] NOT EXECUTED: OSIRIS backend is disconnected."])

  const rejected = await governedOutput("express", ["bell"], fakeFetch({ "terminal:examples": ok(EXAMPLES), execute: ok({ ...RUN, status: "REJECTED" }) }).impl)
  assert.equal(rejected.at(-1), "[ERROR] The run did not complete.")
  assert.ok(!rejected.some((line) => line.startsWith("[SUCCESS]")))

  const odd = await governedOutput("express", ["bell"], fakeFetch({ "terminal:examples": ok(EXAMPLES), execute: ok({ status: "COMPLETED", counts: { "00": 1 } }) }).impl)
  assert.deepEqual(odd, ["[ERROR] The service returned a result this terminal cannot describe; nothing is shown."])

  // Without the examples there is nothing to run, and nothing is sent to the simulator.
  const noList = fakeFetch({ execute: ok(RUN) })
  assert.deepEqual(await governedOutput("express", ["bell"], noList.impl), ["[ERROR] Command not permitted."])
  assert.ok(!noList.calls.some((c) => c.url === EXECUTE_ROUTE))

  const badList = await governedOutput("ls", [], fakeFetch({ "terminal:examples": ok({ examples: "none" }) }).impl)
  assert.deepEqual(badList, ["[ERROR] The examples route returned an unexpected shape; nothing is shown."])
})

test("osiris <command> and status go to the read-only route, which decides", async () => {
  const table = { "terminal:help": ok("Read-only commands: status"), "terminal:status": ok({ service: "osiris-ide-api" }), "terminal:examples": ok(EXAMPLES) }
  assert.deepEqual(await governedOutput("osiris", [], fakeFetch(table).impl), ["Read-only commands: status"])
  assert.deepEqual(await governedOutput("osiris", ["STATUS"], fakeFetch(table).impl), ["{", '  "service": "osiris-ide-api"', "}"])
  assert.deepEqual(await governedOutput("status", [], fakeFetch(table).impl), ["{", '  "service": "osiris-ide-api"', "}"])
  assert.deepEqual(await governedOutput("osiris", ["examples"], fakeFetch(table).impl), ["bell.dna (3 lines)", "ghz.dna (2 lines)"])

  // Whatever is typed after `osiris` is sent as the command; the route refuses what it does not allow.
  const { impl, calls } = fakeFetch(table)
  assert.deepEqual(await governedOutput("osiris", ["push"], impl), ["[ERROR] Command not permitted."])
  assert.deepEqual(calls[0].body, { command: "push" })
})

test("the verbs are the documented five", () => {
  assert.deepEqual([...TERMINAL_VERBS], ["osiris", "status", "ls", "cat", "express"])
  assert.equal(isTerminalVerb("express"), true)
  assert.equal(isTerminalVerb("habitat"), false)
  assert.equal(isTerminalVerb("constructor"), false)
})

test("the route accepts exactly the commands the client names, and the adapter maps `examples`", () => {
  const route = read("app/api/osiris/workbench/terminal/route.ts")
  const declared = JSON.parse(`[${route.match(/const COMMANDS = \[([^\]]+)\] as const/)[1]}]`)
  assert.deepEqual(declared, [...GOVERNED_COMMANDS])
  const adapter = read("lib/osiris/workbench.ts")
  assert.match(adapter, /examples: "\/api\/v1\/examples"/)
  assert.match(adapter, /examples: "OSIRIS_EXAMPLES_PATH"/)
})

test("every terminal in the application uses this client", () => {
  for (const file of ["components/osiris-terminal.tsx", "components/dna-cli-terminal.tsx", "app/ide-platform/terminal/page.tsx"]) {
    assert.match(read(file), /from "@\/lib\/osiris\/terminal-client"/, file)
  }
  // The notebook terminal no longer builds its own request.
  assert.doesNotMatch(read("components/osiris-terminal.tsx"), /fetch\(/)
})

test("the IDE terminal no longer prints a hardware submission, and marks its sample output", () => {
  const page = read("app/ide-platform/terminal/page.tsx")
  assert.doesNotMatch(page, /Submitting to ibm_brisbane/)
  assert.doesNotMatch(page, /Outcome '00': 4089/)
  assert.doesNotMatch(page, /Connected Habitat/)
  assert.match(page, /const DEMO_NOTE = "\[DEMO\] Sample output\. Nothing was run, created or connected\."/)
  assert.match(page, /isTerminalVerb\(command\)/)
  // The commands that still print sample text are the four that have no backend.
  const table = page.slice(page.indexOf("const commands"), page.indexOf("const DEMO_NOTE"))
  assert.deepEqual([...table.matchAll(/^ {2}(\w+): \(/gm)].map((m) => m[1]), ["help", "phi", "habitat", "evolve", "organism"])
})
