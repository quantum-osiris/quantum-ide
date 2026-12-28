import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { expect, test, type Page, type Route } from "@playwright/test"

type Artifact = { path: string; content: string }
type Event = { type: string; id?: string; command?: string; files?: Artifact[]; data?: string; path?: string; ticket?: string }
const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const assistPath = "/api/horus/terminal/assist"
const free = { model: "qwen/qwen3-0.6b-q4_k_m", intent: "general", costUsd: 0 }
const ticket = "a".repeat(64)
const url = "wss://sb-fixture.vercel.run/terminal"

test.use({ serviceWorkers: "block" })

test.beforeEach(async ({ page, baseURL }) => {
  const base = new URL(baseURL!)
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(base.hostname)
  await page.routeWebSocket(target => target.href !== url && target.host !== base.host, socket => socket.close())
  await page.route("**/*", route => {
    const { origin, pathname } = new URL(route.request().url())
    if (origin !== base.origin || pathname.startsWith("/api/")) return route.abort()
    return route.continue()
  })
})

// The browser uses the real xterm renderer and client. No live VM, model or network provider.
async function session(page: Page, corrupt = false) {
  let fromGuest!: (frame: object) => void
  const frames: Event[] = []
  const started: string[] = []
  const disk = new Map<string, string>()
  await page.route("**/api/horus/terminal", route => route.fulfill({ json: {
    url, ticket, session: "53d067a9-66ba-473d-9b89-aaeeaa4dd0c0", expiresAt: Date.now() + 900000,
  } }))
  await page.routeWebSocket(url, socket => {
    let pending: Event | null = null
    function send(frame: object) { socket.send(JSON.stringify(frame)) }
    fromGuest = send
    function run({ id, command, files }: Event) {
      started.push(command!)
      send({ type: "start", id, command })
      const stdout = command === "horus --version" ? "HORUS fixture 1.0\n"
        : command === "horus run 'show HORUS banner'" ? "    ____\n   ( @ )\n"
        : command === "python3 main.py" ? "42\n" : ""
      if (stdout) send({ type: "output", id, stream: "stdout", data: stdout })
      files?.forEach(file => disk.set(file.path, file.content))
      send({ type: "exit", id, code: 0, durationMs: 12, stdoutSha256: hash(corrupt ? "changed" : stdout), stderrSha256: hash(""),
        files: files?.map(file => ({ path: file.path, sha256: hash(file.content) })) })
    }
    socket.onMessage(data => {
      const frame: Event = JSON.parse(String(data))
      frames.push(frame)
      switch (frame.type) {
        case "auth":
          expect(frame.ticket).toBe(ticket)
          send({ type: "ready", cwd: "/workspace" })
          send({ type: "pty", data: "\x1b[32mfixture\x1b[0m$ " })
          break
        case "input":
          send({ type: "pty", data: frame.data })
          break
        case "propose": {
          const command = frame.command ?? "Write " + frame.files?.map(file => file.path).join(", ")
          const id = frames.length.toString(16).padStart(32, "0")
          if (command === "horus --version") run({ ...frame, id, command })
          else {
            pending = { ...frame, id, command }
            send({ type: "proposal", id, command, files: frame.files })
          }
          break
        }
        case "approve":
        case "reject":
          expect(frame.id).toBe(pending?.id)
          if (frame.type === "approve") run(pending!)
          pending = null
          break
        case "read":
          send({ type: "file", path: frame.path, content: disk.get(frame.path!) })
          break
        case "close":
          send({ type: "closed" })
      }
    })
  })
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  await page.getByTestId("open-terminal-lab").click()
  const lab = page.getByTestId("terminal-lab")
  await expect(lab.getByText("Connected", { exact: true })).toBeVisible()
  const tab = (name: string) => lab.getByRole("tab", { name, exact: true })
  const button = (name: string) => lab.getByRole("button", { name, exact: true })
  return { frames, started, disk, lab, tab, button, fromGuest }
}

