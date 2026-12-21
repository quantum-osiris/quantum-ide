import { analyze, IDS } from "./analysis.ts"
import { jcsSha256Hex, parseJsonStrict } from "../osiris/jcs.ts"
import { programs as plan } from "./programs.ts"

/** Local analysis only. A digest check cannot authenticate the provider. */
export function readPilot(text: string) {
  const p = parseJsonStrict(text,{maxDepth:6,maxBytes:65536}) as {
    schema: string; planSha256:string; shotsPerCase:number; device:string; provider:string
    counts: Record<string,Record<string,number>>; qasmSha256: Record<string,string>; sha256:string
  }
  const {sha256,...payload} = p
  if (Object.keys(p).sort().join(",") !== "counts,device,planSha256,provider,qasmSha256,schema,sha256,shotsPerCase" ||
    p.schema!=="horus.dark-port.personal.v1" || p.planSha256!==plan.planSha256 ||
    p.shotsPerCase!==plan.shots || p.provider!=="BlueQubit" || p.device!=="quantum" ||
    sha256!==jcsSha256Hex(payload) || Object.keys(p.qasmSha256).length!==IDS.length ||
    plan.cases.some(c=>p.qasmSha256[c.id]!==c.qasmSha256)) throw Error("Invalid pilot input")
  return {sha256, statistics:analyze(p.counts,p.shotsPerCase), counts:p.counts}
}
