import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"

// Apache-2.0 Qwen3-0.6B, Unsloth Q4_K_M. This is the only outbound request.
// No user data, headers, cookies, provider key or model identifier are forwarded.
const source = "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_K_M.gguf"
const sha = "ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a"
const size = 396705472
const hosts = new Set(["huggingface.co", "us.aws.cdn.hf.co", "cas-bridge.xethub.hf.co", "cdn-lfs-us-1.hf.co"])

async function weights(send: typeof fetch, signal: AbortSignal, start: number, end: number) {
  let url = new URL(source)
  for (let hops = 0; hops < 4; hops++) {
    if (url.protocol !== "https:" || url.username || url.password || url.port || !hosts.has(url.hostname)) break
    const response = await send(url, { headers: { Range: "bytes=" + start + "-" + end }, credentials: "omit", redirect: "manual", cache: "no-store", signal })
    if (response.status === 206 && response.body &&
        response.headers.get("content-range") === "bytes " + start + "-" + end + "/" + size) return response.body
    await response.body?.cancel()
    const location = response.headers.get("location")
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) break
    url = new URL(location, url)
  }
  throw Error("Model download failed")
}

async function downloadPart(path: string, start: number, end: number, signal: AbortSignal, send: typeof fetch) {
  const body = await weights(send, signal, start, end)
  const expected = end - start + 1
  let bytes = 0
  async function* chunks() {
    const reader = body.getReader()
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        bytes += value.length
        if (bytes > expected) throw Error("Excess model bytes")
        yield value
      }
      if (bytes !== expected) throw Error("Missing model bytes")
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  await pipeline(chunks(), createWriteStream(path, { flags: "r+", start }), { signal })
}

// Fetch disjoint byte ranges in parallel on cold start. All writers must close
// and the entire ordered digest must match before the native loader sees bytes.
export async function withWeights<T>(load: (path: string) => Promise<T>, signal: AbortSignal, send = fetch) {
  const directory = await mkdtemp(join(tmpdir(), "qal-cpu-"))
  const controller = new AbortController()
  const shared = AbortSignal.any([signal, controller.signal])
  try {
    const path = join(directory, "qwen.gguf")
    await writeFile(path, "", { flag: "wx", mode: 0o600 })
    const parts = 4
    const transfers = Array.from({ length: parts }, (_, i) => {
      const start = Math.floor(size * i / parts)
      const end = Math.floor(size * (i + 1) / parts) - 1
      return downloadPart(path, start, end, shared, send).catch(error => {
        controller.abort()
        throw error
      })
    })
    const results = await Promise.allSettled(transfers)
    if (results.some(result => result.status === "rejected")) throw Error("Model download failed")
    const hash = createHash("sha256")
    for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
    if (hash.digest("hex") !== sha) throw Error("Model digest mismatch")
    signal.throwIfAborted()
    return await load(path)
  } finally {
    // mmap stays valid after unlink on the Linux host.
    await rm(directory, { recursive: true, force: true })
  }
}
