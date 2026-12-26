import "server-only"
import { identityBackend } from "../neon/identity"
import { neonGateway } from "./neon"
import { createClient } from "@supabase/supabase-js"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { workspaceConfig } from "@/lib/osiris-hosted-workspace/config"
import { evaluateSsoSessionPolicy, extractJwtAmrMethods } from "@/lib/osiris/sso-enforcement"
import { GatewayError, type Gateway } from "./gateway"

async function actor(orgId:string,workspaceId:string) {
  const client=await workspaceClient({writable:true})
  if (!client) return null
  const {data:{session},error:sessionError}=await client.auth.getSession()
  if (sessionError || !session?.access_token) return null
  // Verify the same access token whose SSO methods are inspected below.
  const {data:{user},error}=await client.auth.getUser(session.access_token)
  if (error || !user) return null
  const [org,workspace,member]=await Promise.all([
    client.from("organizations").select("id,sso_enforced").eq("id",orgId).single(),
    client.from("workspaces").select("id").eq("id",workspaceId).eq("org_id",orgId).single(),
    client.from("organization_members").select("user_id").eq("org_id",orgId).eq("user_id",user.id).single(),
  ])
  if (org.error || workspace.error || member.error || !workspace.data || !member.data ||
      typeof org.data?.sso_enforced!=="boolean") throw new GatewayError("FORBIDDEN")
  const decision=evaluateSsoSessionPolicy({
    ssoEnforced:org.data.sso_enforced,ssoProviderDomain:null,ssoIdpMetadataUrl:null,
  },extractJwtAmrMethods(session.access_token))
  if(!decision.allowed) throw new GatewayError("FORBIDDEN")
  return user.id
}

// Neither the browser session nor the worker receives the privileged DB key.
// A service client with no cookie adapter is created per RPC.
export function gateway(request: Request, worker = false): Gateway {
  if (identityBackend() === "neon") return neonGateway(request, worker)
  const config=workspaceConfig()
  const service=process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  const origin=process.env.QAL_BLUEQUBIT_ORIGIN ?? ""
  const master=process.env.QAL_BLUEQUBIT_VAULT_KEY ?? ""
  const workerSecret=process.env.QAL_BLUEQUBIT_WORKER_SECRET ?? ""
  const enabled=process.env.QAL_BLUEQUBIT_ENABLED==="1" && !!service && !!config &&
    config.url.startsWith("https://") && service!==workerSecret && service!==master
  return {
    enabled,origin,master,workerSecret,actor,
    async rpc(action, data) {
      if(!enabled || !config || !service) throw new GatewayError("DISABLED")
      const client=createClient(config.url,service,{auth:{
        persistSession:false,autoRefreshToken:false,detectSessionInUrl:false,
      }})
      const {data:response,error}=await client.rpc("qal_bluequbit",{p_action:action,p_data:data})
      if(error) throw new GatewayError(error.message)
      return response
    },
  }
}
