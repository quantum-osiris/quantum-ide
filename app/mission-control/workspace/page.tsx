import { identityBackend } from "@/lib/neon/identity"
import { transact } from "@/lib/neon/database"
import { missionSession } from "@/lib/neon/mission-session"
import Link from "next/link"
import { recordedInputHashes } from "@/lib/osiris/run-identity"
import { redirect } from "next/navigation"
import {
  ArrowRight,
  Bot,
  Cpu,
  FileCode2,
  GitBranch,
  LogOut,
  Settings,
  ShieldCheck,
  Terminal,
} from "lucide-react"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { ensureUserWorkspaceProvisioned } from "@/lib/osiris/onboarding-server"
import { VAULT_PROVIDER_IDS } from "@/lib/osiris/oauth-providers"
import { signOut } from "./actions"

export const dynamic = "force-dynamic"
export const metadata = {
  title: "Workspace Hub",
  description: "Manage your Quantum Agent Lab cloud circuits, CLI audit runs, quotas, and integrations.",
}

async function legacyWorkspace() {
  const client = await workspaceClient({ writable: true })
  if (!client) redirect("/auth?error=workspace_unconfigured")

  const {
    data: { user },
    error: authError,
  } = await client.auth.getUser()
  if (authError || !user) redirect("/auth?next=%2Fmission-control%2Fworkspace")

  let orgId = ""
  let workspaceId = ""
  try {
    const provisioned = await ensureUserWorkspaceProvisioned(client, {
      id: user.id,
      email: user.email,
    })
    orgId = provisioned.orgId
    workspaceId = provisioned.workspaceId
  } catch {
    const { data: mem } = await client
      .from("organization_members")
      .select("org_id")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle()
    orgId = mem?.org_id ? String(mem.org_id) : ""
  }

  const [orgRes, projectsRes, runsRes, dispRes, secretsRes] = orgId
    ? await Promise.all([
        client
          .from("organizations")
          .select("id, name, slug, plan_tier, monthly_shot_quota, monthly_token_quota")
          .eq("id", orgId)
          .maybeSingle(),
        client
          .from("projects")
          .select("id, name, description, language, updated_at")
          .eq("org_id", orgId)
          .eq("archived", false)
          .order("updated_at", { ascending: false })
          .limit(20),
        client
          .from("cli_runs")
          .select("id, command, args, exit_code, evidence_class, shots_used, artifact_sha256, stdout_excerpt, created_at")
          .eq("org_id", orgId)
          .order("created_at", { ascending: false })
          .limit(10),
        client
          .from("osiris_dispositions")
          .select("id, decision, reason, receipt_hash, created_at")
          .eq("org_id", orgId)
          .order("created_at", { ascending: false })
          .limit(8),
        client
          .from("tenant_provider_secrets")
          .select("provider, label")
          .eq("org_id", orgId)
          .in("provider", VAULT_PROVIDER_IDS)
          .is("revoked_at", null),
      ])
    : [null, null, null, null, null]

  const org = orgRes?.data
  const projects = projectsRes?.data ?? []
  const runs = runsRes?.data ?? []
  const dispositions = dispRes?.data ?? []
  const secrets = secretsRes?.data ?? []
  return { user, workspaceId, org, projects, runs, dispositions, secrets }
}

async function neonWorkspace() {
  const { user, actor, orgId, workspaceId } = await missionSession().catch(() => redirect("/?account=neon"))
  return transact(actor, async tx => {
    const [org] = (await tx.query(
      "select id, name, slug, plan_tier, monthly_shot_quota, monthly_token_quota from qal.organizations where id=$1",
      [orgId],
    )).rows
    const projects = (await tx.query(
      `select id, name, description, language, to_char(updated_at at time zone 'UTC','YYYY-MM-DD HH24:MI') as updated_at
         from qal.projects where org_id=$1 and workspace_id=$2 and not archived
         order by qal.projects.updated_at desc limit 20`, [orgId, workspaceId],
    )).rows
    const runs = (await tx.query(
      `select id, command, args, exit_code, evidence_class, stdout_excerpt from qal.cli_runs
         where org_id=$1 and workspace_id=$2 and actor_id=qal.actor() order by created_at desc limit 10`, [orgId, workspaceId],
    )).rows
    const dispositions = (await tx.query(
      `select id, decision, reason, receipt_hash from qal.osiris_dispositions
         where org_id=$1 order by created_at desc limit 8`, [orgId],
    )).rows
    const secrets = (await tx.query(
      `select provider, label from qal.tenant_provider_secrets
         where org_id=$1 and provider=any($2::text[]) and revoked_at is null`, [orgId, VAULT_PROVIDER_IDS],
    )).rows
    return { user, workspaceId, org, projects, runs, dispositions, secrets }
  })
}

