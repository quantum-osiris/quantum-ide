#!/usr/bin/env node
// Use the same parser, diagnostics and source hash as the production Workbench.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { compileSource } from "../../lib/quantum/engine.ts"
import { jcsCanonicalize, parseJsonStrict } from "../../lib/osiris/jcs.ts"

const sha = data => createHash("sha256").update(data).digest("hex")
const readText = (path, limit) => {
  const stat = statSync(path)
  if (!stat.isFile() || stat.size > limit) throw Error("Expected a bounded regular file")
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
}

async function compile() {
  const { values, positionals } = parseArgs({
    options: {
      "stim-rs": { type: "boolean" }, fixture: { type: "boolean" },
      calibration: { type: "string" }, defcal: { type: "boolean" },
    },
    allowPositionals: true,
  })
  const [input, output] = positionals
  if (positionals.length !== 2 || (values.fixture && values.calibration) ||
      (values.defcal && !(values.fixture || values.calibration))) {
    throw Error("Usage: node compile.mjs INPUT NEW_DIRECTORY [--stim-rs] [--fixture | --calibration SNAPSHOT.json] [--defcal]")
  }
  const root = resolve(output)
  if (existsSync(root)) throw Error("Choose a new output directory")
  const source = readText(input, 65536)
  const ir = compileSource(source)
  if (!ir.ok) throw Error(ir.diagnostics.map(d => "Line " + d.line + " " + d.message).join("\n"))
  if (sha(source) !== ir.sourceSha256 || sha(ir.openqasm3) !== ir.qasmSha256) throw Error("Compiler digest mismatch")
  const extra = { "circuit.qasm": ir.openqasm3 }
  let calibrationSha256 = null
  if (values.fixture || values.calibration) {
    const { placeWithCalibration, exampleCalibration, emitDefcal } = await import("./calibration.ts")
    const snapshot = values.fixture ? exampleCalibration : parseJsonStrict(readText(values.calibration, 512 * 1024))
    const options = values.fixture ? { nowMs: Date.parse(exampleCalibration.measuredAt) } : {}
    calibrationSha256 = sha(jcsCanonicalize(snapshot))
    extra["placement.json"] = jcsCanonicalize(placeWithCalibration(ir, snapshot, options))
    // Pulse definitions are target artifacts. Never splice them into the logical program.
    if (values.defcal) extra["calibration.qasm"] = emitDefcal(snapshot, options)
  }
  const manifest = fileURLToPath(new URL("./Cargo.toml", import.meta.url))
  const args = ["run", "--locked", "--quiet", "--manifest-path", manifest]
  if (values["stim-rs"]) args.push("--features", "stim-rs")
  const child = spawnSync("cargo", [...args, "--", root], {
    input: JSON.stringify(ir), stdio: ["pipe", "inherit", "inherit"],
  })
  if (child.error) throw child.error
  if (child.status !== 0) throw Error("Rust lowering or verification failed")
  const write = (name, content) => writeFileSync(join(root, name), content, { mode: 0o600, flag: "wx" })
  for (const [name, content] of Object.entries(extra)) write(name, content)
  const artifacts = Object.fromEntries(readdirSync(root).map(name => [name, sha(readFileSync(join(root, name)))]))
  const record = { schema: "qal.compiler.v1", tier: values.fixture ? "[FIXTURE]" : "[DRY-RUN]", hardware: false,
    sourceSha256: ir.sourceSha256, calibrationSha256, artifacts }
  const sha256 = sha(jcsCanonicalize(record))
  write("receipt.json", jcsCanonicalize({ record, sha256 }))
  console.log(record.tier, "QIR verified", sha256)
}

try { await compile() } catch (error) { console.error(error.message); process.exitCode = 1 }
