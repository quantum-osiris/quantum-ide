import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { assistRequest } from "../lib/terminal-lab/free-assist.ts"
import { resetCircuitBreakersForTests } from "../lib/osiris/router.ts"
import { StorageError } from "../lib/neon/database.ts"

const origin = "https://www.quantumagentlab.com"
const chat = "nvidia/nemotron-3.5-lightning-free"
const coding = "recursive/flint-v1.1"
const message = { request: "Explain Pauli gates", file: null, terminalTail: "" }
const url = origin + "/api/horus/terminal/assist"
beforeEach(resetCircuitBreakersForTests)

function setup(opts = {}) {
  const calls = [], prompts = []
  let turns = 0
  const services = {
    enabled: true, token: async () => "oidc-test-only",
    async authorize() {
      return { canChat: true, reserve: async () => { turns++; return true } }
    },
    async send(url, init) {
      assert.equal(init.redirect, "error")
      assert.equal(init.cache, "no-store")
      assert.equal(new URL(url).origin, "https://ai-gateway.vercel.sh")
      calls.push(url)
      if (url.endsWith("/chat/completions")) {
        assert.equal(init.headers.Authorization, "Bearer oidc-test-only")
        const body = JSON.parse(init.body)
        prompts.push(body)
        if (opts.reply) return opts.reply(body)
        return completion({ advice: "Check the Clifford subset." })
      }
      assert.equal(init.headers.Authorization, undefined)
      if (url.endsWith("/models")) {
        const data = [coding, chat].map(id => ({ id, type: "language", pricing: { input: "0", output: "0" } }))
        return Response.json({ data: opts.models?.(data) ?? data })
      }
      const id = url.split("/models/")[1].split("/endpoints")[0]
      const endpoint = { status: 0, provider_name: id.split("/")[0], pricing: { prompt: "0", completion: "0" } }
      return Response.json({ data: { id, endpoints: opts.endpoints?.(endpoint) ?? [endpoint] } })
    },
    ...opts.services,
  }
  const run = (body = message, headers = {}, signal) => assistRequest(new Request(url, {
    method: "POST", headers: { origin, "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body), signal,
  }), services)
  return { run, calls, prompts, count: () => turns }
}
function completion(answer, usage = {}) {
  return Response.json({ usage, choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] })
}

test("free routing uses OSIRIS intent and pinned providers, excludes secrets, tools and fallbacks", async () => {
  const {run, prompts, count} = setup()
  for (const [input, model, intent] of [
    [message, chat, "quantum_reasoning"],
    [{ ...message, request: "refactor the file", file: { path: "x.py", content: "x = 3" } }, coding, "codegen_patch"],
    [{ ...message, request: "explain", file: { path: "f.qasm", content: "measure q; if (c) x q;" } }, chat, "quantum_reasoning"],
    [{ ...message, request: "find prior art" }, chat, "research_synthesis"],
  ]) {
    const result = await run(input)
    assert.equal(result.status, 200)
    assert.match(result.headers.get("cache-control"), /no-store/)
    const json = await result.json()
    assert.deepEqual(json.route, { model, intent, costUsd: 0 })
    assert.equal(json.answer.advice, "Check the Clifford subset.")
    const body = prompts.at(-1)
    assert.equal(body.model, model)
    assert.deepEqual(body.providerOptions.gateway.only, [model.split("/")[0]])
    assert.equal(body.providerOptions.gateway.models, undefined)
    assert.equal(body.tools, undefined)
    assert.deepEqual(JSON.parse(body.messages[1].content), input)
    assert.ok(!JSON.stringify(body).includes("oidc-test-only"))
  }
  assert.equal(count(), 4)
})

