/** Server request handlers. No secrets or Supabase clients at module scope.
 * The two transports are deliberately disjoint. Browser sessions never
 * authorize leases. A worker cannot select a different account or cloud ID.
 */
import { randomUUID } from "node:crypto"
import { parseJsonStrict } from "../osiris/jcs.ts"
import { constantTimeEqualString, encryptSecret, decryptSecret, secretFingerprint } from "../osiris/vault-crypto.ts"
import { prepareCircuit } from "./circuit.ts"
import { makeReceipt, type ProviderResult } from "./receipt.ts"

type Data = Record<string, unknown>
export interface Gateway {
  enabled: boolean
  origin: string
  master: string
  workerSecret: string
  actor: (orgId: string, workspaceId: string) => Promise<string | null>
  rpc: (action: string, data: Data) => Promise<unknown>
}
const messages = {
  DISABLED: "Personal cloud execution is disabled on this deployment.",
  INVALID_REQUEST: "Check the request, source and shot limit.",
  UNAUTHORIZED: "A verified session is required.",
  FORBIDDEN: "Access denied. Check your account and workspace.",
  WORKER_OFFLINE: "The CPU worker is offline. No job was sent.",
  KEY_CHANGED: "The key changed. Refresh and check the current key.",
  KEY_UNVERIFIED: "Test the current key before requesting an estimate.",
  JOB_NOT_FOUND: "The job is unavailable for this account.",
  IDEMPOTENCY_CONFLICT: "This operation already refers to a different request.",
  STALE_INPUT: "The source or settings changed. Request a new estimate.",
  PREVIEW_EXPIRED: "The estimate expired. Request a new one.",
  BUDGET_EXCEEDED: "This integration allows zero-cost runs only.",
  QUOTA_EXCEEDED: "The usage limit would be exceeded.",
  INVALID_STATE: "Refresh the job before taking another action.",
  LEASE_INVALID: "A current lease is required.",
  INVALID_RESULT: "The returned evidence did not pass validation.",
  REVIEW_REQUIRED: "Execution is uncertain. Reconcile this job before retrying.",
  UNSUPPORTED_CIRCUIT: "Use 1–12 qubits, static gates and complete terminal measurements in wire order. Timing, resets and feed-forward are unsupported.",
  UNAVAILABLE: "The personal provider service is unavailable.",
} as const
type Code = keyof typeof messages
export class GatewayError extends Error {
  readonly code: Code
  constructor(code: string) {
    super("BlueQubit request refused")
    this.code = Object.hasOwn(messages, code) ? code as Code : "UNAVAILABLE"
  }
}
function refuse(code: Code): never { throw new GatewayError(code) }
function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: {
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
  } })
}
function problem(e: unknown) {
  const code = e instanceof GatewayError ? e.code : "UNAVAILABLE"
  const codes: Partial<Record<Code,number>> = {
    UNAUTHORIZED:401, FORBIDDEN:403, JOB_NOT_FOUND:404, INVALID_REQUEST:400,
    UNSUPPORTED_CIRCUIT:422, WORKER_OFFLINE:503, DISABLED:503, UNAVAILABLE:503,
  }
  return reply({ok:false,code,error:messages[code]},codes[code] ?? 409)
}
function record(v: unknown): Data {
  if (v === null || typeof v !== "object" || Array.isArray(v)) refuse("INVALID_REQUEST")
  return v as Data
}
function exact(data: Data, fields: string) {
  const keys = fields.split(" ").filter(Boolean)
  if (Object.keys(data).length !== keys.length || keys.some(k=>!Object.hasOwn(data,k))) refuse("INVALID_REQUEST")
}
function take(data: Data, fields: string): Data {
  const out: Data = {}
  for (const k of fields.split(" ")) if (Object.hasOwn(data,k)) out[k] = data[k]
  return out
}
function str(x: unknown, regex: RegExp): string {
  if (typeof x !== "string" || !regex.test(x)) refuse("INVALID_REQUEST")
  return x
}
const uuid = (x: unknown) => str(x,/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)
const digest = (x: unknown) => str(x,/^[a-f0-9]{64}$/)
const providerId = (x: unknown) => str(x,/^[A-Za-z0-9._:-]{1,160}$/)
const keyText = (x:unknown) => str(x,/^[!-~]{8,4096}$/)
function shots(x:unknown): number {
  if(typeof x !== "number" || !Number.isSafeInteger(x) || x < 1 || x > 4096) refuse("INVALID_REQUEST")
  return x
}
async function read(request:Request) {
  if(request.method!=="POST" || request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json" ||
      request.headers.has("content-encoding") || new URL(request.url).search) refuse("INVALID_REQUEST")
  const limit=128*1024
  if(Number(request.headers.get("content-length"))>limit || !request.body) refuse("INVALID_REQUEST")
  const reader=request.body.getReader()
  try {
    let size=0, raw=""
    const decoder=new TextDecoder("utf-8",{fatal:true})
    while(true) {
      const {value,done}=await reader.read()
      if(done) break
      size+=value.byteLength
      if(size>limit) { await reader.cancel(); refuse("INVALID_REQUEST") }
      raw+=decoder.decode(value,{stream:true})
    }
    return record(parseJsonStrict(raw+decoder.decode(),{maxBytes:limit,maxDepth:10}))
  } catch { refuse("INVALID_REQUEST") }
  finally { reader.releaseLock() }
}
function enabled(g:Gateway) {
  return g.enabled && /^https:\/\/[^/]+$/.test(g.origin) && /^[a-f0-9]{64}$/i.test(g.master) &&
    /^[!-~]{32,512}$/.test(g.workerSecret) && !constantTimeEqualString(g.master,g.workerSecret)
}
function checkOrigin(req:Request, g:Gateway) {
  const url=new URL(req.url)
  const host=req.headers.get("host")
  if (url.origin!==g.origin || url.protocol!=="https:" || (host && host!==url.host)) refuse("FORBIDDEN")
}
function validateResult(input:unknown, expectedTag:string):ProviderResult {
  const r=record(input)
  exact(r,"providerJobId device shots counts runtimeSeconds costUsd tag submittedSha256")
  const n=shots(r.shots)
  if(r.device!=="cpu" || r.costUsd!==0 || r.tag!==expectedTag ||
    !(r.runtimeSeconds===null || (typeof r.runtimeSeconds==="number" && Number.isFinite(r.runtimeSeconds) && r.runtimeSeconds>=0))) refuse("INVALID_RESULT")
  const counts=record(r.counts)
  const width=Object.keys(counts)[0]?.length
  let total=0
  for (const [bits,count] of Object.entries(counts)) {
    if (!/^[01]{1,12}$/.test(bits) || bits.length!==width || typeof count!=="number" || !Number.isSafeInteger(count) || count<0 || count>n) refuse("INVALID_RESULT")
    total+=count
  }
  if(total!==n) refuse("INVALID_RESULT")
  providerId(r.providerJobId)
  digest(r.submittedSha256)
  return r as ProviderResult
}
function publicView(payload: unknown) {
  const value=record(payload)
  const credential=value.credential ? take(record(value.credential),"label version fingerprint verifiedAt") : null
  if (!Array.isArray(value.jobs)) refuse("UNAVAILABLE")
  const jobs=value.jobs.map((item:unknown)=>{
    const j=record(item)
    const safe=take(j,"id kind status credentialVersion createdAt projectId sourceSha256 shots qubits estimatedCostUsd expiresAt providerJobId tag approvalId")
    if(typeof j.error==="string") safe.error=/^[A-Z_]{1,48}$/.test(j.error)?j.error:"PROVIDER_ERROR"
    if(j.status==="completed") {
      const result=validateResult(j.result,uuid(j.id))
      if(result.providerJobId!==j.providerJobId || result.shots!==j.shots || Object.keys(result.counts)[0].length!==j.qubits) refuse("INVALID_RESULT")
      safe.result=result
    }
    return safe
  })
  return {ok:true,enabled:true,online:value.online===true,credential,jobs,...(value.jobId?{jobId:uuid(value.jobId)}:{})}
}