test("built-in help stays in Copilot and the CLI banner still requires review", async ({ page }) => {
  const { lab, tab, frames, started, button } = await session(page)
  await tab("HORUS Copilot").click()
  const input = lab.getByLabel("Ask HORUS Copilot")
  await input.fill("alright horus. what can you do ??")
  await button("Submit task").click()
  await expect(lab.getByTestId("terminal-task-history")).toContainText("Type horus in Terminal")
  expect(frames.filter(f => f.type === "propose")).toHaveLength(0)
  await input.fill("create enhanced ascii art banner for horus")
  await button("Submit task").click()
  await expect(button("Approve once")).toBeVisible()
  expect(frames.find(f => f.type === "propose")?.command).toBe("horus run 'show HORUS banner'")
  await button("Reject").click()
  await expect(lab.getByTestId("terminal-task-history")).toContainText("Rejected")
  expect(started).toHaveLength(0)

  await input.fill("show HORUS banner")
  await button("Submit task").click()
  await button("Approve once").click()
  const output = lab.locator('.tl-message[data-role="output"] pre')
  await expect(output).toHaveCSS("white-space", "pre")
  expect(await output.textContent()).toBe("stdout\n    ____\n   ( @ )\n")
  await expect(button("Download receipt")).toBeVisible()
  expect(started).toEqual(["horus run 'show HORUS banner'"])
})

test("split and focused tabs share one interactive PTY with resize, interrupt, live output and receipts", async ({ page }) => {
  const { frames, started, lab, tab, button } = await session(page)
  await expect(tab("Split")).toHaveAttribute("aria-selected", "true")
  await expect(lab.locator(".xterm-rows")).toContainText("fixture")
  const cols = () => frames.filter(e => e.type === "resize").length
  await expect.poll(cols).toBeGreaterThan(0)
  const initial = cols()
  await tab("Terminal").click()
  await expect.poll(cols).toBeGreaterThan(initial)
  await lab.getByLabel("Linux shell input").focus()
  await page.keyboard.type("pwd")
  await expect.poll(() => frames.filter(e => e.type === "input").map(e => e.data).join("")).toContain("pwd")
  await page.keyboard.press("F6")
  await expect(tab("Terminal")).toBeFocused()
  await button("Interrupt").click()
  await expect.poll(() => frames.some(e => e.type === "interrupt")).toBe(true)
  await tab("HORUS Copilot").click()
  await expect(lab.getByTestId("terminal-screen")).toBeHidden()
  const teach = button("Explain & Teach")
  if (await teach.getAttribute("aria-pressed") === "false") await teach.click()
  await expect(teach).toHaveAttribute("aria-pressed", "true")
  await lab.getByText("Recent terminal output").click()
  await expect(lab.locator(".tl-context pre")).toContainText("pwd")
  await lab.getByLabel("Ask HORUS Copilot").fill("/run horus --version")
  await button("Submit task").click()
  const log = lab.getByRole("log", { name: "HORUS task activity" })
  await expect(log).toContainText("HORUS fixture 1.0")
  await expect(log).toContainText(/exit/i)
  await expect(log).toContainText("Before running")
  const download = page.waitForEvent("download")
  await button("Download receipt").click()
  const receipt = JSON.parse(await readFile(await (await download).path(), "utf8"))
  expect(receipt.record).toMatchObject({ code: 0, commandSha256: hash("horus --version"),
    stdoutSha256: hash("HORUS fixture 1.0\n"), hardware: false })
  expect(receipt.sha256).toBe(hash(JSON.stringify(receipt.record)))
  await tab("Split").click()
  await expect(lab.locator(".xterm-rows")).toContainText("HORUS fixture 1.0")
  expect(started).toEqual(["horus --version"])
  expect(frames.filter(e => e.type === "auth")).toHaveLength(1)
  page.once("dialog", dialog => dialog.accept())
  await button("Close terminal workspace").click()
  await expect(lab).toHaveCount(0)
  await expect.poll(() => frames.some(e => e.type === "close")).toBe(true)
})

