import { hasUnpairedSurrogate, jcsCanonicalize, jcsSha256Hex, parseJsonStrict } from "../osiris/jcs.ts"
import { sha256Hex, type SimulationResult } from "./engine.ts"
import { computeLegacyV1OutputSha256, computeLegacyV1ReceiptSha256 } from "./evidence-receipt.ts"
import { searchPassOrderings } from "./optimizer.ts"
import { circuitQuantikz, circuitSvg } from "./publication-diagram.ts"
import { packCapsule, unpackCapsule } from "./capsule-zip.ts"

const utf8 = new TextEncoder()
const schema = "qal.replication.v1"
const publicInfo = {
  schema, canonicalization: "RFC-8785-JCS", digest: "SHA-256", evidence: "[SIM]", hardware: false,
  signatureAlgorithm: "Ed25519", signer: "LOCAL_EPHEMERAL", scientificValidity: "NOT_ESTABLISHED_BY_RECEIPT",
}
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,"0")).join("")

function bytes(value: string, length: number) {
  if (typeof value !== "string" || value.length !== length * 2 || !/^[0-9a-f]+$/.test(value)) throw Error("Malformed capsule signature.")
  return Uint8Array.from(value.match(/../g)!, v => Number.parseInt(v, 16))
}

// Domain-separated tree. Each leaf commits to the name, UTF-8 length and exact file bytes.
// A lone rightmost child is duplicated. The entire manifest is signed, including the leaf count.
function manifest(files: Record<string,string>) {
  const entries = Object.keys(files).sort().map(name => ({
    name, bytes: utf8.encode(files[name]).length, sha256: sha256Hex(files[name]),
  }))
  let layer = entries.map(entry => jcsSha256Hex(["qal.file.v1", entry]))
  while (layer.length > 1) {
    const parents = []
    for (let i = 0; i < layer.length; i += 2) {
      parents.push(jcsSha256Hex(["qal.node.v1", layer[i], layer[i+1] ?? layer[i]]))
    }
    layer = parents
  }
  return { entries, merkleRoot: layer[0] }
}

function optimized(source: string, {compile}: SimulationResult) {
  // The optimizer's simplified circuit IR cannot express timing or every classical copy.
  // Preserve these exactly. Never publish an unverified rewrite as the measured circuit.
  if (!compile.schedule && !compile.metrics.hasMidCircuitMeasurement && !compile.metrics.resets &&
      !compile.hasClassicalFeedForward && compile.numQubits <= 8 && compile.gates.length <= 400) {
    const proof = searchPassOrderings(source)
    if (proof.ok && proof.best && proof.equivalence?.classification === "UNITARY_EQUIVALENT") {
      return { qasm: proof.best.qasm, passes: proof.best.passes, verification: proof.equivalence.classification }
    }
  }
  return { qasm: compile.openqasm3, passes: [], verification: "ORIGINAL_RETAINED" }
}

export function checkSimulation(sim: SimulationResult) {
  const { compile, counts, shots, seed, noise, receipt } = sim
  const pairs = Object.entries(counts)
  if (!sim.ok || sim.status !== "COMPLETED" || !compile.ok || !receipt ||
      receipt.hardware !== false || receipt.evidence_class !== "SIMULATED" ||
      !Number.isSafeInteger(shots) || shots < 1 ||
      pairs.some(([b,n]) => b.length !== compile.numQubits || !/^[01]+$/.test(b) || !Number.isSafeInteger(n) || n < 0) ||
      pairs.reduce((s,[,n]) => s + n, 0) !== shots ||
      compile.qasmSha256 !== sha256Hex(compile.openqasm3) || receipt.source_sha256 !== compile.sourceSha256 ||
      receipt.qasm_sha256 !== compile.qasmSha256 || receipt.shots !== shots || receipt.seed !== seed ||
      jcsCanonicalize(receipt.noise) !== jcsCanonicalize(noise) ||
      receipt.output_sha256 !== computeLegacyV1OutputSha256(counts, shots, seed, noise, compile.numQubits, compile.qasmSha256) ||
      receipt.receipt_sha256 !== computeLegacyV1ReceiptSha256(receipt)) {
    throw Error("The simulation receipt and counts do not match. Run this circuit again.")
  }
  return receipt
}

