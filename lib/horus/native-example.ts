import { jcsCanonicalize } from "../osiris/jcs.ts"
import { nativeReceipt, refinementResult, type NativeRequest, type NativeResult } from "./native-contract.ts"
import type { NoisyPreset } from "./native-experiments.ts"

// Read-only example. No compiler request, quota reservation, or chat turn.
export async function refinementExample(noiseKey: NoisyPreset): Promise<NativeResult> {
  const { referenceCounts } = await import("./native-example-counts.ts")
  const sample = referenceCounts[noiseKey]
  const input: NativeRequest = { mode: "refine", noiseKey, seed: 42, shots: 16384, source: "" }
  const result = refinementResult(input, sample.pilot, sample.fresh)
  const receipt = await nativeReceipt(input, result)
  if (receipt.sha256 !== sample.receipt) throw Error("Stored example no longer matches the native run.")
  return { ...result, receiptSha256: receipt.sha256, files: { ...result.files, "receipt.json": jcsCanonicalize(receipt) } }
}