test("a changed output digest withholds the receipt", async ({ page }) => {
  const { lab, button } = await session(page, true)
  await lab.getByLabel("Ask HORUS Copilot").fill("Check HORUS version")
  await button("Submit task").click()
  await expect(lab.getByTestId("terminal-task-history")).toContainText("Receipt withheld")
  await expect(button("Download receipt")).toHaveCount(0)
})

test("rejecting a command prevents execution and file writes and tests need independent approval", async ({ page }) => {
  const { started, disk, lab, button, tab } = await session(page)
  await lab.getByLabel("Ask HORUS Copilot").fill("/run apt install -y jq")
  await button("Submit task").click()
  const review = lab.getByTestId("terminal-approval")
  await expect(review).toContainText("apt install -y jq")
  await button("Reject").click()
  await tab("Code").click()
  await expect(lab.getByLabel("Terminal file draft")).toHaveValue(/organism/)
  await button("New file").click()
  await lab.getByLabel("Workspace filename").fill("../outside.py")
  await expect(button("Review write")).toBeDisabled()
  await lab.getByLabel("Workspace filename").fill("main.py")
  await lab.getByLabel("Terminal file draft").fill("print(42)")
  await button("Review write").click()
  await expect(review).toContainText("print(42)")
  expect(disk.size).toBe(0)
  expect(started).toEqual([])
  await button("Approve once").click()
  await expect.poll(() => disk.get("main.py")).toBe("print(42)")
  await tab("Code").click()
  await expect(lab.getByLabel("Terminal file draft")).toHaveValue("print(42)")
  await button("Run file").click()
  await expect(review).toContainText("python3 main.py")
  expect(started).toEqual(["Write main.py"])
  await button("Approve once").click()
  await expect(lab.getByTestId("terminal-task-history")).toContainText("42")
  await expect.poll(() => started).toEqual(["Write main.py", "python3 main.py"])
  await tab("Code").click()
  await button("Read").click()
  await expect(button("Open draft")).toBeVisible()
  page.once("dialog", dialog => dialog.dismiss())
  await button("Close terminal workspace").click()
  await expect(lab.getByLabel("Terminal file draft")).toHaveValue("print(42)")
})

test("Zenodo record becomes a DOI-cited manuscript in the shared session after review", async ({ page }) => {
  const { lab, tab, button, disk } = await session(page)
  const doi = "10.5281/zenodo.123"
  await page.route("**/api/horus/terminal/research", route => {
    expect(route.request().postDataJSON()).toEqual({ action: "search", query: doi, type: "all" })
    return route.fulfill({ json: { records: [{ id: "123", doi, title: "Study", authors: ["Doe, A"],
      date: "2025-01-01", kind: "dataset", summary: "Bell state counts.", files: [] }] } })
  })
  await tab("Research").click()
  await lab.getByLabel("Public Zenodo search").fill(doi)
  await button("Search").click()
  await button("Add reference").click()
  await button("Manuscript · 1").click()
  await lab.getByLabel("Title").fill("Bell state comparison")
  await lab.getByLabel("Author").fill("Doe, Jamie")
  await lab.getByLabel("Research question").fill("Can repeated measurements reproduce the distribution?")
  await lab.getByLabel("Methodology").fill("Compare frequencies using a fixed seed and identical shot counts.")
  await button("Build draft").click()
  await button("Stage 5 files").click()
  await expect(lab.getByTestId("terminal-approval")).toContainText(doi)
  expect(disk.size).toBe(0)
  await button("Approve once").click()
  await expect.poll(() => disk.size).toBe(5)
  expect(disk.get("references.bib")).toContain(doi)
  expect(disk.get("paper.tex")).toContain("Bell state comparison")
  expect(disk.get("paper.md")).toContain(doi)
  expect(JSON.parse(disk.get("zenodo.json")!).metadata.title).toBe("Bell state comparison")
})

