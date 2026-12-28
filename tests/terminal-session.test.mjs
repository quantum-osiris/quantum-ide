import assert from "node:assert/strict"
import { test } from "node:test"
import { createHash } from "node:crypto"
import { terminalRequest } from "../lib/terminal-lab/session.ts"
import { StorageError } from "../lib/neon/database.ts"

const origin = "https://qal.example"
const scope = { owner: "user-1", orgId: "org", workspaceId: "workspace", canChat: true, actor: { userId: "user-1" } }
function request(body = {}, method = "POST", headers = {}) {
  return new Request(origin + "/api/horus/terminal", {
    method, headers: { origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  })
}

function harness(fail) {
  const calls = []
  const guest = {
    async writeFiles(files) { calls.push(["bundle", files]) },
    async runCommand(cmd) {
      calls.push(["exec", cmd])
      return { exitCode: fail === "bootstrap" ? 1 : 0 }
    },
    async update(options) {
      calls.push(["policy", options])
      if (fail === "policy") throw Error("private provider diagnostic")
    },
    domain() { return fail === "domain" ? "https://sb-test.vercel.run.other" : "https://sb-test.vercel.run" },
    async delete() { calls.push(["cleanup"]) },
  }
  const provider = {
    async allocate(actor, options) {
      calls.push(["create", actor, options])
      return guest
    },
    async remove(name, owner) { calls.push(["remove", name, owner]) },
  }
  return { calls, run: (r, auth = async () => scope) => terminalRequest(r, auth, provider) }
}

test("anonymous, cross-origin, read-only and client-defined VM requests cannot allocate or delete", async () => {
  const { calls, run } = harness()
  assert.equal((await run(request(), () => { throw new StorageError("UNAUTHORIZED", 401) })).status, 401)
  assert.equal((await run(request(), async () => ({ ...scope, canChat: false }))).status, 403)
  assert.equal((await run(request({}, "POST", { origin: "https://other.example" }))).status, 403)
  assert.equal((await run(request({}, "POST", { authorization: "Bearer fixture" }))).status, 401)
  assert.equal((await run(request({ cmd: "whoami", env: {} }))).status, 400)
  assert.equal((await run(request({ session: "../another" }, "DELETE"))).status, 400)
  assert.deepEqual(calls, [])
})

test("provision a fixed guest, restrict egress before opening a PTY, and scope deletion to the same membership", async () => {
  const { calls, run } = harness()
  const response = await run(request())
  assert.equal(response.status, 200)
  assert.match(response.headers.get("cache-control"), /no-store/)
  const body = await response.json()
  assert.deepEqual(Object.keys(body).sort(), ["expiresAt", "session", "ticket", "url"])
  assert.equal(body.url, "wss://sb-test.vercel.run/terminal")
  assert.match(body.ticket, /^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(calls.map(c => c[0]), ["create", "bundle", "exec", "policy", "exec", "exec"])
  const [, actor, options] = calls[0]
  assert.equal(actor, scope.actor)
  assert.equal(options.persistent, false)
  assert.equal(options.timeout, 900000)
  assert.deepEqual(options.ports, [4000])
  assert.equal(options.credentials, undefined)
  assert.equal(options.env, undefined)
  assert.deepEqual(calls[3][1].networkPolicy.allow, ["archive.ubuntu.com", "pypi.org", "files.pythonhosted.org", "registry.npmjs.org"])
  const assets = Object.fromEntries(calls[1][1].map(({ path, content }) => [path, path.endsWith(".gz") ? content : content.toString()]))
  assert.equal(assets[".env.local"], undefined)
  assert.ok(assets["bridge.py"] && assets["engine.ts"])
  const config = JSON.parse(assets["session.json"])
  assert.equal(config.origin, origin)
  assert.equal(config.ticketHash, createHash("sha256").update(body.ticket).digest("hex"))
  assert.ok(!JSON.stringify(calls).includes(body.ticket))
  assert.equal(calls[4][1].detached, true)
  const end = () => request({ session: body.session }, "DELETE")
  await run(end(), async () => ({ ...scope, owner: "user-2" }))
  assert.notEqual(calls.at(-1)[1], options.name)
  await run(end())
  assert.deepEqual(calls.at(-1), ["remove", options.name, options.tags.qalTerminal])
})

test("bootstrap or network-policy failure destroys the guest without serving a socket or leaking logs", async () => {
  for (const fault of ["bootstrap", "policy", "domain"]) {
    const { run, calls } = harness(fault)
    const response = await run(request())
    assert.equal(response.status, 503)
    assert.doesNotMatch(await response.text(), /diagnostic|ticket|wss/)
    assert.equal(calls.at(-1)[0], "cleanup")
    assert.equal(calls.filter(c => c[0] === "exec").length, 1)
  }
})

test("the provisioned workspace pins every Textual dependency and keeps home outside the project", async () => {
  const { calls, run } = harness()
  assert.equal((await run(request())).status, 200)
  const assets = Object.fromEntries(calls[1][1].map(({ path, content }) => [path, path.endsWith(".gz") ? content : content.toString()]))
  const [pin, digest] = assets["horus.lock"].trim().split(" ")
  assert.match(pin, /^[a-f0-9]{40}$/)
  const archive = calls[1][1].find(f => f.path === "horus.tar.gz")
  assert.equal(createHash("sha256").update(archive.content).digest("hex"), digest)
  assert.deepEqual(calls[0][2].networkPolicy, calls[3][1].networkPolicy)
  const lock = assets["requirements-textual.txt"]
  assert.ok(lock, "the guest must receive the Textual lock")
  const packages = new Set()
  for (const line of lock.split("\n")) {
    if (!line || line.startsWith("#")) continue
    const match = /^([a-z0-9-]+)==\d+(?:\.\d+)+ --hash=sha256:[a-f0-9]{64}$/.exec(line)
    assert.ok(match, "only exact wheel pins and SHA-256 hashes may enter provisioning")
    assert.ok(!packages.has(match[1]))
    packages.add(match[1])
  }
  assert.ok(packages.has("textual") && packages.has("rich") && packages.has("markdown-it-py"))
  const setup = assets["provision.sh"]
  assert.match(setup, /from horus\.inference\.terminal import ask/)
  assert.match(setup, /--require-hashes/)
  assert.match(setup, /--only-binary=:all:/)
  assert.match(setup, /-r \/vercel\/requirements-textual\.txt/)
  assert.match(setup, /from horus\.tui\.workspace\.app import HorusWorkspaceApp/)
  const launch = assets["launch.sh"]
  assert.match(launch, /useradd .* -d \/tmp\/researcher /)
  assert.match(launch, /tmpfs \/tmp\n[\s\S]*install -d -m0700 -o 60420 -g 60420 \/tmp\/researcher\n/)
  assert.match(launch, /tmpfs \/workspace\n/)
})
