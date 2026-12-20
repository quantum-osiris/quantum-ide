import assert from "node:assert/strict"
import test from "node:test"
import { jcsCanonicalize, jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { buildPcidV2StagingPackage } from "../lib/osiris/pcid-staging.ts"

const INPUT = {
  backend: "ibm_fez",
  sourceSha256: "a".repeat(64),
  qasmSha256: "b".repeat(64),
  numQubits: 5,
  isaDepth: 23,
  twoQubitGates: 8,
  ddArm: "staggered_xy4",
  hybridOutlierVeto: true,
}

test("pcid.v2 staging bundle is deterministic, RFC 8785 bound, and never claims execution", () => {
  const first = buildPcidV2StagingPackage(INPUT)
  const second = buildPcidV2StagingPackage(INPUT)
  assert.deepEqual(first, second)
  assert.equal(first.manifest.schema, "pcid.v2")
  assert.equal(first.manifest.execution_state, "HARDWARE_STAGED")
  assert.equal(first.manifest.dispatch_state, "NOT_DISPATCHED")
  assert.equal(first.manifestSha256, jcsSha256Hex(first.manifestBody))
  assert.equal(first.canonicalManifest, jcsCanonicalize(first.manifestBody))
  assert.deepEqual(first.manifest.pub_shot_groups, {
    data: { pubs: 40, shots_each: 4096 },
    echo_sentinels: { pubs: 2, shots_each: 512 },
  })
  assert.equal(first.totalShots, 164864)
  assert.match(first.cliCommand, /--backend ibm_fez --dd-arm staggered_xy4/)
  assert.doesNotMatch(JSON.stringify(first), /IBM_QUANTUM_TOKEN|GITHUB_TOKEN|ZENODO_TOKEN|api[_-]?key/i)
  assert.doesNotMatch(JSON.stringify(first.manifest), /QPU_VERIFIED/)
})

test("pcid.v2 builder rejects invalid digests, metrics, DD arms, and unlisted targets", () => {
  assert.throws(() => buildPcidV2StagingPackage({ ...INPUT, qasmSha256: "bad" }), /64-character SHA-256/)
  assert.throws(() => buildPcidV2StagingPackage({ ...INPUT, numQubits: 0 }), /Invalid PCID qubits/)
  assert.throws(() => buildPcidV2StagingPackage({ ...INPUT, ddArm: "xy8" }), /dynamical-decoupling/)
  assert.throws(() => buildPcidV2StagingPackage({ ...INPUT, backend: "remote-qpu" }), /Unsupported PCID backend/)
  assert.throws(() => buildPcidV2StagingPackage({ ...INPUT, backend: "BlueQubit GPU MPS / Pauli-Path" }), /simulation-only/)
})
