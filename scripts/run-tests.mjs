// Substrate-portable test runner for quantum-ide (Workstream D / H).
// The test suite imports .ts sources directly, which requires a Node binary built
// with TypeScript type-stripping (process.features.typescript).
// Resolution priority (zero hardcoded user-home paths; Termux ARM64 & CI portable):
//   1. $OSIRIS_NODE_BIN
//   2. $OSIRIS_TEST_NODE
//   3. Dynamic $PATH entries (<dir>/node)
//   4. Termux ARM64 $PREFIX/bin/node
//   5. Optional relative sibling toolchains (../toolchains/*/bin/node, ../../toolchains/*/bin/node)
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const thisFile = fileURLToPath(import.meta.url)
const repoRoot = resolve(dirname(thisFile), "..")
const DEFAULT_GLOB = "tests/**/*.test.mjs"

export function tsCapable(nodeBin) {
  if (!nodeBin || !existsSync(nodeBin)) return false
  const r = spawnSync(nodeBin, ["-e", "process.exit(process.features.typescript ? 0 : 1)"], {
    stdio: "ignore",
  })
  return r.status === 0
}

export function candidateNodes(env = process.env, rootDir = repoRoot) {
  const out = []
  if (env.OSIRIS_NODE_BIN) out.push(env.OSIRIS_NODE_BIN)
  if (env.OSIRIS_TEST_NODE) out.push(env.OSIRIS_TEST_NODE)
  const pathDirs = (env.PATH ?? "").split(":").filter(Boolean)
  for (const d of pathDirs) out.push(join(d, "node"))
  if (env.PREFIX) out.push(join(env.PREFIX, "bin", "node"))
  for (const base of [join(rootDir, "..", "..", "toolchains"), join(rootDir, "..", "toolchains")]) {
    try {
      for (const entry of readdirSync(base)) out.push(join(base, entry, "bin", "node"))
    } catch {
      /* no relative toolchains dir on Termux / CI */
    }
  }
  return [...new Set(out)]
}

export function resolveTsCapableNode(currentExecPath = process.execPath, checkFn = tsCapable, env = process.env, rootDir = repoRoot) {
  if (checkFn(currentExecPath)) return currentExecPath
  return candidateNodes(env, rootDir).find(checkFn) ?? null
}

if (resolve(process.argv[1] ?? "") === resolve(thisFile)) {
  const userArgs = process.argv.slice(2)
  const testArgs = userArgs.length > 0 ? userArgs : [DEFAULT_GLOB]
  let nodeBin = process.execPath
  if (!tsCapable(nodeBin)) {
    const found = resolveTsCapableNode(nodeBin)
    if (!found) {
      console.error(
        "run-tests: this Node lacks TypeScript type-stripping (process.features.typescript is falsy),\n" +
          "and no TS-capable Node was found. Set OSIRIS_NODE_BIN=/path/to/node (Node >= 22.18 official\n" +
          "or >= 23.6) and re-run.",
      )
      process.exit(1)
    }
    console.error(`run-tests: ${process.execPath} cannot strip TypeScript; re-execing with ${found}`)
    nodeBin = found
  }

  // The link audit runs before Next builds. Generate the same public document
  // here so a fresh checkout exercises the actual Studio page.
  const studio = spawnSync(nodeBin, [join(repoRoot, "scripts/build-studio.mjs")], {
    cwd: repoRoot, stdio: "inherit",
  })
  if (studio.status !== 0) process.exit(studio.status ?? 1)

  const result = spawnSync(
    nodeBin,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--test", ...testArgs],
    { cwd: repoRoot, stdio: "inherit" },
  )
  process.exit(result.status ?? 1)
}
