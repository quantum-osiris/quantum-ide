import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { StorageError, type Principal } from "../neon/database.ts"
import { exact, horusBody, horusError, horusJson, requireHorusOrigin, uuid } from "../neon/horus-access.ts"

const packages = ["archive.ubuntu.com", "pypi.org", "files.pythonhosted.org", "registry.npmjs.org"]
const lifetime = 15 * 60_000
const digest = (text: string) => createHash("sha256").update(text).digest("hex")
type Scope = { owner: string; orgId: string; workspaceId: string; actor: Principal; canChat: boolean }
type Guest = {
  writeFiles(files: { path: string; content: Buffer }[]): Promise<unknown>
  runCommand(params: { cmd: string; args: string[]; sudo: true; detached?: boolean }): Promise<{exitCode?: number | null}>
  update(params: { networkPolicy: { allow: string[] } }): Promise<unknown>
  domain(port: number): string
  delete(): Promise<unknown>
}
type Provider = {
  allocate(actor: Principal, options: ReturnType<typeof configuration>): Promise<Guest>
  remove(name: string, owner: string): Promise<void>
}

function configuration(owner: string, name: string) {
  return {
    name, tags: { qalTerminal: owner }, image: "vercel/sandbox/universal", architecture: "amd64" as const,
    persistent: false, ports: [4000], timeout: lifetime, resources: { vcpus: 1 },
    networkPolicy: { allow: [...packages] },
  }
}

async function bundle(origin: string, ticket: string) {
  // Static reads keep Next's server bundle limited to the guest tools and compiler.
  const sources = {
    "provision.sh": readFile(join(process.cwd(), "infra/terminal-lab/provision.sh")),
    "horus.tar.gz": readFile(join(process.cwd(), "infra/terminal-lab/horus.tar.gz")),
    "horus.lock": readFile(join(process.cwd(), "infra/terminal-lab/horus.lock")),
    "requirements-textual.txt": readFile(join(process.cwd(), "infra/terminal-lab/requirements-textual.txt")),
    "launch.sh": readFile(join(process.cwd(), "infra/terminal-lab/launch.sh")),
    "bridge.py": readFile(join(process.cwd(), "infra/terminal-lab/bridge.py")),
    "qal-qasm.mjs": readFile(join(process.cwd(), "infra/terminal-lab/qal-qasm.mjs")),
    "engine.ts": readFile(join(process.cwd(), "lib/quantum/engine.ts")),
    "prospective.ts": readFile(join(process.cwd(), "lib/quantum/prospective.ts")),
    "prospective-data.json": readFile(join(process.cwd(), "lib/quantum/prospective-data.json")),
    "tableau.ts": readFile(join(process.cwd(), "lib/quantum/tableau.ts")),
    "idle-schedule.ts": readFile(join(process.cwd(), "lib/quantum/idle-schedule.ts")),
    "tau-family.ts": readFile(join(process.cwd(), "lib/quantum/tau-family.ts")),
  }
  const assets = await Promise.all(Object.entries(sources).map(async ([path, data]) => ({ path, content: await data })))
  return [...assets, { path: "session.json", content: Buffer.from(JSON.stringify({
    origin, runtime: "vercel-firecracker", port: 4000, ticketHash: digest(ticket),
  })) }]
}

const probe = `for i in {1..60}; do
  if /usr/bin/python3 -I -c 'import socket; socket.create_connection(("127.0.0.1",4000),.25).close()' 2>/dev/null; then exit 0; fi
  sleep 0.2
done
exit 1`

export async function terminalRequest(request: Request, authorize: (r: Request) => Promise<Scope>, provider: Provider) {
  let guest: Guest | undefined
  try {
    requireHorusOrigin(request)
    const closing = request.method === "DELETE"
    const body = await horusBody(request, 1024)
    if ((!closing && request.method !== "POST") || new URL(request.url).search ||
        !exact(body, closing ? ["session"] : []) || (closing && !uuid(body.session))) {
      throw new StorageError("INVALID_REQUEST", 400)
    }
    const scope = await authorize(request)
    if (!scope.canChat) throw new StorageError("FORBIDDEN", 403)
    const owner = digest([scope.owner, scope.orgId, scope.workspaceId].join("/")).slice(0, 32)
    const session = closing ? String(body.session) : randomUUID()
    const name = "qal-" + digest(owner + "/" + session).slice(0, 40)
    if (closing) {
      await provider.remove(name, owner)
      return horusJson({ closed: true })
    }
    const ticket = randomBytes(32).toString("base64url")
    const files = await bundle(request.headers.get("origin")!, ticket)
    const expiresAt = Date.now() + lifetime
    guest = await provider.allocate(scope.actor, configuration(owner, name))
    await guest.writeFiles(files)
    const run = (script: string, detached = false) => guest!.runCommand({ cmd: "/bin/bash", args: ["-c", script], sudo: true, detached })
    if ((await run("bash /vercel/provision.sh")).exitCode !== 0) throw new StorageError("TOOLCHAIN_UNAVAILABLE")
    // Reassert the package allowlist before exposing the guest to the user.
    await guest.update({ networkPolicy: { allow: [...packages] } })
    const endpoint = guest.domain(4000)
    if (!/^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(endpoint)) throw new StorageError("INVALID_SANDBOX_DOMAIN")
    await run("exec bash /opt/qal/launch.sh", true)
    if ((await run(probe)).exitCode !== 0 || request.signal.aborted) throw new StorageError("PTY_UNAVAILABLE")
    return horusJson({ session, url: endpoint.replace(/^https:/, "wss:") + "/terminal", ticket, expiresAt })
  } catch (error) {
    await guest?.delete().catch(() => {})
    return error instanceof StorageError ? horusError(error) : horusJson({ error: "SANDBOX_UNAVAILABLE" }, 503)
  }
}
