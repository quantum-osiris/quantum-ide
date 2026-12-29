import "server-only"
import type { NeonSpendLedger } from "../osiris/neon-gateway.ts"
import { transact, type Principal } from "./database.ts"

/** The daily cap ledger (migration 017), as the signed-in member of one organization. */
export function neonSpendLedger(actor: Principal, orgId: string): NeonSpendLedger {
  return {
    async reserve({ model, reserveMicros, capMicros }) {
      const { rows } = await transact(actor, (tx) =>
        tx.query("select qal.reserve_ai_spend($1,$2,$3,$4) as id", [orgId, model, reserveMicros, capMicros]),
      )
      return rows[0].id
    },
    async settle(id, chargedMicros) {
      await transact(actor, (tx) => tx.query("select qal.settle_ai_spend($1,$2)", [id, chargedMicros]))
    },
  }
}
