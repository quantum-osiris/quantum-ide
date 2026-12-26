import "server-only"
import { copilotScope } from "../neon/copilot-scope"
import { neonSessionUser } from "../neon/horus-identity"
import { StorageError, transact, type Principal } from "../neon/database"
import { workerQuery } from "../neon/worker"
import { GatewayError, type Gateway } from "./gateway"

export function neonGateway(request: Request, worker: boolean): Gateway {
  let principal: Principal | undefined
  const enabled = process.env.QAL_BLUEQUBIT_ENABLED === "1" &&
    !!(worker ? process.env.NEON_BLUEQUBIT_WORKER_DATABASE_URL : process.env.NEON_DATABASE_URL)
  return {
    enabled, origin: process.env.QAL_BLUEQUBIT_ORIGIN ?? "",
    master: process.env.QAL_BLUEQUBIT_VAULT_KEY ?? "",
    workerSecret: process.env.QAL_BLUEQUBIT_WORKER_SECRET ?? "",
    async actor(orgId, workspaceId) {
      if (worker) throw new GatewayError("FORBIDDEN")
      try {
        const user = await neonSessionUser(request)
        const { actor } = await copilotScope(user.id, { orgId, workspaceId, write: true })
        principal = actor
        return user.id
      } catch (error) {
        if (error instanceof StorageError && error.status === 401) return null
        throw new GatewayError(error instanceof StorageError && error.status < 500 ? "FORBIDDEN" : "UNAVAILABLE")
      }
    },
    async rpc(action, data) {
      if (!enabled) throw new GatewayError("DISABLED")
      if (!worker && (!principal || principal.userId !== data.userId)) throw new GatewayError("FORBIDDEN")
      const params = [action, JSON.stringify(data)]
      try {
        const rows = worker
          ? await workerQuery("bluequbit", "select qal.bluequbit_worker($1,$2::jsonb) as payload", params)
          : await transact(principal!, async tx =>
              (await tx.query("select qal.bluequbit_personal($1,$2::jsonb) as payload", params)).rows)
        return rows[0]?.payload
      } catch (error) {
        throw new GatewayError(error instanceof Error ? error.message : "UNAVAILABLE")
      }
    },
  }
}
