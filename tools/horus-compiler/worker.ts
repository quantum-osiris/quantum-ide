/**
 * Node transport for the packaged compiler. The sole operation is a single
 * Rust lowering request. Neither callers nor the input program can supply
 * an executable, arguments, environment, working directory or output path.
 */
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { CompileResult } from "../../lib/quantum/engine.ts"

async function verifiedWorker() {
  const executable = join(process.cwd(), "build/horus-native")
  const pin = JSON.parse(await readFile(join(process.cwd(), "tools/horus-compiler/linux-x64/pin.json"), "utf8"))
  const actual = createHash("sha256").update(await readFile(executable)).digest("hex")
  if (actual !== pin.sha256) throw Error("Native compiler release mismatch")
  return executable
}

export async function lowerCircuit(ir: CompileResult, shots: number, seed: number, signal: AbortSignal, adaptive = false): Promise<unknown> {
  const body = JSON.stringify(adaptive ? {ir, shots, seed, adaptive} : {ir, shots, seed})
  if (Buffer.byteLength(body) > 4 * 1024 * 1024) throw new RangeError("Oversized compiler input")
  signal.throwIfAborted()
  const executable = await verifiedWorker()
  signal.throwIfAborted()
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(executable, [], {
      shell: false, encoding: "utf8", env: { NODE_ENV: "production" }, timeout: 10_000,
      killSignal: "SIGKILL", signal, maxBuffer: 6 * 1024 * 1024,
    }, (error, stdout) => error ? reject(Error("Native compiler failed")) : resolve(stdout))
    child.stdin?.on("error", () => reject(Error("Compiler input failed")))
    child.stdin?.end(body)
  })
  return JSON.parse(output)
}