test("missing, ambiguous, paid or invalid pricing blocks inference before reservation", async () => {
  for (const change of [
    { models: () => [] }, { models: m => m.concat(m) },
    { models: a => a.map(m => ({ ...m, pricing: { input: "0", output: "0", request: "0.001" } })) },
    { endpoints: () => [] }, { endpoints: e => [{...e, provider_name: "unrelated"}] },
    { endpoints: e => [{...e, status: 1}] },
    ...[{}, {prompt:0}, {prompt:0,completion:null}, {prompt:0,completion:""}, {prompt:0,completion:0,internal_reasoning:"0.001"},
       {prompt:"0",completion:0,extra:{}}, {prompt:"1e-500",completion:0}].map(pricing=>({endpoints:e=>[e,{...e,pricing}]})),
  ]) {
    const h=setup(change)
    assert.equal((await h.run()).status,503)
    assert.equal(h.prompts.length,0)
    assert.equal(h.count(),0)
  }
})

test("only another re-priced free model can retry transient errors, breaker skips failed route",async()=>{
  const h=setup({reply:b=>b.model===chat?new Response("sensitive error",{status:429}):completion({command:"pwd"})})
  assert.deepEqual((await (await h.run()).json()).answer,{command:"pwd"})
  assert.deepEqual(h.prompts.map(p=>p.model),[chat,coding])
  assert.equal(h.count(),1)
  assert.equal(h.calls.filter(c=>c.endsWith("/models")).length,2)
  await h.run()
  assert.deepEqual(h.prompts.map(p=>p.model),[chat,coding,coding])
})

test("origin, session, write permission, cloud policy, quota and cancellation gate all generation",async()=>{
  for (const [services,status] of [
    [{enabled:false},503],[{token:async()=>""},503],
    [{authorize:async()=>{throw new StorageError("UNAUTHORIZED",401)}},401],
    [{authorize:async()=>({canChat:false})},403],
    [{authorize:async()=>({canChat:true,reserve:async()=>false})},429],
  ]) {
    const h=setup({services})
    assert.equal((await h.run()).status,status)
    assert.equal(h.prompts.length,0)
    if(status!==429) assert.equal(h.calls.length,0)
  }
  const h=setup()
  assert.equal((await h.run(message,{origin:"https://unrelated.example"})).status,403)
  assert.equal((await h.run(message,{},AbortSignal.abort())).status,503)
  assert.equal(h.calls.length,0)
})

test("prevent prompt smuggling, credentials, caller-selected models and arbitrary routes",async()=>{
  const h=setup()
  for(const fields of [{request:" "},{request:"api_key=test"},{request:"x".repeat(3001)},{terminalTail:"password=demo"},
    {file:{path:"../../secret",content:"hi"}},{file:{path:"q.py",content:"Bearer fake"}},{file:{path:"q.py",content:"x",other:true}},
    {model:"google/paid"},{tools:[]},{token:"user"},{providerOptions:{}}]){
    assert.equal((await h.run({...message,...fields})).status,400)
  }
  assert.equal((await h.run('{"request":"x","request":"y","file":null,"terminalTail":""}')).status,400)
  assert.equal(h.calls.length,0)
})

test("no retry after billing, invalid JSON answer, reported cost or unsafe file",async()=>{
  for(const reply of [
    ()=>new Response("do not leak",{status:402}),()=>completion({advice:"do not leak"},{cost:1}),
    ()=>completion({advice:"do not leak",command:"pwd"}),()=>completion({files:[{path:"../x.py",content:"do not leak"}]}),
    ()=>completion({command:"echo api_key=do_not_leak"}),()=>completion({advice:"do not leak",tools:[]}),
    ()=>Response.json({choices:[{finish_reason:"stop",message:{content:'{"advice":"do not leak","advice":"y"}'}}]}),
  ]){
    resetCircuitBreakersForTests()
    const h=setup({reply})
    const response=await h.run()
    assert.equal(response.status,503)
    assert.equal(h.prompts.length,1)
    assert.deepEqual(await response.json(),{error:"FREE_ROUTE_UNAVAILABLE"})
  }
})
