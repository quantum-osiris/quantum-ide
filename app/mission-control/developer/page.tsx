import { identityBackend } from "@/lib/neon/identity"
import { transact } from "@/lib/neon/database"
import { missionSession } from "@/lib/neon/mission-session"
import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { signInPath, workspacePath } from "@/lib/osiris-hosted-workspace/config"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { panel, secondary, WorkspaceError, WorkspaceFrame } from "@/lib/osiris-hosted-workspace/ui"
import { signOut } from "../workspace/actions"

export const dynamic = "force-dynamic"
export const metadata = { title: "Developer console | Mission Control" }

const metrics = [
  ["queued", "Waiting"],
  ["processing", "Processing"],
  ["retryable", "Lease expired"],
  ["saved", "Dispositions saved"],
] as const

async function legacyStatus() {
  const client = await workspaceClient()
  if (!client) redirect(`${signInPath}?error=unavailable`)
  const { data: { user }, error: authError } = await client.auth.getUser()
  if (authError || !user) redirect(signInPath)

  const role = await client.from("osiris_platform_developers").select("user_id").eq("user_id", user.id).maybeSingle()
  if (!role.data || role.error) notFound()
  const { data, error } = await client.rpc("osiris_developer_status").single()
  if (error?.code === "42501") notFound()
  const queue = data as Record<(typeof metrics)[number][0], number> | null
  return { user, queue, error }
}

async function neonStatus() {
  const { user, actor } = await missionSession().catch(() => redirect("/?account=neon"))
  const queue = await transact(actor, async tx =>
    (await tx.query("select * from qal.osiris_developer_status()")).rows[0],
  ).catch((error: unknown) => {
    if ((error as { code?: string })?.code === "42501") notFound()
    return null
  })
  return { user, queue, error: !queue }
}

export default async function DeveloperPage() {
  const native = identityBackend() === "neon"
  const { user, queue, error } = native ? await neonStatus() : await legacyStatus()

  return (
    <WorkspaceFrame title="Developer console" subtitle={user.email ?? undefined} navigation={(
      <nav aria-label="Developer account" className="flex flex-wrap items-center gap-3">
        <Link href={workspacePath} className={secondary}>My workspace</Link>
        <form action={signOut}><button className={secondary}>{native ? "Workspace account" : "Sign out"}</button></form>
      </nav>
    )}>
      {error || !queue ? <WorkspaceError>Queue status is currently unavailable.</WorkspaceError> : (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Council proposal queue</h2>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {metrics.map(([key, label]) => (
              <div className={panel} key={key}>
                <dt className="text-sm text-slate-300">{label}</dt>
                <dd className="mt-2 text-3xl font-semibold tabular-nums">{queue[key]}</dd>
              </div>
            ))}
          </dl>
          <div className={`${panel} space-y-2`}>
            <h3 className="font-semibold">Process one request on your Quantum Agent Lab machine</h3>
            {native ? (
              <p className="text-sm">The local worker must use the restricted Neon proposal claim and finish functions. The console only reports queue counts.</p>
            ) : <pre className="overflow-x-auto text-sm text-cyan-200"><code>python -m osiris_cli.workspace_worker</code></pre>}
          </div>
        </section>
      )}
    </WorkspaceFrame>
  )
}