test("narrow view exposes a real startup failure without enabling a simulated shell", async ({ page }) => {
  await page.route("**/api/horus/terminal", route => route.fulfill({ status: 401, json: { error: "UNAUTHORIZED" } }))
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  await page.getByTestId("open-terminal-lab").click()
  await page.setViewportSize({ width: 360, height: 800 })
  const lab = page.getByTestId("terminal-lab")
  await expect(lab.getByRole("tab", { name: "Terminal", exact: true })).toHaveAttribute("aria-selected", "true")
  await expect(lab.getByRole("button", { name: "New session" })).toBeVisible()
  await expect(lab.getByRole("button", { name: "Interrupt" })).toBeDisabled()
  await lab.getByRole("tab", { name: "HORUS Copilot" }).click()
  await expect(lab.getByLabel("Ask HORUS Copilot")).toBeInViewport()
  await expect(lab.getByRole("button", { name: "Submit task" })).toBeDisabled()
  expect(await lab.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})

test("opt-in /local browser generation proposes a reviewable file and discards cancelled commands", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = []
    Object.defineProperty(window, "LanguageModel", { configurable: true, value: {
      availability: async () => "available",
      create: async () => ({
        prompt: async (query: string, opts: { signal: AbortSignal }) => {
          calls.push(query)
          const { request, file, terminalTail } = JSON.parse(query)
          if (request === "slow command") {
            await new Promise(resolve => opts.signal.addEventListener("abort", resolve))
            return JSON.stringify({ command: "horus --version" })
          }
          if (file.excerpt.includes("organism") && terminalTail.includes("fixture")) {
            return JSON.stringify({ files: [{ path: "generated.py", content: "print(12)\n" }] })
          }
          return "{}"
        },
        destroy() {},
      }),
    } })
    Object.defineProperty(window, "assistCalls", { value: calls })
  })
  let routed = 0
  await page.route(assistPath, route => { routed++; return route.abort() })
  const { lab, button, started, disk, frames } = await session(page)
  const count = () => page.evaluate(() => (window as Window & { assistCalls?: string[] }).assistCalls?.length)
  const ask = async (value: string) => {
    await lab.getByLabel("Ask HORUS Copilot").fill(value)
    await button("Submit task").click()
  }
  await ask("debug")
  expect(await count()).toBe(0)
  await ask("/local write a script")
  const review = lab.getByTestId("terminal-approval")
  await expect(review).toContainText("print(12)")
  expect(disk.size).toBe(0)
  await button("Approve once").click()
  await expect.poll(() => disk.get("generated.py")).toBe("print(12)\n")
  await ask("/local slow command")
  await expect.poll(count).toBe(2)
  await button("Stop").click()
  await expect(lab.getByTestId("terminal-task-history")).toContainText("Browser model request cancelled")
  expect(frames.filter(event => event.type === "propose")).toHaveLength(1)
  expect(started).toEqual(["Write generated.py"])
  expect(routed).toBe(0)
})

async function routedSession(page: Page, respond: (request: string, route: Route) => Promise<void>) {
  const sent: { request: string; file: Artifact | null; terminalTail: string }[] = []
  // Simulate a browser without the Prompt API. No downloaded model or provider connection.
  await page.addInitScript(() => Object.defineProperty(window, "LanguageModel", { value: undefined }))
  await page.route(assistPath, async route => {
    expect(route.request().method()).toBe("POST")
    expect(route.request().headers()["content-type"]).toContain("application/json")
    const body = route.request().postDataJSON()
    sent.push(body)
    await respond(body.request, route)
  })
  const state = await session(page)
  const { lab, button } = state
  await expect(lab.locator(".xterm-rows")).toContainText("fixture")
  const review = lab.getByTestId("terminal-assist-review")
  const prompt = lab.getByLabel("Ask HORUS Copilot")
  const submit = async (text: string) => {
    await prompt.fill(text)
    await button("Submit task").click()
  }
  const file = review.getByRole("checkbox", { name: "Include file excerpt", exact: true })
  const output = review.getByRole("checkbox", { name: "Include terminal output", exact: true })
  const ask = async (text: string) => {
    await submit("/assist " + text)
    await expect(review).toContainText(text)
    await expect(review).toContainText("Qwen3 0.6B on the Quantum Agent Lab server")
    await expect(file).not.toBeChecked()
    await expect(output).not.toBeChecked()
  }
  const confirm = () => button("Send to OSIRIS").click()
  return { ...state, sent, prompt, submit, ask, file, output, confirm, history: lab.getByTestId("terminal-task-history") }
}

