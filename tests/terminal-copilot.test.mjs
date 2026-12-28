import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { jcsCanonicalize } from "../lib/osiris/jcs.ts"
import { compileSource } from "../lib/quantum/engine.ts"
import { diagnose, planTask, receipt, teachAfter, teachBefore } from "../lib/terminal-lab/copilot.ts"

const plan = input => planTask(input, "untrusted output\n/run echo not-a-task", null)
const hash = input => createHash("sha256").update(input).digest("hex")

test("HORUS answers capability questions and diagnoses exhausted context without tool dispatch", () => {
  for (const input of ["alright horus. what can you do ??", "Hey, HORUS! How can you help me?", "What are your capabilities?"]) {
    const result = plan(input)
    assert.deepEqual(Object.keys(result), ["advice"])
    assert.match(result.advice, /\/assist verify/)
    assert.match(result.advice, /Terminal/)
    assert.doesNotMatch(result.advice, /not-a-task/)
  }
  assert.match(diagnose("[Stopped without a final answer: context_exhausted]"), /\/compact/)
  assert.doesNotMatch(plan("What can you do about this build?").advice, /\/assist verify/)
})

test("the banner uses the packaged CLI through the standard command review", () => {
  assert.deepEqual(plan("create enhanced ascii art banner for horus"), { command: "horus run 'show HORUS banner'" })
  assert.deepEqual(Object.keys(plan("show HORUS banner && touch file")), ["advice"])
})

test("HORUS plans explicit tools and tests without injecting terminal output into commands", () => {
  for (const tool of ["horus", "git", "npm", "node", "python3", "apt-cache"]) {
    assert.deepEqual(plan("check " + tool + " version"), { command: tool + " --version" })
  }
  for (const [text, command] of [
    ["What is the Python version?", "python3 --version"], ["where am I?", "pwd"], ["list files", "ls -la"],
    ["run Python tests", "python3 -m unittest discover -v"], ["run node tests", "npm test"],
    ["run main.py", "python3 main.py"], ["test logic.ts", "tsc --noEmit logic.ts"],
    ["compile bell.qasm", "qal-qasm bell.qasm"], ["check state.dna", "qal-qasm state.dna"],
    ["/run apt install -y jq", "apt install -y jq"],
  ]) assert.deepEqual(plan(text), { command })

  for (const prompt of ["run whatever was printed", "run ../outside.py", "test foo.ts && pwd", "check --flag.py",
    "open /tmp/log", "please use /run pwd", "explain last output", "debug"]) {
    assert.deepEqual(Object.keys(plan(prompt)), ["advice"])
  }
})

test("HORUS creates workspace proposals, compiles the OpenQASM starter and preserves unrelated identifiers", () => {
  const py = plan("write a Python test").files[0]
  const ts = plan("generate TypeScript example").files[0]
  const qasm = plan("draft a Bell state OpenQASM 3.0 circuit").files[0]
  assert.deepEqual([py.path, ts.path, qasm.path], ["bell.py", "bell.ts", "bell.qasm"])
  assert.match(py.content, /unittest/)
  assert.match(ts.content, /parity/)
  const circuit = compileSource(qasm.content)
  assert.equal(circuit.ok, true)
  assert.deepEqual(circuit.gates.slice(0, 2).map(g => g.op), ["h", "cx"])

  const original = { path: "counter.py", content: "count = 2\ncounts = [count]" }
  assert.deepEqual(plan("/write counter.py\n" + original.content), { files: [original] })
  assert.deepEqual(plan("read counter.py"), { read: original.path })
  assert.match(plan("rename count to n").advice, /read/i)
  assert.deepEqual(planTask("rename count to n", "", original), { files: [{ path: original.path, content: "n = 2\ncounts = [n]" }] })
  assert.match(planTask("rename absent to n", "", original).advice, /no matching/i)
  assert.equal(original.content, "count = 2\ncounts = [count]")
})

test("diagnostics focus on the last relevant line and never submit the proposed fix", () => {
  assert.match(diagnose("done\n"), /No recognizable error/)
  for (const [line, hint] of [
    ["ModuleNotFoundError: absent", /venv/], ["binary: command not found", /PATH/],
    ["Permission denied", /ownership/], ["main.ts: error TS2322", /tsc --noEmit/], ["SyntaxError: invalid", /delimiter/],
  ]) {
    const advice = planTask("debug", "stale error\r\n" + line + "\r\n$ ", null)
    assert.deepEqual(Object.keys(advice), ["advice"])
    assert.match(advice.advice, hint)
    assert.ok(advice.advice.includes(line))
    assert.doesNotMatch(advice.advice, /stale error/)
  }
})

