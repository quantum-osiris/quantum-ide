// End-to-end check of the Mission Control hosted workspace against a LOCAL stack:
// the Next.js app (next start) pointed at the loopback Supabase stand-in, plus the local OSIRIS worker.
//
//   node scripts/workspace-e2e.mjs --base http://127.0.0.1:3102 --outbox <state>/outbox.log \
//        --owner a@example.test --other b@example.test --worker-python <python> --worker-root <osiris-cli> \
//        --stack http://127.0.0.1:54322 --secret-file <state>/secret.key --receipts <dir>
//
// It submits the pages' real server-action forms the way a browser without JavaScript does
// (multipart POST carrying the form's hidden $ACTION_ID_ field), keeps cookies, and follows redirects.
// Passwords are read from the stand-in's outbox.log. Nothing here talks to a hosted service.
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const BASE = arg("base", "http://127.0.0.1:3102")
const OUTBOX = arg("outbox")
const OWNER = arg("owner", "owner@example.test"), OTHER = arg("other", "other@example.test")
const results = []
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`) }

const password = (email) => {
  const line = readFileSync(OUTBOX, "utf8").split("\n").reverse().find((l) => l.includes(`ACCOUNT  email=${email} `))
  return line?.match(/password=(\S+)/)?.[1]
}

class Browser {
  constructor() { this.jar = new Map(); this.attrs = new Map() }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") }
  absorb(res) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";"), eq = pair.indexOf("=")
      const name = pair.slice(0, eq).trim(), value = pair.slice(eq + 1).trim()
      const expired = attrs.some((a) => /max-age=0\b/i.test(a) || /expires=thu, 01 jan 1970/i.test(a))
      if (!value || expired) this.jar.delete(name); else { this.jar.set(name, value); this.attrs.set(name, attrs.join(";")) }
    }
  }
  async go(path, init = {}, hops = 0) {
    const request = () => fetch(new URL(path, BASE), { ...init, redirect: "manual", headers: { ...(init.headers ?? {}), cookie: this.cookieHeader() } })
    // A keep-alive socket left idle during the worker run can be closed by the server; retry that once.
    const res = await request().catch((e) => (e?.cause?.code === "UND_ERR_SOCKET" && !init.method ? request() : Promise.reject(e)))
    this.absorb(res)
    if ([301, 302, 303, 307, 308].includes(res.status) && hops < 5) {
      const to = new URL(res.headers.get("location"), BASE)
      return this.go(to.pathname + to.search, {}, hops + 1).then((r) => ({ ...r, redirected: [to.pathname + to.search, ...(r.redirected ?? [])] }))
    }
    return { status: res.status, html: await res.text(), url: path, headers: res.headers }
  }
  /** Submit the form on `page` that holds `marker` (an input name or value), with `fields` filled in. */
  async submit(page, marker, fields = {}) {
    const forms = [...page.html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)].map((m) => m[0])
    const form = forms.find((f) => f.includes(marker))
    if (!form) throw new Error(`no form with ${marker} on ${page.url}`)
    const data = new FormData()
    for (const m of form.matchAll(/<input\b([^>]*)>/g)) {
      const name = m[1].match(/name="([^"]+)"/)?.[1], value = m[1].match(/value="([^"]*)"/)?.[1] ?? ""
      if (name && /type="hidden"/.test(m[1])) data.set(name, value.replaceAll("&amp;", "&"))
    }
    for (const [k, v] of Object.entries(fields)) data.set(k, v)
    if (![...data.keys()].some((k) => k.startsWith("$ACTION_ID_"))) throw new Error("form carries no server action id")
    return this.go(page.url, { method: "POST", body: data, headers: { origin: new URL(BASE).origin } })
  }
}

const metric = (html, label) => Number(html.match(new RegExp(`${label}\\s*</dt>\\s*<dd[^>]*>(\\d+)<`))?.[1] ?? NaN)
const text = (html) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ")

// 1. Signed out: the workspace sends you to sign-in.
const a = new Browser()
let page = await a.go("/mission-control/workspace")
check("signed-out workspace redirects to sign-in", page.redirected?.[0]?.startsWith("/mission-control/workspace/sign-in") && page.status === 200)
check("sign-in page renders the form", /name="password"/.test(page.html))

// 2. Wrong password is refused; the right one signs in.
let after = await a.submit(page, 'name="password"', { email: OWNER, password: "wrong-password" })
check("wrong password is refused", after.redirected?.some((r) => r.includes("error=credentials")) && /Sign-in failed/.test(after.html))
page = await a.go("/mission-control/workspace/sign-in")
after = await a.submit(page, 'name="password"', { email: OWNER, password: password(OWNER) })
check("owner signs in with the provisioned password", after.redirected?.[0] === "/mission-control/workspace" && text(after.html).includes(OWNER))
const sessionCookies = [...a.jar.keys()].filter((k) => k.startsWith("sb-"))
check("session cookie is set, HttpOnly and SameSite=Lax", sessionCookies.length > 0 && sessionCookies.every((k) => /httponly/i.test(a.attrs.get(k)) && /samesite=lax/i.test(a.attrs.get(k))), sessionCookies.join(","))

// 3. Project, task, proposal.
const before = await a.go("/mission-control/developer")
const waitingBefore = metric(before.html, "Waiting"), savedBefore = metric(before.html, "Dispositions saved")
after = await a.go("/mission-control/workspace")
const projectName = `Bell baseline ${Date.now()}`
after = await a.submit(after, 'name="description"', { name: projectName, description: "Local end-to-end run" })
const projectId = after.redirected?.[0]?.match(/project=([0-9a-f-]{36})/)?.[1]
check("owner creates a project", projectId && text(after.html).includes(projectName))
after = await a.submit(after, 'name="title"', { title: "Run the simulator" })
check("owner adds a task", text(after.html).includes("Run the simulator"))
after = await a.submit(after, 'name="status"', { status: "doing" })
check("owner moves the task to In progress", /<option value="doing" selected/.test(after.html))
const objective = "Plan a two-qubit Bell-state baseline on the local simulator and list the controls."
after = await a.submit(after, 'name="objective"', { objective })
check("owner queues a council proposal", text(after.html).includes("Waiting for a local worker"))
after = await a.submit(after, 'name="objective"', { objective }).catch(() => null)
check("a second proposal for the same task is not offered while one is active", after === null)
page = await a.go(`/mission-control/workspace?project=${projectId}`)

// 4. Another account cannot see it, and is not a developer.
const b = new Browser()
let bp = await b.go("/mission-control/workspace/sign-in")
bp = await b.submit(bp, 'name="password"', { email: OTHER, password: password(OTHER) })
check("second account signs in", text(bp.html).includes(OTHER))
bp = await b.go(`/mission-control/workspace?project=${projectId}`)
check("second account cannot open the owner's project", /This project is unavailable/.test(bp.html) && !text(bp.html).includes(projectName))
bp = await b.go("/mission-control/developer")
check("second account gets 404 on the developer console", bp.status === 404)

// 5. The developer console (owner registered as developer) shows the queue.
let dev = await a.go("/mission-control/developer")
check("developer console shows the request waiting", dev.status === 200 && metric(dev.html, "Waiting") === waitingBefore + 1, `${waitingBefore} -> ${metric(dev.html, "Waiting")}`)

// 6. The local OSIRIS worker processes it with loopback Ollama.
const worker = spawnSync(arg("worker-python"), ["-m", "osiris_cli.workspace_worker", "--local", "--receipts-dir", arg("receipts")], {
  cwd: "/tmp", encoding: "utf8", timeout: 600_000,
  env: { PATH: process.env.PATH, HOME: process.env.HOME, PYTHONPATH: arg("worker-root"), OLLAMA_HOST: process.env.OLLAMA_HOST ?? "127.0.0.1:11434",
         OSIRIS_SUPABASE_LOCAL_URL: arg("stack"), OSIRIS_SUPABASE_LOCAL_SECRET_KEY: readFileSync(arg("secret-file"), "utf8").trim() },
})
let out = {}
try { out = JSON.parse(worker.stdout.trim().split("\n").pop()) } catch {}
check("worker claims and saves the request", worker.status === 0 && out.status === "SAVED", worker.status === 0 ? out.decision : worker.stderr.trim().slice(-200))

// 7. The disposition and receipt are visible to the owner and match the receipt chain on disk.
page = await a.go(`/mission-control/workspace?project=${projectId}`)
check("task shows Disposition recorded", text(page.html).includes("Disposition recorded"))
check("disposition receipt hash is shown", out.receipt_hash && page.html.includes(out.receipt_hash))
if (out.request_id) {
  const { readdirSync } = await import("node:fs")
  const dir = `${arg("receipts")}/${out.request_id}`
  const rows = readdirSync(dir).flatMap((f) => readFileSync(`${dir}/${f}`, "utf8").trim().split("\n").map((l) => JSON.parse(l)))
  check("receipt hash is the first row of the worker's receipt chain", rows[0]?.hash === out.receipt_hash)
}
dev = await a.go("/mission-control/developer")
check("developer console counts one more saved disposition", metric(dev.html, "Dispositions saved") === savedBefore + 1, `${savedBefore} -> ${metric(dev.html, "Dispositions saved")}`)
bp = await b.go(`/mission-control/workspace?project=${projectId}`)
check("second account still sees nothing of it", !out.receipt_hash || !bp.html.includes(out.receipt_hash))

// 8. Sign out ends the session.
page = await a.go("/mission-control/workspace")
after = await a.submit(page, "Sign out", {})
const signedOut = await a.go("/mission-control/workspace")
check("after sign-out the workspace redirects to sign-in", signedOut.redirected?.[0]?.startsWith("/mission-control/workspace/sign-in"))

const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