export async function webRequest(req:Request,g:Gateway) {
  try {
    const d=await read(req)
    const action=str(d.action,/^[a-z]+$/)
    if(!enabled(g)) {
      if(action==="status") return reply({ok:true,enabled:false,online:false,credential:null,jobs:[]})
      refuse("DISABLED")
    }
    checkOrigin(req,g)
    const site=req.headers.get("sec-fetch-site")
    if(req.headers.get("origin")!==g.origin || (site && site!=="same-origin") || req.headers.has("authorization")) refuse("FORBIDDEN")
    const orgId=uuid(d.orgId), workspaceId=uuid(d.workspaceId)
    const actor=await g.actor(orgId,workspaceId)
    if(!actor) refuse("UNAUTHORIZED")
    const userId=uuid(actor)
    // Optional browser precondition. It can only reject a changed session, never select an actor.
    const expected=req.headers.get("x-qal-expected-owner")
    if(expected!==null && expected!==userId) refuse("FORBIDDEN")
    const scope={userId,orgId,workspaceId}
    const fields=(keys:string)=>exact(d,"action orgId workspaceId "+keys)
    let params:Data
    switch(action) {
      case "status": fields(""); params={}; break
      case "save": {
        fields("apiKey label expectedVersion")
        const apiKey=keyText(d.apiKey)
        const label=str(d.label,/^[\p{L}\p{N} _().-]{1,80}$/u).trim()
        if(!label || label.includes(apiKey)) refuse("INVALID_REQUEST")
        const version=randomUUID()
        const encrypted=encryptSecret(JSON.stringify({provider:"bluequbit",...scope,version,apiKey}),g.master)
        params={encrypted,label,fingerprint:secretFingerprint(apiKey),version,expectedVersion:d.expectedVersion===null?null:uuid(d.expectedVersion)}
        break
      }
      case "disconnect":
        fields("credentialVersion"); params={credentialVersion:uuid(d.credentialVersion)}; break
      case "test":
        fields("credentialVersion jobId"); params={credentialVersion:uuid(d.credentialVersion),jobId:uuid(d.jobId)}; break
      case "cancel":
        fields("jobId"); params={jobId:uuid(d.jobId)}; break
      case "preview": {
        fields("jobId credentialVersion projectId source sourceSha256 shots")
        const jobId=uuid(d.jobId), sourceSha256=digest(d.sourceSha256)
        const checkedShots=shots(d.shots)
        if(typeof d.source!=="string" || d.source.includes("\0")) refuse("INVALID_REQUEST")
        let frozen
        try { frozen=prepareCircuit(d.source) } catch { refuse("UNSUPPORTED_CIRCUIT") }
        if(sourceSha256!==frozen.sourceSha256) refuse("STALE_INPUT")
        params={jobId,sourceSha256,frozen,tag:jobId,shots:checkedShots,credentialVersion:uuid(d.credentialVersion),
          projectId:d.projectId===null?null:uuid(d.projectId)}
        break
      }
      case "approve":
        fields("jobId credentialVersion shots sourceSha256 approvalId")
        params={jobId:uuid(d.jobId),credentialVersion:uuid(d.credentialVersion),shots:shots(d.shots),
          sourceSha256:digest(d.sourceSha256),approvalId:uuid(d.approvalId)}
        break
      case "receipt": {
        fields("jobId")
        const jobId=uuid(d.jobId)
        const j=record(record(await g.rpc("receipt",{...scope,jobId})).job)
        if(j.status!=="completed" || j.id!==jobId || j.tag!==jobId || j.estimatedCostUsd!==0 || typeof j.createdAt!=="string") refuse("INVALID_RESULT")
        const result=validateResult(j.result,jobId)
        const frozen=record(j.frozen)
        if (frozen.sourceSha256!==j.sourceSha256 || result.shots!==j.shots || result.providerJobId!==j.providerJobId) refuse("INVALID_RESULT")
        const receipt=makeReceipt(frozen as ReturnType<typeof prepareCircuit>,{jobId,providerJobId:result.providerJobId,
          workspaceId,credentialVersion:uuid(j.credentialVersion),shots:shots(j.shots),tag:jobId,estimatedCostUsd:0,result,createdAt:j.createdAt})
        return reply({...publicView(await g.rpc("status",scope)),receipt,jobId})
      }
      default: refuse("INVALID_REQUEST")
    }
    return reply(publicView(await g.rpc(action,{...scope,...params})))
  } catch(e) { return problem(e) }
}