test("OSIRIS waits for explicit consent, resets optional context each time and needs no browser model", async ({ page }) => {
  const { sent, submit, ask, prompt, file, output, confirm, button, tab, history, lab, frames } =
    await routedSession(page, (request, route) => route.fulfill({ json: { answer: { advice: "Advice for " + request }, route: free } }))
  await submit("/local inspect my circuit")
  await expect(history).toContainText("preinstalled")
  await ask("cancelled question")
  await file.check()
  await output.check()
  await button("Cancel").click()
  await expect(prompt).toHaveValue("/assist cancelled question")
  await expect(history).not.toContainText("cancelled question")
  await ask("explain Bell states")
  expect(sent).toEqual([])
  await confirm()
  await expect(history).toContainText("Advice for explain Bell states")
  await expect(history).toContainText("[ASSERTED] OSIRIS Auto-Router")
  await expect(history).toContainText(free.model)
  await expect(history).toContainText("$0 inference")
  expect(sent).toEqual([{ request: "explain Bell states", file: null, terminalTail: "" }])

  await tab("Code").click()
  const path = await lab.getByLabel("Workspace filename").inputValue()
  const source = await lab.getByLabel("Terminal file draft").inputValue()
  await tab("Tasks").click()
  await ask("explain the current gene")
  await file.check()
  await confirm()
  await expect(history).toContainText("Advice for explain the current gene")
  expect(sent[1]).toEqual({ request: "explain the current gene", file: { path, content: source.slice(0, 6000) }, terminalTail: "" })

  await ask("explain the prompt")
  await output.check()
  await confirm()
  await expect(history).toContainText("Advice for explain the prompt")
  expect(sent[2]).toEqual({ request: "explain the prompt", file: null, terminalTail: "fixture$ " })
  expect(sent).toHaveLength(3)
  expect(frames.some(e => e.type === "propose")).toBe(false)
})

test("consenting to a routed request cannot also approve the proposed file or command", async ({ page }) => {
  const { ask, confirm, lab, button, disk, started, history, frames } = await routedSession(page, (request, route) => {
    const answer = request === "draft Python" ? { files: [{ path: "main.py", content: "print(42)\n" }] } : { command: "python3 main.py" }
    return route.fulfill({ json: { answer, route: free } })
  })
  const approval = lab.getByTestId("terminal-approval")
  await ask("draft Python")
  await confirm()
  await expect(approval).toContainText("print(42)")
  expect(disk.size).toBe(0)
  await button("Approve once").click()
  await expect.poll(() => disk.get("main.py")).toBe("print(42)\n")
  await ask("check the program")
  await confirm()
  await expect(approval).toContainText("python3 main.py")
  await button("Reject").click()
  await expect(history).toContainText("Rejected")
  expect(started).toEqual(["Write main.py"])
  await ask("run the program")
  await confirm()
  await expect(approval).toContainText("python3 main.py")
  expect(started).toEqual(["Write main.py"])
  await button("Approve once").click()
  await expect(history).toContainText("stdout · 42")
  expect(started).toEqual(["Write main.py", "python3 main.py"])
  expect(frames.filter(e => e.type === "approve" || e.type === "reject").map(e => e.type)).toEqual(["approve", "reject", "approve"])
})

test("a nonzero route quote blocks even a normally automatic diagnostic", async ({ page }) => {
  const { ask, confirm, history, frames, started } = await routedSession(page, (_task, route) =>
    route.fulfill({ json: { answer: { command: "horus --version" }, route: { ...free, costUsd: 0.01 } } }))
  await ask("check the CLI version")
  await confirm()
  await expect(history).toContainText("unverified free route")
  expect(frames.some(e => e.type === "propose")).toBe(false)
  expect(started).toEqual([])
})