export async function buildReplicationCapsule(source: string, sim: SimulationResult, creator: string) {
  const run = checkSimulation(sim)
  if (hasUnpairedSurrogate(source) || sha256Hex(source) !== run.source_sha256) throw Error("Source changed. Run this circuit again.")
  if (!creator.trim() || creator.length > 120 || /[\p{Cc}\p{Cf}<>]/u.test(creator) || hasUnpairedSurrogate(creator)) {
    throw Error("Enter an author or organization name up to 120 characters.")
  }
  if (!globalThis.crypto?.subtle) throw Error("Signing requires HTTPS or localhost in a browser with Web Crypto.")
  const author = creator.trim()
  const {compile, counts} = sim
  const sourceFile = compile.language === "dna-lang" ? "source.dna" : "source.qasm"
  const title = `Quantum Agent Lab simulation · ${compile.numQubits} qubits · ${run.source_sha256.slice(0,12)}`
  const description = `[SIM] Seed ${run.seed}, ${run.shots} shots. Measured on the original logical circuit in the local simulator. No hardware jobs.`
  const candidate = optimized(source, sim)
  const files = {
    [sourceFile]: source,
    "lowered.qasm": compile.openqasm3,
    "optimized.qasm": candidate.qasm,
    "circuit.svg": circuitSvg(compile),
    "circuit.tex": circuitQuantikz(compile),
    "simulation.json": jcsCanonicalize({ run, counts, bitOrder: "q[n-1]...q[0]", note: sim.scientificNote }),
    "shots.csv": "bitstring,count\n" + Object.keys(counts).sort().map(k => `${k},${counts[k]}\n`).join(""),
    "CITATION.cff": `cff-version: 1.2.0\ntype: dataset\nmessage: "Please cite this simulation dataset."\ntitle: ${JSON.stringify(title)}\nauthors:\n  - name: ${JSON.stringify(author)}\n`,
    "zenodo.json": jcsCanonicalize({metadata:{title, description, upload_type:"dataset", creators:[{name:author}]}}),
    "README.txt": [
      description,
      `Run ${sourceFile} with the engine, noise, shots and seed recorded in simulation.json.`,
      "Use scripts/verify-qal-capsule.mjs in quantum-ide to check this archive offline.",
      "CSV rows are bitstring frequencies. Load the first column as text to preserve leading zeros.",
      "The optimized circuit was not sampled. ORIGINAL_RETAINED means optimized.qasm preserves the lowered source.",
      "The diagrams omit delays and barriers. Exact angles are in lowered.qasm.",
      "Citation and Zenodo metadata are drafts. Check attribution and licensing before publication.",
      "The Ed25519 signature covers the exact canonical receipt.json bytes and its SHA-256 Merkle root.",
      "The public key is generated locally for this export. Store the receipt digest separately to detect replacement.",
      "The signature establishes archive integrity only. It cannot verify an author, provider or physical result.",
    ].join("\n") + "\n",
  }
  // Non-exportable private key. Never reuse provider credentials or sign an executor's receipt.
  const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign","verify"]) as CryptoKeyPair
  const publicKey = hex(await crypto.subtle.exportKey("raw", keys.publicKey))
  const receipt = {
    ...publicInfo, ...manifest(files), publicKey, sourceFile, sourceSha256: run.source_sha256,
    qasmSha256: run.qasm_sha256, engine: run.engine, runReceiptSha256: run.receipt_sha256,
    optimization: { passes: candidate.passes, verification: candidate.verification },
  }
  const raw = jcsCanonicalize(receipt)
  const signature = hex(await crypto.subtle.sign("Ed25519", keys.privateKey, utf8.encode(raw)))
  return {
    archive: packCapsule({...files, "receipt.json":raw, "signature.hex":signature}),
    digest: sha256Hex(raw), receipt,
  }
}

export async function verifyReplicationCapsule(archive: Uint8Array, expectedDigest?: string) {
  const { "receipt.json":raw, "signature.hex":signature, ...files } = unpackCapsule(archive)
  const digest = sha256Hex(raw)
  if (expectedDigest !== undefined && expectedDigest !== digest) throw Error("Receipt digest does not match the saved fingerprint.")
  const receipt = parseJsonStrict(raw) as Awaited<ReturnType<typeof buildReplicationCapsule>>["receipt"]
  const { sourceFile, publicKey } = receipt
  if (jcsCanonicalize(receipt) !== raw || !["source.dna","source.qasm"].includes(sourceFile) ||
      Object.keys(files).sort().join("/") !== [sourceFile,"lowered.qasm","optimized.qasm","circuit.svg","circuit.tex",
        "simulation.json","shots.csv","CITATION.cff","zenodo.json","README.txt"].sort().join("/") ||
      Object.entries(publicInfo).some(([k,v]) => receipt[k as keyof typeof publicInfo] !== v) ||
      receipt.sourceSha256 !== sha256Hex(files[sourceFile]) || receipt.qasmSha256 !== sha256Hex(files["lowered.qasm"])) {
    throw Error("Invalid QAL receipt or source binding.")
  }
  const key = await crypto.subtle.importKey("raw",bytes(publicKey,32),"Ed25519",false,["verify"])
  if (!await crypto.subtle.verify("Ed25519",key,bytes(signature,64),utf8.encode(raw))) throw Error("Invalid Ed25519 signature.")
  const checked = manifest(files)
  if (checked.merkleRoot !== receipt.merkleRoot || jcsCanonicalize(checked.entries) !== jcsCanonicalize(receipt.entries)) {
    throw Error("Merkle manifest mismatch.")
  }
  return { digest, merkleRoot: checked.merkleRoot, signer: "LOCAL_EPHEMERAL", hardware: false, evidence: "[SIM]" }
}
