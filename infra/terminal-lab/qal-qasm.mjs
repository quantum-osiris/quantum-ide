#!/usr/local/bin/node
import { readFileSync } from "node:fs"
import { compileSource } from "./engine.ts"

if (process.argv.length !== 3) {
  console.error("Usage: qal-qasm <source.qasm | source.dna>")
  process.exit(2)
}
const result = compileSource(readFileSync(process.argv[2], "utf8"))
const { ok, language, diagnostics, sourceSha256, qasmSha256, metrics, numQubits } = result
console.log(JSON.stringify({ ok, language, diagnostics, sourceSha256, qasmSha256, metrics, numQubits }, null, 2))
if (!ok) process.exitCode = 1
