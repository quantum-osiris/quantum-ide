import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { buildPcidV2StagingPackage, PCID_BACKENDS } from "../lib/osiris/pcid-staging.ts"
import { buildHashLockedCliCommand, HARDWARE_TARGET_BACKENDS } from "../lib/workbench/preflight-readiness.ts"

const input = {
  sourceSha256: "a".repeat(64),
  qasmSha256: "b".repeat(64),
  numQubits: 5,
  isaDepth: 23,
  twoQubitGates: 8,
  ddArm: "none",
  hybridOutlierVeto: false,
}

const command = (backend) => buildHashLockedCliCommand({
  backend, filename: "a.dna", shots: 1024, sourceSha256: input.sourceSha256,
})

test("staging and hash-locked CLI reject retired aliases and malformed targets without a fallback", () => {
  for (const backend of [
    "H2-1", "h2_1", "H2-1SC", "H2-1E", "Helios-1", "helios_1", "quantinuum_h2",
    "quantinuum_h2_1", "quantinuum_helios", "quantinuum", "qccd", "H2-1\n", " ibm_fez",
    "ibm_fez\n", "ibm_fez --backend h2_1", "__proto__", "constructor", "toString", "",
    null, undefined, ["ibm_fez"], { toString: () => "ibm_fez" },
  ]) {
    assert.throws(() => buildPcidV2StagingPackage({ ...input, backend }), /Unsupported PCID backend/)
    assert.throws(() => command(backend), /Unsupported hardware backend/)
  }
  assert.throws(() => buildHashLockedCliCommand({
    backend: "ibm_fez", filename: "a.dna", shots: 1024, sourceSha256: input.sourceSha256 + " --backend h2_1",
  }), /SHA-256/)
})

test("every selectable target preserves the requested backend in exported commands and manifests", () => {
  const targets = new Map([
    ["ibm_fez", "ibm_fez"],
    ["ibm_marrakesh", "ibm_marrakesh"],
    ["ibm_kingston", "ibm_kingston"],
    ["Forte Enterprise", "ionq_forte"],
    ["BlueQubit QPU", "bluequbit_qpu"],
  ])
  const simulator = "BlueQubit GPU MPS / Pauli-Path"
  assert.deepEqual(new Set(PCID_BACKENDS), new Set([...targets.keys(), simulator]))
  assert.throws(() => buildPcidV2StagingPackage({ ...input, backend: simulator }), /simulation-only/)
  for (const [backend, cliId] of targets) {
    const pkg = buildPcidV2StagingPackage({ ...input, backend })
    assert.equal(pkg.manifest.backend, backend)
    assert.equal(pkg.manifest.dispatch_state, "NOT_DISPATCHED")
    assert.ok(pkg.cliCommand.includes(`--backend ${cliId} `))
  }
  assert.deepEqual(HARDWARE_TARGET_BACKENDS.map((b) => b.id), ["ibm_fez", "ibm_kingston"])
  for (const { id } of HARDWARE_TARGET_BACKENDS) assert.ok(command(id).includes(`--backend ${id} `))
  for (const other of ["ibm_marrakesh", "Forte Enterprise", "BlueQubit QPU", simulator]) {
    assert.throws(() => command(other), /Unsupported hardware backend/)
  }
})

test("workbench uses the staging catalog directly and labels QCCD costs as offline estimates", () => {
  const read = (file) => readFileSync(new URL(`../components/workbench/${file}.tsx`, import.meta.url), "utf8")
  const drawer = read("hardware-staging-drawer")
  const workbench = read("osiris-ide-workbench")
  const modal = read("run-in-cli-modal")
  for (const content of [drawer, workbench, modal]) {
    assert.doesNotMatch(content, /quantinuum|helios[-_]1|h2[-_]1/i)
  }
  assert.doesNotMatch(drawer, /\?\?\s*TARGETS\[0\]|\?\?\s*"osiris qpu deploy/)
  assert.match(drawer, /PCID_TARGETS\.map/)
  assert.match(workbench, /initialBackend=\{selectedHardwareBackend\}/)
  assert.match(workbench, /selectedBackend=\{selectedHardwareBackend\}/)
  assert.match(workbench, /QCCD[^\n]+offline/i)
})
