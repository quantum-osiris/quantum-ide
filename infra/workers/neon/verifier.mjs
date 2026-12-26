// Sign only post-cutover simulated records whose output can be reconstructed.
// The signature attests digest parity, not physical execution or model quality.
import { verifyNeonBatch } from "../../../scripts/osiris-verification.mjs"

export async function tick(db) {
  await db.query("begin")
  try {
    await db.query("set local role qal_verifier")
    await db.query("set local statement_timeout='10s'")
    await db.query("set local idle_in_transaction_session_timeout='15s'")
    const stats = await verifyNeonBatch(db, process.env.OSIRIS_VERIFIER_HMAC_SECRET,
      "qal-neon-verifier/1", process.env.OSIRIS_VERIFIER_NOT_BEFORE)
    if ((await db.query("commit")).command !== "COMMIT") throw new Error("Verifier commit failed")
    return stats
  } catch {
    await db.query("rollback").catch(() => {})
    throw new Error("Verifier transaction failed")
  }
}
