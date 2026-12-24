import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"
import { isPhysicalBackendId } from "../lib/bluequbit/router.ts"
import { isRetiredTarget } from "../lib/quantum/research-backends.ts"
import { normalizeAndValidateRunProvenance } from "../lib/projects/research-projects.ts"
import {
  computeCanonicalReceiptSha256, validateReceiptSubmissionIntegrity,
} from "../lib/osiris/research-execution-status.ts"

const modeled = [
  "H1-1SC", "H2-1E", "h2_1le", "H2-2E-lite", "H2.Emulator", "H1-2E", "Helios-1SC",
  "Helios-1E-lite", "H2-1E-local", "H1-1SC (local)", "QuantinuumAPIOffline", "QuantinuumAPIOffline-v2", "quantinuum_qccd_all_to_all", "Selene", "QCCD",
]
const aliases = ["quantinuum_nexus", "Quantinuum", "Nexus", "qnexus", "Helios"]
const archived = ["H2-1", "Helios-1", "H1-2"]
const supported = ["ibm_fez", "ibm_kingston", "laboratory-18"]

test("worker and browser distinguish named historical hardware from supported targets", () => {
  const ids = [...modeled, ...aliases, ...archived, ...supported]
  const expected = ids.map(id => [!supported.includes(id), archived.includes(id) || supported.includes(id)])
  const py = execFileSync("python3", ["-B", "-c", [
    "import json,sys",
    "from worker.osiris_receipt_verifier import is_retired_target,is_physical_backend_id",
    "print(json.dumps([[is_retired_target(x),is_physical_backend_id(x)] for x in json.load(sys.stdin)]))",
  ].join("\n")], { input: JSON.stringify(ids), encoding: "utf8" })
  assert.deepEqual(JSON.parse(py), expected)
  assert.deepEqual(ids.map(id => [isRetiredTarget(id), isPhysicalBackendId(id)]), expected)
})

test("emulator runs stay available for research without becoming hardware evidence", () => {
  for (const backendName of [...modeled, ...aliases]) {
    assert.throws(() => normalizeAndValidateRunProvenance({ backendName, executionClass: "PHYSICAL_QPU" }),
      { errorCode: "SIMULATOR_BACKEND_CANNOT_CLAIM_HARDWARE" })
    const result = normalizeAndValidateRunProvenance({ backendName, executionClass: "HARDWARE_EMULATOR" })
    assert.equal(result.hardware, false)
    assert.equal(result.evidenceClass, "MODELED")
  }
})

test("a top-level hardware ID cannot hide a nested emulator or syntax checker in a receipt", () => {
  for (const fields of [
    { execution_parameters: { backend_id: "Helios-1E-lite" } },
    { executor: { device_name: "H2-1E" } },
    { device: "H1-1SC" },
  ]) {
    const receiptJson = { backend: "H2-1", ...fields }
    const sub = { receiptJson, receiptSha256: computeCanonicalReceiptSha256(receiptJson),
      signatureStatus: "UNSIGNED", ledgerSequence: 0, previousEntrySha256: "0".repeat(64) }
    assert.equal(validateReceiptSubmissionIntegrity({ ...sub, evidenceClass: "HARDWARE_VERIFIED" }).code, "PROVENANCE_SPOOF_BLOCKED")
    assert.equal(validateReceiptSubmissionIntegrity({ ...sub, evidenceClass: "MODELED" }).ok, true)
  }
})

test("runtime surfaces cannot reintroduce retired account, provider or dispatch links", () => {
  for (const root of ["app", "components", "lib", "public"]) {
    for (const file of readdirSync(root, { recursive: true })) {
      if (!/\.(?:tsx?|jsx?|mjs|html?|mdx|json)$/.test(file)) continue
      const source = readFileSync(root + "/" + file, "utf8")
      assert.doesNotMatch(source, /\/ide-platform\/quantinuum|\/providers\/quantinuum|https?:\/\/(?:[\w.-]+\.)?quantinuum\.(?:com|io)|--backend\s+(?:quantinuum|helios|h[12][_.-])|Quantinuum Nexus Ready/i, file)
    }
  }
  const cards = readFileSync("components/workbench/osiris-markdown.tsx", "utf8")
  assert.match(cards, /HARDWARE_TARGET_BACKENDS\.some/)
  assert.match(cards, /available && onStageBackend/)
})
