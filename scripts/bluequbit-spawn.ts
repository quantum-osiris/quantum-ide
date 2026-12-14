/**
 * Thin, hardened bridge from the Next.js workbench to the Python BlueQubit
 * workers. Spawns `python3 worker/<script>` with a JSON request on stdin and a
 * strict timeout. No network, no shell interpolation, no ambient environment —
 * callers pass an explicit env allowlist.
 */
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export interface PythonSubcommandResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export function runPythonSubcommand(
  script: "bluequbit_runner.py" | "bluequbit_async.py" | "lattice_sweep_bluequbit.py",
  args: string[],
  input: string,
  opts?: { timeoutMs?: number; env?: Record<string, string> },
): PythonSubcommandResult {
  const allowlist = ["PATH", "HOME", "LANG", "LC_ALL", "PYTHONPATH", "OSIRIS_HOME"]
  const env: Record<string, string> = {}
  for (const k of allowlist) {
    if (process.env[k] !== undefined) env[k] = process.env[k] as string
  }
  for (const [k, v] of Object.entries(opts?.env ?? {})) env[k] = v

  const res = spawnSync("python3", [path.join(REPO_ROOT, "worker", script), ...args], {
    input,
    encoding: "utf8",
    timeout: opts?.timeoutMs ?? 120_000,
    maxBuffer: 64 * 1024 * 1024,
    env: env as typeof process.env,
    cwd: REPO_ROOT,
  })
  return {
    ok: res.status === 0 && !res.error && !res.signal,
    code: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    timedOut: res.status === null && /timed out/i.test(String(res.error ?? "")),
  }
}