/** Only this route can recover a credential. The DB authorizes the current
 * lease and key version, and the vault envelope binds the original owner. */
export async function workerRequest(req:Request,g:Gateway) {
  try {
    if(!enabled(g)) refuse("DISABLED")
    checkOrigin(req,g)
    if(req.headers.has("origin") || req.headers.has("cookie") || req.headers.has("sec-fetch-site") ||
       !constantTimeEqualString(req.headers.get("authorization")??"", "Bearer "+g.workerSecret)) refuse("UNAUTHORIZED")
    const d=await read(req)
    if(d.action==="health") {
      exact(d,"action")
      const {online}=record(await g.rpc("health",{}))
      if(typeof online!=="boolean") refuse("UNAVAILABLE")
      return reply({online})
    }
    if(d.action==="claim") {
      exact(d,"action")
      const {task}=record(await g.rpc("claim",{}))
      if(task===null) return reply({task:null})
      const t=record(task)
      uuid(t.jobId); uuid(t.leaseId)
      if(t.tag!==t.jobId || !["test","estimate","submit","poll","cancel"].includes(String(t.op))) refuse("INVALID_STATE")
      return reply({task:take(t,"jobId leaseId op tag shots ir providerJobId submittedSha256")})
    }
    const lease={jobId:uuid(d.jobId),leaseId:uuid(d.leaseId)}
    const fields=(keys:string)=>exact(d,"action jobId leaseId "+keys)
    if(d.action==="credential") {
      fields("")
      const row=record(await g.rpc("credential",lease))
      if(typeof row.encrypted!=="string" || !row.encrypted.startsWith("v1:")) refuse("KEY_CHANGED")
      const envelope=record(parseJsonStrict(decryptSecret(row.encrypted,g.master)))
      exact(envelope,"provider apiKey userId orgId workspaceId version")
      if(envelope.provider!=="bluequbit" ||
        ["userId","orgId","workspaceId","version"].some(k=>uuid(row[k])!==envelope[k])) refuse("KEY_CHANGED")
      return reply({apiKey:keyText(envelope.apiKey)})
    }
    if(d.action==="mark") {
      fields("submittedSha256")
      const v=record(await g.rpc("mark",{...lease,submittedSha256:digest(d.submittedSha256)}))
      if(v.ok!==true) refuse("LEASE_INVALID")
      return reply({ok:true})
    }
    if(d.action!=="finish") refuse("INVALID_REQUEST")
    const params:Data={...lease,outcome:d.outcome}
    switch(d.outcome) {
      case "estimated":
        fields("outcome estimatedCostUsd")
        if(d.estimatedCostUsd!==0) refuse("BUDGET_EXCEEDED")
        params.estimatedCostUsd=0
        break
      case "submitted":
        fields("outcome providerJobId")
        params.providerJobId=providerId(d.providerJobId)
        break
      case "completed":
        fields("outcome result")
        params.result=validateResult(d.result,lease.jobId)
        break
      case "review": case "failed": case "retry":
        fields("outcome error")
        params.error=str(d.error,/^[A-Z_]{1,48}$/)
        break
      case "verified": case "cancelled": case "running": fields("outcome"); break
      default: refuse("INVALID_REQUEST")
    }
    const response=record(await g.rpc("finish",params))
    if(response.ok!==true) refuse("LEASE_INVALID")
    return reply({ok:true})
  } catch(e) { return problem(e) }
}