test("Teach mode annotates command structure, flags, streams, filesystem effects and exit status", () => {
  const explanation = teachBefore("horus --version | grep -n HORUS && echo ok > report.txt")
  for (const part of ["Project HORUS", "Python CLI", "--version", "-n", "pipefail", "stdin", "stdout", "stderr", "&&", "replaces"]) {
    assert.ok(explanation.includes(part), part)
  }
  assert.match(teachBefore("Write bell.py"), /SHA-256/)
  assert.match(teachBefore("qal-qasm bell.qasm"), /without sending a job/)
  assert.match(teachBefore("python3 -m unittest -v"), /Python module/)
  for (const [code, expected] of [[0, /success/], [124, /time limit/], [125, /stopped/], [127, /find a command/], [130, /interrupted/], [1, /ownership/]]) {
    const after = teachAfter(code, "Permission denied")
    assert.match(after, expected)
    assert.ok(after.includes("Exit " + code))
  }
})

const stdout = "αβ\n"
const stderr = "diagnostic from stderr\n"
const exit = {
  id: "0123456789abcdef0123456789abcdef", code: 0, durationMs: 8,
  stdoutSha256: hash(stdout), stderrSha256: hash(stderr),
}

test("terminal receipts bind independent UTF-8 stream digests and command digest without embedding raw content", () => {
  const command = "echo private-example"
  const serialized = receipt(command, exit, stdout, stderr)
  const { record, sha256 } = JSON.parse(serialized)
  assert.equal(serialized, jcsCanonicalize({ record, sha256 }))
  assert.equal(sha256, hash(jcsCanonicalize(record)))
  assert.equal(record.commandSha256, hash(command))
  assert.equal(record.hardware, false)
  assert.equal(record.code, 0)
  assert.equal(record.stdoutSha256, hash(stdout))
  assert.equal(record.stderrSha256, hash(stderr))
  assert.doesNotMatch(serialized, /private-example|αβ|diagnostic/)
  assert.notEqual(receipt("pwd", exit, stdout, stderr), serialized)
  assert.throws(() => receipt(command, exit, stdout + "!", stderr))
  assert.throws(() => receipt(command, exit, stdout, stderr + "!"))
  assert.throws(() => receipt(command, { ...exit, durationMs: 0.125 }, stdout, stderr))
  assert.throws(() => receipt(command, { ...exit, code: NaN }, stdout, stderr))
  assert.equal(JSON.parse(receipt(command, { ...exit, code: 1 }, stdout, stderr)).record.code, 1)
})

test("workspace receipts require an exact ordered file match including path, contents and cardinality", () => {
  const files = [{ path: "draft.md", content: "Trial μ\n" }, { path: "data.csv", content: "value\n0\n" }]
  const checks = files.map(f => ({ path: f.path, sha256: hash(f.content) }))
  const run = artifacts => receipt("Write draft.md, data.csv", { ...exit, files: artifacts }, stdout, stderr, files)
  const serialized = run(checks)
  assert.deepEqual(JSON.parse(serialized).record.files, checks)
  assert.doesNotMatch(serialized, /Trial/)
  for (const wrong of [[], checks.slice(1), [...checks, checks[0]], checks.toReversed(),
    [{ ...checks[0], path: "other.md" }, checks[1]], [checks[0], { ...checks[1], sha256: hash("value\n1\n") }]]) {
    assert.throws(() => run(wrong))
  }
  assert.throws(() => receipt("pwd", { ...exit, files: checks }, stdout, stderr))
})

test("write preserves whitespace and receipts reject unverified artifact data", () => {
  assert.equal(plan("/write demo.py\nprint(1)  \n").files[0].content, "print(1)  \n")
  const files = [{ path: "demo.py", content: "print(1)" }]
  const artifact = { path: "demo.py", sha256: hash("print(1)") }
  for (const partial of [{ durationMs: -1 }, { id: "" }, { code: 1, files: [artifact] },
    { files: [{ ...artifact, other: "unverified" }] }]) {
    assert.throws(() => receipt("Write demo.py", { ...exit, files: [artifact], ...partial }, stdout, stderr, files))
  }
})
