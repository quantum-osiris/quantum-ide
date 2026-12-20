// QAL-UX-001 (audit 2026-12-20): simulator results must not be labelled as a bare "MEASURED".
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "..")
const badge = readFileSync(path.join(ROOT, "components/workbench/evidence-badge.tsx"), "utf8")

test("QAL-UX-001 the MEASURED evidence badge reads SIMULATOR_MEASURED", () => {
  assert.match(badge, /MEASURED:\s*"SIMULATOR_MEASURED"/)
  assert.doesNotMatch(badge, /MEASURED:\s*"MEASURED"/)
})
