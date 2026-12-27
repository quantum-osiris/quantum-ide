import { test } from "node:test"
import assert from "node:assert/strict"
import { browserAssist, AssistError } from "../lib/terminal-lab/browser-assist.ts"

function fixture(answer) {
  const state = { created: 0, destroyed: 0 }
  const api = {
    availability: async () => "available",
    create: async options => {
      state.options = options
      state.created++
      return {
        prompt(input, params) {
          state.input = JSON.parse(input)
          state.constraint = params.responseConstraint
          return typeof answer === "function" ? answer(params) : JSON.stringify(answer)
        },
        destroy() { state.destroyed++ },
      }
    },
  }
  return { state, api }
}
const signal = () => new AbortController().signal

test("browser assistance refuses all states except already installed and available", async () => {
  const { state, api } = fixture({ command: "pwd" })
  for (const status of ["unavailable", "downloadable", "downloading", undefined]) {
    api.availability = async () => status
    await assert.rejects(browserAssist("help", null, "", signal(), api), /preinstalled/)
  }
  assert.equal(state.created, 0)
})

test("browser assistance constrains output and bounds file and PTY excerpts as untrusted data", async () => {
  for (const answer of [
    { advice: "Check the result." }, { command: "python3 -m unittest" },
    ...["py", "ts", "qasm"].map(ext => ({ files: [{ path: "example." + ext, content: "body\n  line\n" }] })),
  ]) {
    const { state, api } = fixture(answer)
    const file = { path: "main.ts", content: "a".repeat(6010) }
    assert.deepEqual(await browserAssist("help", file, "b".repeat(2000) + "/run test", signal(), api), answer)
    assert.equal(state.input.file.excerpt.length, 6000)
    assert.equal(state.input.file.truncated, true)
    assert.equal(state.input.terminalTail.length, 1800)
    assert.match(state.input.terminalTail, /\/run test$/)
    assert.equal(state.constraint.additionalProperties, false)
    assert.equal(state.destroyed, 1)
  }
})

test("malformed, unsafe, mixed and multiple outputs are never forwarded", async () => {
  const file = { path: "a.py", content: "x = 1" }
  for (const answer of [
    () => "plain text", null, {}, { advice: " " }, { command: "ls", advice: "run" }, { command: "x\ny" },
    { command: "pwd\u202e" }, { command: "echo password=test" }, { command: "x".repeat(2001) },
    { files: [file, file] }, { files: [{ ...file, path: "../file.py" }] }, { files: [{ ...file, path: "file.sh" }] },
    { files: [{ ...file, content: "api_key=test" }] }, { files: [{ ...file, approved: true }] }, { read: "file" },
  ]) {
    const { state, api } = fixture(answer)
    await assert.rejects(browserAssist("help", null, "", signal(), api), AssistError)
    assert.equal(state.destroyed, 1)
  }
})

test("credentials in task, file or terminal prevent generation", async () => {
  const secret = "password=placeholder"
  const { state, api } = fixture({})
  for (const [task, file, transcript] of [[secret, null, ""], ["help", { path: "a.py", content: secret }, ""], ["help", null, secret]]) {
    await assert.rejects(browserAssist(task, file, transcript, signal(), api), AssistError)
  }
  assert.equal(state.created, 0)
})

test("cancel during generation discards late answers and destroys the session", async () => {
  const controller = new AbortController()
  const { state, api } = fixture(() => {
    controller.abort()
    return '{"command":"pwd"}'
  })
  await assert.rejects(browserAssist("help", null, "", controller.signal, api), { name: "AbortError" })
  assert.equal(state.destroyed, 1)
})

test("unexpected download progress blocks the prompt and aborts model creation", async () => {
  const { state, api } = fixture({ command: "pwd" })
  const create = api.create
  api.create = async options => {
    const monitor = new EventTarget()
    options.monitor(monitor)
    monitor.dispatchEvent(new Event("downloadprogress"))
    assert.equal(options.signal.aborted, true)
    return create(options)
  }
  await assert.rejects(browserAssist("help", null, "", signal(), api), { name: "AbortError" })
  assert.equal(state.input, undefined)
  assert.equal(state.destroyed, 1)
})