export default async function WorkspacePage() {
  const native = identityBackend() === "neon"
  const { user, workspaceId, org, projects, runs, dispositions, secrets } =
    native ? await neonWorkspace() : await legacyWorkspace()

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 space-y-6">
      {/* Header Banner */}
      <section className="rounded-xl border border-cyan-500/30 bg-gradient-to-r from-[#0b1322] via-[#0b101b] to-[#0b1420] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-100">
              {org?.name ?? "Quantum Workspace"}
            </h1>
            <span className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 font-mono text-[11px] uppercase text-cyan-300">
              {org?.plan_tier ?? "research"} plan
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Signed in as <strong className="text-slate-200">{user.email}</strong>
            {workspaceId ? ` · RLS-isolated multi-tenant workspace` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            <Cpu className="h-3.5 w-3.5" />
            Open IDE Workbench
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <Link
            href="/ide-platform/settings"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#223049] bg-[#0e1420] px-3 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/40"
          >
            <Settings className="h-3.5 w-3.5" />
            Settings
          </Link>
          <form action={signOut}>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-md border border-[#223049] bg-[#0e1420] px-3 py-2 text-xs font-medium text-slate-300 hover:border-rose-500/40 hover:text-rose-300"
            >
              <LogOut className="h-3.5 w-3.5" />
              {native ? "Workspace account" : "Sign out"}
            </button>
          </form>
        </div>
      </section>

      {/* Quick Navigation Cards */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          href="/"
          className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 hover:border-cyan-500/40 transition space-y-1.5"
        >
          <div className="flex items-center justify-between text-cyan-300">
            <Cpu className="h-4 w-4" />
            <span className="font-mono text-[10px]">IDE + AI</span>
          </div>
          <div className="font-semibold text-sm text-slate-100">Workbench &amp; Quantum Agent Lab Copilot</div>
          <p className="text-xs text-slate-400">
            Edit DNA-Lang &amp; OpenQASM 3.0, simulate with noise models, and refactor with AI.
          </p>
        </Link>

        <Link
          href="/ide-platform/integrations"
          className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 hover:border-cyan-500/40 transition space-y-1.5"
        >
          <div className="flex items-center justify-between text-emerald-300">
            <GitBranch className="h-4 w-4" />
            <span className="font-mono text-[10px]">{secrets.length} connected</span>
          </div>
          <div className="font-semibold text-sm text-slate-100">Integrations &amp; BYOK Vault</div>
          <p className="text-xs text-slate-400">
            Connect GitHub, Zenodo, IBM Quantum, or OpenAI/Anthropic keys.
          </p>
        </Link>

        <Link
          href="/ide-platform/terminal"
          className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 hover:border-cyan-500/40 transition space-y-1.5"
        >
          <div className="flex items-center justify-between text-sky-300">
            <Terminal className="h-4 w-4" />
            <span className="font-mono text-[10px]">{runs.length} recent runs</span>
          </div>
          <div className="font-semibold text-sm text-slate-100">Cloud CLI &amp; Benchmarks</div>
          <p className="text-xs text-slate-400">
            Run governed compile/simulate jobs and compare QCCD vs heavy-hex estimates.
          </p>
        </Link>

        <Link
          href="/mission-control"
          className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 hover:border-cyan-500/40 transition space-y-1.5"
        >
          <div className="flex items-center justify-between text-violet-300">
            <Bot className="h-4 w-4" />
            <span className="font-mono text-[10px]">Tier 3 Governed</span>
          </div>
          <div className="font-semibold text-sm text-slate-100">Autonomous Quantum Agent Lab Council</div>
          <p className="text-xs text-slate-400">
            Run AURA → AIDEN → IRIS multi-agent circuit synthesis &amp; QEC verification.
          </p>
        </Link>
      </section>

      {/* Main Two-Column Grid: Saved Circuits + Audit Activity */}
      <div className="grid gap-5 lg:grid-cols-12 items-start">
        {/* Saved Cloud Circuits */}
        <section className="lg:col-span-7 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileCode2 className="h-4 w-4 text-cyan-400" />
              <h2 className="font-semibold text-base text-slate-100">Saved Cloud Circuits</h2>
            </div>
            <Link href="/" className="text-xs font-mono text-cyan-400 hover:underline">
              + New in Workbench
            </Link>
          </div>

          {projects.length === 0 ? (
            <p className="text-xs text-slate-400">
              No saved circuits yet. Open the{" "}
              <Link href="/" className="text-cyan-400 underline">
                IDE Workbench
              </Link>{" "}
              and click <strong>Save to Workspace</strong>.
            </p>
          ) : (
            <ul className="divide-y divide-[#1a2436]">
              {projects.map((proj) => (
                <li key={proj.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm text-slate-100 truncate">{proj.name}</span>
                      <span className="rounded border border-[#24324c] bg-[#101828] px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        {proj.language}
                      </span>
                    </div>
                    {proj.description && (
                      <p className="text-xs text-slate-400 truncate max-w-lg">{proj.description}</p>
                    )}
                    <p className="font-mono text-[10px] text-slate-500">
                      Updated {String(proj.updated_at).replace("T", " ").slice(0, 16)} UTC
                    </p>
                  </div>
                  <Link
                    href={`/?project=${encodeURIComponent(String(proj.id))}`}
                    className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
                  >
                    Open in IDE
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Recent Audit Runs & Dispositions */}
        <section className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-emerald-400" />
                <h2 className="font-semibold text-sm text-slate-100">Recent CLI &amp; Copilot Tool Runs</h2>
              </div>
              <span className="font-mono text-[10px] text-slate-400">
                Quota: {(org?.monthly_shot_quota ?? 50000).toLocaleString()} shots/mo
              </span>
            </div>

            {runs.length === 0 ? (
              <p className="text-xs text-slate-400">
                No cloud CLI runs recorded yet. Prompt Quantum Agent Lab Copilot or dispatch a run in Terminal.
              </p>
            ) : (
              <ul className="space-y-2 text-xs">
                {runs.map((r) => {
                  const inputHash = recordedInputHashes(typeof r.stdout_excerpt === "string" ? r.stdout_excerpt : "")[0]
                  const file = Array.isArray(r.args) && typeof r.args[1] === "string" ? r.args[1] : null
                  return (
                  <li
                    key={r.id}
                    data-run-id={r.id}
                    className="rounded-lg border border-[#182234] bg-[#0e1422] px-3 py-2 flex items-center justify-between gap-2 font-mono"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="truncate">
                        <span className="text-cyan-300">osiris {r.command}</span>
                        {file && <span className="text-slate-400 ml-2">{file}</span>}
                        <span className="text-slate-500 ml-2" data-exit>
                          {typeof r.exit_code === "number" ? `exit=${r.exit_code}` : "exit=not reported"}
                        </span>
                      </div>
                      <div className="truncate text-[10px] text-slate-500">
                        <span title={r.id}>run {r.id}</span>
                        <span className="ml-2" title={inputHash ?? undefined} data-input-sha256={inputHash ?? ""}>
                          {inputHash ? `input sha256 ${inputHash}` : "input sha256 not recorded"}
                        </span>
                      </div>
                    </div>
                    <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300 shrink-0">
                      {r.evidence_class}
                    </span>
                  </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-5 space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-sky-400" />
              <h2 className="font-semibold text-sm text-slate-100">Council Dispositions</h2>
            </div>
            {dispositions.length === 0 ? (
              <p className="text-xs text-slate-400">
                No council dispositions recorded yet. Launch an AURA → AIDEN → IRIS run in{" "}
                <Link href="/mission-control" className="text-cyan-400 underline">
                  Council &amp; Tasks
                </Link>
                .
              </p>
            ) : (
              <ul className="space-y-2 text-xs">
                {dispositions.map((d) => (
                  <li key={d.id} className="rounded-lg border border-[#182234] bg-[#0e1422] p-2.5 space-y-1">
                    <div className="font-mono text-[11px] font-semibold text-sky-300">{d.decision}</div>
                    <p className="text-slate-300 line-clamp-2">{d.reason}</p>
                    <div className="font-mono text-[10px] text-slate-500">
                      sha256:{String(d.receipt_hash).slice(0, 18)}…
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
