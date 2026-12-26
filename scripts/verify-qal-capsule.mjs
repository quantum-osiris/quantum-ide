import { readFileSync, statSync } from "node:fs"
import { verifyReplicationCapsule } from "../lib/quantum/replication-capsule.ts"

const [, , file, digest] = process.argv
try {
  if (!file || process.argv.length > 4 || (digest && !/^[0-9a-f]{64}$/.test(digest))) {
    throw Error("Usage: node scripts/verify-qal-capsule.mjs file.qal.zip [receipt-sha256]")
  }
  const stat = statSync(file)
  if (!stat.isFile() || stat.size > 16*1024*1024) throw Error("Choose a capsule up to 16 MiB.")
  const result = await verifyReplicationCapsule(readFileSync(file), digest)
  console.log(JSON.stringify({ integrity: "VERIFIED", pinnedReceipt: !!digest, ...result }))
} catch {
  console.error("QAL verification failed. Check the ZIP, saved digest and Node Web Crypto support.")
  process.exitCode = 1
}
