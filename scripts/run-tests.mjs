// Test runner that works on any Node: the suite imports .ts sources directly, which
// requires a Node built with TypeScript type-stripping (process.features.typescript).
// Some distro builds (e.g. Ubuntu's node 22) ship without it and fail every file with
// ERR_UNKNOWN_FILE_EXTENSION / ERR_NO_TYPESCRIPT. When the current Node cannot strip
// types, this script re-execs the suite with the first TS-capable Node it can find:
//   1. $OSIRIS_TEST_NODE
//   2. every `node` on PATH
//   3. ../toolchains/*/bin/node next to this repo (staged local toolchains)
// If the current Node already supports type stripping, it is used directly.
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const DEFAULT_GLOB = "tests/**/*.test.mjs"
const userArgs = process.argv.slice(2)
const testArgs = userArgs.length > 0 ? userArgs : [DEFAULT_GLOB]

function tsCapable(nodeBin) {
  if (!nodeBin || !existsSync(nodeBin)) return false
  const r = spawnSync(nodeBin, ["-e", "process.exit(process.features.typescript ? 0 : 1)"], {
    stdio: "ignore",
  })
  return r.status === 0
}

function candidateNodes() {
  const out = []
  if (process.env.OSIRIS_TEST_NODE) out.push(process.env.OSIRIS_TEST_NODE)
  const pathDirs = (process.env.PATH ?? "").split(":").filter(Boolean)
  for (const d of pathDirs) out.push(join(d, "node"))
  // staged toolchains beside this checkout, e.g. osiris-assessment/toolchains/node24/bin/node
  for (const base of [join(repoRoot, "..", "..", "toolchains"), join(repoRoot, "..", "toolchains")]) {
    try {
      for (const entry of readdirSync(base)) out.push(join(base, entry, "bin", "node"))
    } catch { /* no toolchains dir */ }
  }
  return [...new Set(out)]
}

let nodeBin = process.execPath
if (!tsCapable(nodeBin)) {
  const found = candidateNodes().find(tsCapable)
  if (!found) {
    console.error(
      "run-tests: this Node lacks TypeScript type-stripping (process.features.typescript is falsy),\n" +
        "and no TS-capable Node was found. Set OSIRIS_TEST_NODE=/path/to/node (Node >= 22.18 official\n" +
        "or >= 23.6) and re-run.",
    )
    process.exit(1)
  }
  console.error(`run-tests: ${process.execPath} cannot strip TypeScript; re-execing with ${found}`)
  nodeBin = found
}

const result = spawnSync(
  nodeBin,
  ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--test", ...testArgs],
  { cwd: repoRoot, stdio: "inherit" },
)
process.exit(result.status ?? 1)
