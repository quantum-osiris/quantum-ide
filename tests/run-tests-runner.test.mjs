import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { candidateNodes, resolveTsCapableNode } from "../scripts/run-tests.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

test("run-tests.mjs has zero hardcoded /home/osiris paths and honors OSIRIS_NODE_BIN -> OSIRIS_TEST_NODE -> PATH -> PREFIX priority", () => {
  const raw = readFileSync(resolve(repoRoot, "scripts/run-tests.mjs"), "utf8")
  assert.equal(raw.includes("/home/osiris"), false, "runner must not hardcode /home/osiris")

  const env = {
    OSIRIS_NODE_BIN: "/custom/osiris-node/bin/node",
    OSIRIS_TEST_NODE: "/custom/test-node/bin/node",
    PATH: "/usr/local/bin:/usr/bin",
    PREFIX: "/data/data/com.termux/files/usr",
  }
  const cands = candidateNodes(env, "/nonexistent/root")
  assert.equal(cands[0], "/custom/osiris-node/bin/node")
  assert.equal(cands[1], "/custom/test-node/bin/node")
  assert.equal(cands[2], "/usr/local/bin/node")
  assert.equal(cands[3], "/usr/bin/node")
  assert.equal(cands[4], "/data/data/com.termux/files/usr/bin/node")

  // Verify resolveTsCapableNode picks Termux $PREFIX/bin/node when earlier candidates lack TS stripping
  const chosen = resolveTsCapableNode(
    "/usr/bin/node",
    (bin) => bin === "/data/data/com.termux/files/usr/bin/node",
    env,
    "/nonexistent/root",
  )
  assert.equal(chosen, "/data/data/com.termux/files/usr/bin/node")
})