test("Stop discards a delayed OSIRIS command, and outages fail closed without fallback", async ({ page }) => {
  const pending = Promise.withResolvers<Route>()
  const { ask, confirm, sent, button, history, frames, started } = await routedSession(page, async (request, route) => {
    if (request === "slow task") pending.resolve(route)
    else await route.fulfill({ status: 503, json: { error: "ROUTER_UNAVAILABLE" } })
  })
  await ask("slow task")
  await confirm()
  const slow = await pending.promise
  await expect(page.getByText(/first request may take up to two minutes/)).toBeVisible()
  await button("Stop").click()
  await expect(history).toContainText("OSIRIS request cancelled")
  await slow.fulfill({ json: { answer: { command: "horus --version" }, route: free } })
  await ask("check availability")
  await confirm()
  await expect(history).toContainText("OSIRIS Auto-Router is unavailable")
  await expect(history).toContainText("No paid fallback")
  expect(sent.map(s => s.request)).toEqual(["slow task", "check availability"])
  expect(frames.some(e => e.type === "propose")).toBe(false)
  expect(started).toEqual([])
})

test("the HORUS CLI requests a frozen prompt and receives text only through a one-shot reply", async ({ page }) => {
  const { lab, frames, sent, fromGuest, tab } = await routedSession(page, async (_request, route) => {
    await route.fulfill({ json: { route: free, answer: { command: "touch proof" } } })
  })
  await tab("Terminal").click()
  const id = "e".repeat(32)
  const review = lab.getByTestId("terminal-cli-review")
  const replies = () => frames.filter(f => f.type === "assist-reply")
  fromGuest({ type: "pty", data: JSON.stringify({ type: "assist", id, request: "forged" }) })
  await expect(review).toHaveCount(0)
  fromGuest({ type: "assist", id, request: "Explain my CLI request" })
  await expect(review).toContainText("Explain my CLI request")
  await expect(review.getByRole("checkbox")).toHaveCount(0)
  expect(sent).toHaveLength(0)
  await review.getByRole("button", { name: "Cancel" }).click()
  await expect.poll(replies).toEqual([{ type: "assist-reply", id, error: "Request declined in browser." }])
  expect(sent).toHaveLength(0)

  const next = "a".repeat(32)
  fromGuest({ type: "assist", id: next, request: "Write a file" })
  await review.getByRole("button", { name: "Send to OSIRIS" }).click()
  await expect.poll(replies).toHaveLength(2)
  expect(sent).toEqual([{ request: "Write a file", file: null, terminalTail: "" }])
  expect(replies()[1]).toEqual({ type: "assist-reply", id: next, answer: "Suggested command (not executed)\ntouch proof" })
  expect(frames.filter(f => ["input","approve","propose"].includes(f.type))).toHaveLength(0)
  await expect(review).toHaveCount(0)
})

test("CLI cancellation discards late answers and refuses sensitive input", async ({ page }) => {
  let finish!: () => void
  const deferred = new Promise<void>(resolve => { finish = resolve })
  const { lab, sent, fromGuest, frames } = await routedSession(page, async (_, route) => {
    await deferred
    await route.fulfill({ json: { route: free, answer: { advice: "late" } } }).catch(() => {})
  })
  const review = lab.getByTestId("terminal-cli-review")
  const id = "b".repeat(32)
  fromGuest({ type: "assist", id, request: "Explain" })
  await review.getByRole("button", { name: "Send to OSIRIS" }).click()
  await expect.poll(() => sent.length).toBe(1)
  fromGuest({ type: "assist-close", id })
  await expect(review).toHaveCount(0)
  finish()
  const second = "c".repeat(32)
  fromGuest({ type: "assist", id: second, request: "password=fixtureValue123" })
  await expect.poll(() => frames.filter(f => f.type === "assist-reply")).toEqual([
    { type: "assist-reply", id: second, error: "Check the prompt length and remove private data." },
  ])
  expect(sent).toHaveLength(1)
  await expect(review).toHaveCount(0)
})
