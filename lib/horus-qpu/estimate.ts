/** BlueQubit SDK 0.20.0b1 estimate protocol. This module has no dispatch path. */
import { createHash } from "node:crypto"
import { deflateSync, inflateSync } from "node:zlib"
import { jcsSha256Hex, parseJsonStrict } from "../osiris/jcs.ts"
import catalog from "./catalog.json" with { type: "json" }
import qpy from "./qpy.json" with { type: "json" }

export const CANONICAL = "https://www.quantumagentlab.com"
export const PLAN = "56d966b9299c39d9f2b8cee790f592b783480432898c694bc1ea39b84d09e2a3"
export type Panel = "both" | "spreading" | "torus"
export type Preset = "historical" | "single" | "qualified"
export type Scope = { orgId: string; workspaceId: string }
type Row = Record<string, unknown>
const fail = (): never => { throw new Error("Estimate unavailable") }
const object = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Row : fail()

function inputs(panel: Panel) {
  if (catalog.planSha256 !== PLAN || catalog.cases.length !== 22 || qpy.length !== 22) fail()
  const cases = catalog.cases.filter(c => panel === "both" || c.study === panel)
  if (new Set(cases.map(c => c.id)).size !== (panel === "both" ? 22 : 11)) fail()
  return cases.map(item => {
    const encoded = qpy.find(x => x.id === item.id)
    if (!encoded || encoded.qasmSha256 !== item.qasmSha256) return fail()
    const raw = inflateSync(Buffer.from(encoded.qpyDeflate, "base64"), {maxOutputLength: 128 * 1024})
    if (createHash("sha256").update(raw).digest("hex") !== encoded.qpySha256) fail()
    return { item, encoded: { circuit_type: "Qiskit", circuit: raw.toString("base64") } }
  })
}

async function bounded(input: Request | Response, limit: number) {
  if (Number(input.headers.get("content-length")) > limit || !input.body) return fail()
  const reader = input.body.getReader()
  const decoder = new TextDecoder("utf-8", {fatal:true})
  let raw = "", size = 0
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    size += chunk.value.byteLength
    if (size > limit) { await reader.cancel(); return fail() }
    raw += decoder.decode(chunk.value, {stream:true})
  }
  return object(parseJsonStrict(raw + decoder.decode(), {maxBytes:limit,maxDepth:12}))
}

export async function estimatePanel(panel: Panel, preset: Preset, key: string, send: typeof fetch = fetch) {
  if (!["historical","single","qualified"].includes(preset) || !["spreading","torus","both"].includes(panel)) fail()
  if (!/^[!-~]{8,4096}$/.test(key)) fail()
  const shots = preset === "historical" ? 1000 : 4096
  const trials = preset === "qualified" ? 5 : 1
  const cases = inputs(panel)
  // Match the provider's deflate stream and content-encoding convention. All
  // fields and circuits come from the server. No browser options are spread here.
  const bytes = deflateSync(JSON.stringify({
    estimate_only: true, circuit: cases.map(c => c.encoded), job_name: null, device: "quantum",
    shots, asynchronous: false, tags: null, force_run: false,
  }))
  const res = await send("https://app.bluequbit.io/api/v1/jobs", {
    method:"POST", cache:"no-store", redirect:"error", signal:AbortSignal.timeout(35000),
    headers: { Authorization:"SDK " + key, "Content-Encoding":"gzip", "User-Agent":"BlueQubit SDK 0.20.0b1" },
    body:new Uint8Array(bytes),
  })
  if (!res.ok) return fail()
  const {data} = await bounded(res, 2 * 1024 * 1024)
  if (!Array.isArray(data) || data.length !== cases.length) return fail()
  const prices = cases.map(({item,encoded},i) => {
    const v = object(data[i])
    const price = v.estimated_cost
    if (v.device !== "quantum" || v.num_qubits !== item.width || v.error_message || v.job_id ||
        v.qc !== encoded.circuit || (v.warning_message && v.warning_message !== "This is just an estimate; the actual runtime may be less or more.") ||
        (v.shots !== undefined && v.shots !== shots) ||
        typeof price !== "number" || !Number.isSafeInteger(price) || price <= 0 || price > 1_000_000) return fail()
    return {id:item.id, study:item.study, qasmSha256:item.qasmSha256, cents:price}
  })
  const singlePassCents = prices.reduce((s,p) => s+p.cents,0)
  const quote = { version:1, provider:"BlueQubit", device:"quantum", planSha256:PLAN, panel, preset, shots,
    trials, currency:"USD", prices, singlePassCents, projectedCents:singlePassCents*trials,
    jobs:cases.length*trials, totalShots:cases.length*trials*shots, checkedAt:new Date().toISOString(),
    providerWarnings:data.some(v=>Boolean(v.warning_message)), dispatchAllowed:false, reason:"ANOM-UNKNOWN-BACKEND" }
  return {...quote, quoteSha256:jcsSha256Hex(quote)}
}

const uuid = (v:unknown): v is string => typeof v==="string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)
const reply = (body: Row, status:number) => Response.json(body, {status,headers:{
  "Cache-Control":"private, no-store, max-age=0", "X-Content-Type-Options":"nosniff", "Vary":"Cookie",
}})
const pending = new Map<string,number>()
export async function quoteRequest(req: Request, actor: (org:string, workspace:string)=>Promise<string|null>, send:typeof fetch=fetch) {
  const url = new URL(req.url)
  if (req.method !== "POST" || url.origin !== CANONICAL || url.search ||
      req.headers.get("origin") !== CANONICAL || req.headers.has("authorization") ||
      (req.headers.has("sec-fetch-site") && req.headers.get("sec-fetch-site")!=="same-origin") ||
      req.headers.get("content-type")?.split(";")[0] !== "application/json") return reply({code:"FORBIDDEN"},403)
  let row:Row
  try { row=await bounded(req,6144) } catch { return reply({code:"INVALID_REQUEST"},400) }
  const {orgId,workspaceId,panel,preset,apiKey} = row
  if (Object.keys(row).sort().join(",")!=="apiKey,orgId,panel,preset,workspaceId" ||
      !uuid(orgId) || !uuid(workspaceId) || typeof apiKey!=="string" || !/^[!-~]{8,4096}$/.test(apiKey) ||
      (panel!=="both" && panel!=="spreading" && panel!=="torus") ||
      (preset!=="historical" && preset!=="single" && preset!=="qualified")) return reply({code:"INVALID_REQUEST"},400)
  let user:string|null
  try { user=await actor(orgId, workspaceId) } catch { return reply({code:"FORBIDDEN"},403) }
  if (!user) return reply({code:"UNAUTHORIZED"},401)
  // Local burst suppression only. No retries or chargeable actions in this API.
  const now=Date.now()
  for (const [k,t] of pending) if (t<=now) pending.delete(k)
  if (pending.has(user) || pending.size>=500) return reply({code:"WAIT"},429)
  pending.set(user,now+40000)
  try {
    const quote=await estimatePanel(panel,preset,apiKey,send)
    return reply({quote},200)
  } catch {
    return reply({code:"QUOTE_UNAVAILABLE"},502)
  } finally {
    pending.set(user,Date.now()+3000)
  }
}
